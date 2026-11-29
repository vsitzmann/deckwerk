import type { Deck, DeckVariant, Slide } from './deck.js';
import { jsonEqual } from './jsonData.js';
import { applyVariantText, pruneVariantText, reconcileVariantText } from './variantText.js';

export const BASE_VARIANT = 'base';

/** Standalone web exports address materialized slides by position in their bundle. */
export interface ExportedVariant {
  id: string;
  name: string;
  slideIndexes: number[];
}

export function allDeckSlides(deck: Deck): Slide[] {
  return deck.variantSlides?.length ? [...deck.slides, ...deck.variantSlides] : deck.slides;
}

export function variantOptions(deck: Deck): Array<{ id: string; name: string }> {
  return [{ id: BASE_VARIANT, name: deck.baseVariantName ?? 'Base' }, ...(deck.variants ?? [])];
}

export function selectedVariants(deck: Deck, ids?: readonly string[]): DeckVariant[] {
  const options = variantOptions(deck);
  return [...new Set(ids?.length ? ids : [BASE_VARIANT])].map((id) => {
    const variant = options.find((option) => option.id === id);
    if (!variant) throw new Error('A selected presentation variant no longer exists.');
    return { ...variant, slideIds: slidesForVariant(deck, id).map((slide) => slide.id) };
  });
}

export function requireExportableVariants(deck: Deck, ids?: readonly string[], includeHidden = false): DeckVariant[] {
  const variants = selectedVariants(deck, ids);
  const empty = variants.filter(({ id }) => !slidesForVariant(deck, id, true)
    .some((slide) => includeHidden || !slide.skipped));
  if (empty.length) {
    const names = empty.map(({ name }) => `“${name}”`).join(', ');
    throw new Error(`${names} ${empty.length === 1 ? 'has' : 'have'} no ${includeHidden ? '' : 'visible '}slides to export.`);
  }
  return variants;
}

export function presentationVariantOptions(deck: Deck): Array<{ id: string; name: string }> {
  return variantOptions(deck)
    .filter(({ id }) => slidesForVariant(deck, id, true).some((slide) => !slide.skipped))
    .map(({ id, name }) => ({ id, name }));
}

export function slidesForVariant(deck: Deck, id: string, sharedText = false): Slide[] {
  const variant = deck.variants?.find((item) => item.id === id);
  if (!variant) return deck.slides;
  const byId = new Map(allDeckSlides(deck).map((slide) => [slide.id, slide]));
  const slides = variant.slideIds.flatMap((slideId) => byId.get(slideId) ?? []);
  const overrides = !sharedText && variant.textOverrides?.length
    ? new Map(variant.textOverrides.map((item) => [item.elementId, item])) : null;
  if (!overrides && !variant.visibility?.length) return slides;
  const visibility = new Map(variant.visibility?.map(({ slideId, skipped }) => [slideId, skipped]));
  return slides.map((slide) => {
    const withText = overrides ? applyVariantText(slide, id, overrides) : slide;
    return projectSkip(withText, visibility.get(slide.id));
  });
}

const projectedVisibility = new WeakMap<Slide, Slide>();
function projectSkip(slide: Slide, skipped?: boolean): Slide {
  if (skipped === undefined || skipped === Boolean(slide.skipped)) return slide;
  const cached = projectedVisibility.get(slide);
  if (cached) return cached;
  const { skipped: _skipped, ...rest } = slide;
  const result = skipped ? { ...rest, skipped } : rest;
  projectedVisibility.set(slide, result);
  return result;
}

function withSlideVisibility(variant: DeckVariant, slideId: string, skipped: boolean | null): DeckVariant {
  const current = variant.visibility?.find((entry) => entry.slideId === slideId);
  if (current?.skipped === (skipped ?? undefined)) return variant;
  const visibility = (variant.visibility ?? []).filter((entry) => entry.slideId !== slideId);
  if (skipped !== null) visibility.push({ slideId, skipped });
  visibility.sort((a, b) => compareIds(a.slideId, b.slideId));
  const { visibility: _before, ...rest } = variant;
  return visibility.length ? { ...rest, visibility } : rest;
}

