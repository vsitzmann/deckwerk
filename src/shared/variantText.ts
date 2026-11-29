import type { Deck, DeckVariant, Slide, TextEl, VariantTextOverride } from './deck.js';
import { jsonEqual } from './jsonData.js';
import { mergeTextHtml } from './textMerge.js';

export function storeVariantText(
  variant: DeckVariant,
  elementId: string,
  override: VariantTextOverride | null,
): DeckVariant {
  const previous = variant.textOverrides ?? [];
  const current = previous.find((item) => item.elementId === elementId);
  if (jsonEqual(current, override ?? undefined)) return variant;
  const textOverrides = previous.filter((item) => item.elementId !== elementId);
  if (override) textOverrides.push(override);
  textOverrides.sort((a, b) => a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);
  const { textOverrides: _old, visibility, ...rest } = variant;
  return { ...rest, ...(textOverrides.length ? { textOverrides } : {}), ...(visibility ? { visibility } : {}) };
}

export function setVariantText(
  deck: Deck, variantId: string, elementId: string,
  content: Omit<VariantTextOverride, 'elementId'> | null, baseHtml?: string,
): void {
  const current = deck.variants?.find((variant) => variant.id === variantId);
  if (!current) return;
  const previous = current.textOverrides?.find((item) => item.elementId === elementId);
  const override = content ? { elementId, ...content } : null;
  if (override && previous && baseHtml !== undefined && previous.html !== baseHtml) {
    override.html = mergeTextHtml(baseHtml, previous.html, override.html);
  }
  const updated = storeVariantText(current, elementId, override);
  if (updated !== current) deck.variants = deck.variants?.map((variant) => variant === current ? updated : variant);
}

const projected = new WeakMap<Slide, Map<string, { overrides: VariantTextOverride[]; slide: Slide }>>();

export function applyVariantText(slide: Slide, variantId: string, overrides: Map<string, VariantTextOverride>): Slide {
  const applied = slide.elements.flatMap((element) => {
    const override = overrides.get(element.id);
    return element.type === 'text' && override ? [override] : [];
  });
  if (!applied.length) return slide;
  const cache = projected.get(slide) ?? new Map();
  const cached = cache.get(variantId);
  if (cached && cached.overrides.length === applied.length
    && cached.overrides.every((item: VariantTextOverride, index: number) => item === applied[index])) return cached.slide;
  const active = new Map(applied.map((override) => [override.elementId, override]));
  const view = {
    ...slide,
    elements: slide.elements.map((element) => {
      const override = active.get(element.id);
      if (element.type !== 'text' || !override) return element;
      return {
        ...element,
        html: override.html,
        class: element.class.filter((name) => name !== 'placeholder'),
        ...moveTextBox(element, override.fit),
      };
    }),
  };
  cache.set(variantId, { overrides: applied, slide: view });
  projected.set(slide, cache);
  return view;
}

const axes = ['x', 'y', 'w', 'h'] as const;
type TextBox = NonNullable<VariantTextOverride['fit']>;

function moveTextBox(from: TextEl, fit?: TextBox): TextBox {
  if (!fit) return { x: from.x, y: from.y, w: from.w, h: from.h };
  return {
    x: from.x + fit.x,
    y: from.y + fit.y,
    w: Math.max(1, from.w + fit.w),
    h: Math.max(1, from.h + fit.h),
  };
}

/** Separate text content from the common box while committing an editor view. */
export function reconcileVariantText(
  shared: Slide,
  before: Slide,
  next: Slide,
  variant: DeckVariant,
  local: boolean,
  measure: boolean,
): { slide: Slide; variant: DeckVariant } {
  if (before === next) return { slide: shared, variant };
  const previous = new Map(before.elements.map((element) => [element.id, element]));
  const canonical = new Map(shared.elements.map((element) => [element.id, element]));
  const overrides = new Map(variant.textOverrides?.map((override) => [override.elementId, override]));
  let updated = variant;
  const elements = next.elements.map((element) => {
    const old = previous.get(element.id);
    const original = canonical.get(element.id);
    if (element.type !== 'text' || old?.type !== 'text' || original?.type !== 'text') return element;
    const override = overrides.get(element.id);
    const textChanged = element.html !== old.html;
    if (!override && !(local && textChanged)) return element;
    if (element === old) return original;
    const fitted = (textChanged && (local || !!override)) || (measure && !!override);
    let fit = override?.fit;
    if (fitted) {
      const delta = {
        x: element.x - original.x, y: element.y - original.y,
        w: element.w - original.w, h: element.h - original.h,
      };
      fit = axes.some((name) => delta[name] !== 0) ? delta : undefined;
    }
    if (fitted) {
      updated = storeVariantText(updated, element.id, element.html === original.html ? null : {
        elementId: element.id, html: element.html, ...(fit ? { fit } : {}),
      });
    }
    // Ordinary moves and resizes remain common. Preserve the offset that
    // was already visible when the edit started.
    const box = fitted ? moveTextBox(original) : {
      x: original.x + element.x - old.x, y: original.y + element.y - old.y,
      w: Math.max(1, original.w + element.w - old.w), h: Math.max(1, original.h + element.h - old.h),
    };
    const classes = jsonEqual(element.class, old.class)
      || (textChanged && local && jsonEqual(element.class, original.class.filter((name) => name !== 'placeholder')))
      ? original.class : element.class;
    return { ...element, ...box, html: original.html, class: classes };
  });
  return { slide: { ...next, elements }, variant: updated };
}

export function pruneVariantText(deck: Deck, slides: Slide[]): Deck {
  if (!deck.variants?.some((variant) => variant.textOverrides?.length)) return deck;
  const ids = new Map(slides.map((slide) => [slide.id, slide.elements]));
  let changed = false;
  const variants = deck.variants.map((variant) => {
    if (!variant.textOverrides?.length) return variant;
    const eligible = new Set(variant.slideIds.flatMap((id) => ids.get(id) ?? [])
      .filter((element) => element.type === 'text').map((element) => element.id));
    const textOverrides = variant.textOverrides.filter((override) => eligible.has(override.elementId));
    if (textOverrides.length === variant.textOverrides.length) return variant;
    changed = true;
    const { textOverrides: _old, visibility, ...rest } = variant;
    return { ...rest, ...(textOverrides.length ? { textOverrides } : {}), ...(visibility ? { visibility } : {}) };
  });
  return changed ? { ...deck, variants } : deck;
}
