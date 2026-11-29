import type { Deck, DeckVariant, Slide } from './deck.js';
import { jsonEqual } from './jsonData.js';

export const BASE_VARIANT = 'base';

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

export function slidesForVariant(deck: Deck, id: string): Slide[] {
  const variant = deck.variants?.find((item) => item.id === id);
  if (!variant) return deck.slides;
  const byId = new Map(allDeckSlides(deck).map((slide) => [slide.id, slide]));
  return variant.slideIds.flatMap((slideId) => byId.get(slideId) ?? []);
}

/** A standalone view for presentation or print. Editor view state is local. */
export function projectVariant(deck: Deck, id: string): Deck {
  if (!deck.variants && !deck.variantSlides) return deck;
  const { variants: _variants, variantSlides: _variantSlides, ...view } = deck;
  return { ...view, slides: slidesForVariant(deck, id) };
}

/**
 * Apply an editor mutation made against one slide order. Membership changes
 * affect that order alone. Surviving references keep their original slide,
 * including when the Base order removes a slide used elsewhere.
 */
export function commitVariantView(deck: Deck, view: Deck, id: string): Deck {
  if (!deck.variants && !deck.variantSlides) return view;

  const base = id === BASE_VARIANT ? view.slides : deck.slides;
  const updated = new Map(view.slides.map((slide) => [slide.id, slide]));
  let variants = deck.variants;
  if (id !== BASE_VARIANT) {
    const ids = view.slides.map((slide) => slide.id);
    const current = variants?.find((variant) => variant.id === id);
    if (current && !jsonEqual(current.slideIds, ids)) {
      variants = variants?.map((variant) => variant === current ? { ...variant, slideIds: ids } : variant);
    }
  }
  const candidates = new Map(allDeckSlides(deck).map((slide) => [slide.id, slide]));
  for (const slide of view.slides) candidates.set(slide.id, slide);
  const primary = new Set(base.map((slide) => slide.id));
  const slides = id === BASE_VARIANT ? base : base.map((slide) => updated.get(slide.id) ?? slide);
  const variantSlides = [...new Set(variants?.flatMap((variant) => variant.slideIds))]
    .filter((slideId) => !primary.has(slideId))
    .sort(compareIds)
    .flatMap((slideId) => candidates.get(slideId) ?? []);
  return withVariants({ ...view, slides: sameSlides(deck.slides, slides) ? deck.slides : slides },
    variants, sameSlides(deck.variantSlides ?? [], variantSlides) ? deck.variantSlides : variantSlides);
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
    return withVariants({ ...deck, slides }, variants, variantSlides);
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
    others.push({ id, name, slideIds });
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