export function setVariantSlideVisibility(
  deck: Deck, variantId: string, slideId: string, skipped: boolean | null, ifInherited = false,
): void {
  const current = deck.variants?.find((variant) => variant.id === variantId);
  if (!current || (ifInherited && current.visibility?.some((entry) => entry.slideId === slideId))) return;
  const next = withSlideVisibility(current, slideId, skipped);
  if (next !== current) deck.variants = deck.variants?.map((variant) => variant === current ? next : variant);
}

/** Change an editor's slide visibility without changing another existing order. */
export function setSlideVisibility(deck: Deck, variantId: string, ids: ReadonlySet<string>, skipped: boolean): void {
  if (variantId !== BASE_VARIANT) {
    const variant = deck.variants?.find((item) => item.id === variantId);
    const members = new Set(variant?.slideIds);
    for (const id of ids) if (members.has(id)) setVariantSlideVisibility(deck, variantId, id, skipped);
    return;
  }
  for (const slide of deck.slides) {
    const previous = Boolean(slide.skipped);
    if (!ids.has(slide.id) || previous === skipped) continue;
    // Base is the common starting point. Pin the prior visibility in any
    // other existing order that was still inheriting it.
    for (const variant of deck.variants ?? []) {
      if (variant.slideIds.includes(slide.id) && !variant.visibility?.some((entry) => entry.slideId === slide.id)) {
        setVariantSlideVisibility(deck, variant.id, slide.id, previous);
      }
    }
    if (skipped) slide.skipped = true;
    else delete slide.skipped;
  }
}

export function variantsUsingSlide(deck: Deck, slideId: string): Array<{ id: string; name: string }> {
  const variants = (deck.variants ?? []).filter((variant) => variant.slideIds.includes(slideId));
  return deck.slides.some((slide) => slide.id === slideId)
    ? [{ id: BASE_VARIANT, name: deck.baseVariantName ?? 'Base' }, ...variants]
    : variants;
}

/** Stay on a matching slide, or start at the first visible slide of the new order. */
export function cursorForVariant(
  previous: Slide[], next: Slide[], cursor: { slide: number; step: number },
): { slide: number; step: number } {
  const current = previous[cursor.slide];
  if (current) {
    const match = next.findIndex((slide) => slide.id === current.id && !slide.skipped);
    if (match >= 0) return { ...cursor, slide: match };
    const source = current.variantSourceId ?? current.id;
    const relative = next.findIndex((slide) => (slide.variantSourceId ?? slide.id) === source && !slide.skipped);
    if (relative >= 0) return { slide: relative, step: 0 };
  }
  return { slide: Math.max(0, next.findIndex((slide) => !slide.skipped)), step: 0 };
}

/** A standalone view for presentation or print. Editor view state is local. */
export function projectVariant(deck: Deck, id: string, sharedText = false): Deck {
  if (!deck.variants && !deck.variantSlides) return deck;
  const { variants: _variants, variantSlides: _variantSlides, ...view } = deck;
  return { ...view, slides: slidesForVariant(deck, id, sharedText) };
}

/**
 * Apply an editor mutation made against one slide order. Membership changes
 * affect that order alone. Surviving references keep their original slide,
 * including when the Base order removes a slide used elsewhere.
 */
export function commitVariantView(
  deck: Deck, view: Deck, id: string, previous?: Deck, localText = false, measurement = false,
): Deck {
  if (!deck.variants && !deck.variantSlides) return view;

  let variants = deck.variants;
  let visible = view.slides;
  if (id !== BASE_VARIANT) {
    const ids = view.slides.map((slide) => slide.id);
    const current = variants?.find((variant) => variant.id === id);
    if (current) {
      let updatedVariant = current;
      const originals = new Map(allDeckSlides(deck).map((slide) => [slide.id, slide]));
      if (localText && previous) {
        const before = new Map(previous.slides.map((slide) => [slide.id, slide]));
        const otherMembers = new Set(deck.slides.map((slide) => slide.id));
        for (const variant of variants ?? []) {
          if (variant.id !== id) for (const slideId of variant.slideIds) otherMembers.add(slideId);
        }
        visible = visible.map((slide) => {
          const shared = originals.get(slide.id);
          const old = before.get(slide.id);
          if (!shared || !old) return slide;
          const result = reconcileVariantText(shared, old, slide, updatedVariant, otherMembers.has(slide.id), measurement);
          updatedVariant = result.variant;
          return result.slide;
        });
      }
      if (current.visibility?.length) {
        visible = visible.map((slide) => {
          const original = originals.get(slide.id);
          if (!original || original.skipped === slide.skipped) return slide;
          const { skipped: _local, ...rest } = slide;
          return original.skipped === undefined ? rest : { ...original, ...rest, skipped: original.skipped };
        });
      }
      if (!jsonEqual(current.slideIds, ids)) updatedVariant = { ...updatedVariant, slideIds: ids };
      if (updatedVariant !== current) {
        variants = variants?.map((variant) => variant === current ? updatedVariant : variant);
      }
    }
  }
  const base = id === BASE_VARIANT ? visible : deck.slides;
  const updated = new Map(visible.map((slide) => [slide.id, slide]));
  const candidates = new Map(allDeckSlides(deck).map((slide) => [slide.id, slide]));
  for (const slide of visible) candidates.set(slide.id, slide);
  const primary = new Set(base.map((slide) => slide.id));
  const slides = id === BASE_VARIANT ? base : base.map((slide) => updated.get(slide.id) ?? slide);
  const variantSlides = [...new Set(variants?.flatMap((variant) => variant.slideIds))]
    .filter((slideId) => !primary.has(slideId))
    .sort(compareIds)
    .flatMap((slideId) => candidates.get(slideId) ?? []);
  const next = withVariants({ ...view, slides: sameSlides(deck.slides, slides) ? deck.slides : slides },
    variants, sameSlides(deck.variantSlides ?? [], variantSlides) ? deck.variantSlides : variantSlides);
  return pruneVariantOverrides(next);
}

export function pruneVariantOverrides(deck: Deck): Deck {
  const next = pruneVariantText(deck, allDeckSlides(deck));
  let changed = false;
  const variants = next.variants?.map((variant) => {
    if (!variant.visibility?.length) return variant;
    const members = new Set(variant.slideIds);
    const visibility = variant.visibility.filter(({ slideId }) => members.has(slideId));
    if (visibility.length === variant.visibility.length) return variant;
    changed = true;
    const { visibility: _old, ...rest } = variant;
    return visibility.length ? { ...rest, visibility } : rest;
  });
  return changed ? { ...next, variants } : next;
}

export function withVariants(deck: Deck, variants?: DeckVariant[], variantSlides?: Slide[]): Deck {
  const { baseVariantName, variants: _variants, variantSlides: _variantSlides, ...rest } = deck;
  return {
    ...rest,
    ...(baseVariantName ? { baseVariantName } : {}),
    ...(variants?.length ? { variants } : {}),
    ...(variantSlides?.length ? { variantSlides } : {}),
  };
}

export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameSlides(a: Slide[], b: Slide[]): boolean {
  return a.length === b.length && a.every((slide, index) => slide === b[index]);
}

/** Structural transactions address both stores by the same stable slide ids. */
export class VariantSlideStorage {
  readonly draft: Deck;
  private readonly alternateIds: Set<string>;

  constructor(deck: Deck) {
    this.draft = withVariants({ ...deck, slides: [...allDeckSlides(deck)] }, deck.variants);
    this.alternateIds = new Set(deck.variantSlides?.map((slide) => slide.id));
  }

  setAlternate(id: string, alternate: boolean): boolean {
    if (alternate) {
      if (!this.draft.slides.some((slide) => slide.id !== id && !this.alternateIds.has(slide.id))) return false;
      this.alternateIds.add(id);
    } else this.alternateIds.delete(id);
    return true;
  }

  deleteAt(deck: Deck, index: number): boolean {
    const id = deck.slides[index].id;
    const alternate = this.alternateIds.has(id);
    if (!alternate && !deck.slides.some((slide) => slide.id !== id && !this.alternateIds.has(slide.id))) {
      return false;
    }
    // A Base delete, including one from an HTML authoring page, only removes
    // that membership if another order still uses the slide.
    if (deck.variants?.some((variant) => variant.slideIds.includes(id))) {
      this.alternateIds.add(id);
    } else {
      deck.slides.splice(index, 1);
      this.alternateIds.delete(id);
    }
    return true;
  }

  finish(deck: Deck, pruneDangling = false): Deck {
    if (!this.alternateIds.size && !deck.variants?.length) return deck;
    const variants = pruneDangling && deck.variants?.length
      ? this.pruneMissingIds(deck)
      : deck.variants;
    const members = new Set(variants?.flatMap((variant) => variant.slideIds));
    const slides: Slide[] = [];
    const variantSlides: Slide[] = [];
    for (const slide of deck.slides) {
      if (this.alternateIds.has(slide.id)) {
        if (!pruneDangling || members.has(slide.id)) variantSlides.push(slide);
      } else {
        slides.push(slide);
      }
    }
    variantSlides.sort((a, b) => compareIds(a.id, b.id));
    const next = withVariants({ ...deck, slides }, variants, variantSlides);
    return pruneVariantOverrides(next);
  }

  private pruneMissingIds(deck: Deck): DeckVariant[] | undefined {
    const live = new Set(deck.slides.map((slide) => slide.id));
    return deck.variants?.map((variant) => {
      const ids = [...new Set(variant.slideIds)].filter((id) => live.has(id));
      return ids.length === variant.slideIds.length ? variant : { ...variant, slideIds: ids };
    });
  }
}

export function assignVariant(
  deck: Deck,
  id: string,
  patch: { name?: string; slideIds?: string[] } | null,
  baseSlideIds?: string[],
): void {
  const current = deck.variants?.find((variant) => variant.id === id);
  const others = deck.variants?.filter((variant) => variant.id !== id) ?? [];
  const name = patch?.name ?? current?.name;
  let slideIds = patch?.slideIds ?? current?.slideIds;
  if (patch && name !== undefined && slideIds) {
    if (current && baseSlideIds && patch.slideIds) {
      slideIds = mergeVariantOrder(baseSlideIds, current.slideIds, patch.slideIds);
    }
    others.push({ ...current, id, name, slideIds });
  }
  if (others.length) deck.variants = others.sort((a, b) => compareIds(a.id, b.id));
  else delete deck.variants;
}

/** Keep concurrent additions and removals when another editor changes the same order. */
function mergeVariantOrder(base: string[], current: string[], next: string[]): string[] {
  if (jsonEqual(base, current)) return next;
  const baseIds = new Set(base);
  const currentIds = new Set(current);
  const nextIds = new Set(next);
  const common = new Set(base.filter((id) => currentIds.has(id) && nextIds.has(id)));
  const dragged = !jsonEqual(base.filter((id) => common.has(id)), next.filter((id) => common.has(id)));
  const nextOrder = next.filter((id) => !baseIds.has(id) || common.has(id));
  const currentOrder = current.filter((id) => !baseIds.has(id) || common.has(id));
  const merged = dragged ? nextOrder : currentOrder;
  const secondary = dragged ? currentOrder : nextOrder;
  const placed = new Set(merged);
  let predecessor: string | undefined;
  for (const id of secondary) {
    if (!placed.has(id)) {
      merged.splice(predecessor === undefined ? 0 : merged.indexOf(predecessor) + 1, 0, id);
      placed.add(id);
    }
    predecessor = id;
  }
  return merged;
}
