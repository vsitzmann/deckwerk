import type { Deck, LayoutMaster, Slide, SlideElement, TextEl } from './deck.js';
import { defaultLayoutMasters } from './layoutDefaults.js';
export { defaultLayoutMasters } from './layoutDefaults.js';
import { ROLE_TYPE_SCALE_PROPERTIES } from './themes.js';

export type FixedLayout = 'freeform' | 'standard' | 'title';

export const BUILTIN_LAYOUTS = ['freeform', 'standard', 'title'] as const;
const BUILTIN_LABELS: Record<FixedLayout, string> = {
  freeform: 'Freeform',
  standard: 'Title + body',
  title: 'Title slide',
};

export function isBuiltinLayout(layout: string): layout is FixedLayout {
  return BUILTIN_LAYOUTS.some((id) => id === layout);
}

/** Keep the visible copies when the original master is unavailable or removed. */
export function detachSlideLayout(slide: Slide): void {
  slide.layout = 'freeform';
  slide.layoutBackgroundInherited = false;
  delete slide.hiddenLayoutObjects;
  for (const element of slide.elements) {
    delete element.layoutMasterId;
    element.class = element.class.filter((name) => name !== 'layout-master-element');
    if (element.type === 'text') delete element.layoutPlaceholder;
  }
}

export function layoutName(layout: string, masters: Deck['layoutMasters']): string {
  if (isBuiltinLayout(layout)) return BUILTIN_LABELS[layout];
  return getLayoutMaster(masters, layout)?.name || layout;
}

export function layoutChoices(masters: Deck['layoutMasters']): Array<[string, string]> {
  const custom = Object.keys(masters ?? {}).filter((layout) => !isBuiltinLayout(layout));
  return [...BUILTIN_LAYOUTS, ...custom].map((layout) => [layout, layoutName(layout, masters)]);
}

export function getLayoutMaster(masters: Deck['layoutMasters'], layout: string): LayoutMaster | undefined {
  if (masters && Object.hasOwn(masters, layout)) return masters[layout];
  if (isBuiltinLayout(layout)) return defaultLayoutMasters()[layout];
  return undefined;
}

const roleClass = (slot: 'title' | 'body'): string => `role-${slot}`;

export function layoutMaster(
  deck: Deck,
  layout: string,
): LayoutMaster {
  return getLayoutMaster(deck.layoutMasters, layout) ?? defaultLayoutMasters().freeform;
}

function textForSlot(slide: Slide, slot: string): TextEl | undefined {
  const text = slide.elements.filter((element): element is TextEl => element.type === 'text');
  return text.find((element) => element.layoutPlaceholder === slot)
    ?? text.find((element) => !element.layoutPlaceholder
      && (slot === 'title' || slot === 'body') && element.class.includes(roleClass(slot)));
}

function copyPlaceholderPresentation(
  target: TextEl,
  source: TextEl,
  replaceStyle: boolean,
  useThemeScale: boolean,
): void {
  target.x = source.x;
  target.y = source.y;
  target.w = source.w;
  target.h = source.h;
  target.rot = source.rot;
  target.opacity = source.opacity;
  // Putting a slide on a layout is the author asking for that layout's look,
  // so it adopts the master's styling whole. Propagating a master edit is not:
  // there the master's declarations win and everything it is silent about
  // stays the slide's own, because that is where a theme applied to slides
  // lives. Replacing wholesale on this path meant merely opening the layout
  // editor and pressing Done dropped the deck's typography back to the
  // stylesheet's on every slide at once, as if the deck had changed theme.
  //
  // The built-in title and body slots follow the deck's type scale. Custom
  // layouts can specify their own styles, including the sizes imported from a
  // PowerPoint layout.
  const sourceStyle = useThemeScale ? withoutTypeScale(source.style) : structuredClone(source.style);
  const strippedContent = source.contentStyle && (useThemeScale
    ? withoutTypeScale(source.contentStyle) : structuredClone(source.contentStyle));
  const sourceContentStyle = strippedContent && Object.keys(strippedContent).length > 0
    ? strippedContent
    : undefined;
  if (replaceStyle) {
    target.style = sourceStyle;
    target.contentStyle = sourceContentStyle;
  } else {
    target.style = { ...target.style, ...sourceStyle };
    if (sourceContentStyle) {
      target.contentStyle = { ...(target.contentStyle ?? {}), ...sourceContentStyle };
    }
  }
  target.align = source.align;
  target.valign = source.valign;
  target.autoFit = source.autoFit;
  target.noWrap = source.noWrap;
  target.noWrapMode = source.noWrapMode;
  target.paragraphSpacing = source.paragraphSpacing;
  // `placeholder` means "prompt copy the author has not replaced", and the
  // player, exports and rail thumbnails all hide such text (type.css). The
  // first real content commit retires it (see canvas.ts), so a master update
  // must never put it back: doing so blanked every authored title and body on
  // every slide the moment a layout was edited -- visibly, in the slide
  // picker, and on the projector.
  const stillPrompting = target.class.includes('placeholder');
  target.class = [
    ...source.class.filter((name) => name !== 'layout-master-element' && name !== 'placeholder'),
    ...(source.layoutPlaceholder === 'title' || source.layoutPlaceholder === 'body'
      ? [roleClass(source.layoutPlaceholder)] : []),
    ...(stillPrompting ? ['placeholder'] : []),
  ].filter((name, index, names) => names.indexOf(name) === index);
  target.layoutPlaceholder = source.layoutPlaceholder;
}

function withoutTypeScale(style: Record<string, string>): Record<string, string> {
  const copy: Record<string, string> = structuredClone(style);
  for (const property of ROLE_TYPE_SCALE_PROPERTIES) delete copy[property];
  return copy;
}

function decorationCopy(slideId: string, source: SlideElement, order: number): SlideElement {
  const copy = structuredClone(source);
  copy.id = `${slideId}--master--${source.id}`;
  copy.layoutMasterId = source.id;
  copy.morphId = null;
  copy.lineageId = undefined;
  copy.z = -10_000 + order;
  copy.class = [...copy.class.filter((name) => name !== 'placeholder'), 'layout-master-element']
    .filter((name, index, names) => names.indexOf(name) === index);
  if (copy.type === 'text') copy.layoutPlaceholder = undefined;
  return copy;
}

/**
 * Synchronize one concrete slide from its master.
 *
 * Placeholder content stays slide-owned; geometry and presentation come from
 * the master. Repeated master objects are concrete, read-only copies so every
 * renderer and exporter sees the exact same ordinary slide structure.
 */
export function syncSlideWithLayoutMaster(
  slide: Slide,
  layout: string,
  master: LayoutMaster,
  options: { forceBackground?: boolean; replaceStyle?: boolean; previousMaster?: LayoutMaster } = {},
): void {
  if (slide.layout && slide.layout !== layout && options.replaceStyle) delete slide.hiddenLayoutObjects;
  slide.layout = layout;
  const previous = new Map(options.previousMaster?.elements.map((element) => [element.id, element]));
  const oldCopies = new Map(slide.elements
    .filter((element) => element.layoutMasterId)
    .map((element) => [element.layoutMasterId!, element]));
  const unchanged = (source: SlideElement): boolean =>
    JSON.stringify(previous.get(source.id)) === JSON.stringify(source);
  const retiredCopies = new Map([...oldCopies].map(([id, element]) => [element.id, id]));
  slide.elements = slide.elements.filter((element) => !element.layoutMasterId);

  for (const source of master.elements) {
    if (source.type !== 'text' || !source.layoutPlaceholder) continue;
    let target = textForSlot(slide, source.layoutPlaceholder);
    if (unchanged(source)) continue;
    if (!target) {
      target = structuredClone(source);
      const baseId = `text-${slide.id}-${source.layoutPlaceholder}`;
      const used = new Set(slide.elements.map((element) => element.id));
      target.id = baseId;
      for (let n = 2; used.has(target.id); n += 1) target.id = `${baseId}-${n}`;
      target.class = [...new Set([...target.class, 'placeholder'])];
      slide.elements.push(target);
    } else if (target.class.includes('placeholder') && previous.get(source.id)?.type === 'text') {
      const before = previous.get(source.id) as TextEl;
      if (target.html === before.html) target.html = source.html;
    }
    const useThemeScale = isBuiltinLayout(layout) && (source.layoutPlaceholder === 'title' || source.layoutPlaceholder === 'body');
    copyPlaceholderPresentation(target, source, options.replaceStyle === true, useThemeScale);
  }

  const slots = new Set(master.elements.flatMap((element) =>
    element.type === 'text' && element.layoutPlaceholder ? [element.layoutPlaceholder] : []));
  const removedPrompts = new Set<string>();
  slide.elements = slide.elements.filter((element) => {
    const slot = layoutSlotOf(element);
    if (!slot || slots.has(slot) || !element.class.includes('placeholder')) return true;
    if ((slot === 'title' || slot === 'body') && element.type === 'text' && !element.class.includes('pp-text')) {
      const text = element.html.replace(/<[^>]*>|&nbsp;/g, '').trim();
      if (text && text !== (slot === 'title' ? 'Slide title' : 'Body text')) return true;
    }
    removedPrompts.add(element.id);
    return false;
  });
  if (removedPrompts.size) {
    slide.timeline = slide.timeline.filter(({ action, trigger }) =>
      !removedPrompts.has(action.target) && !removedPrompts.has(trigger.ref ?? ''));
  }

  const hidden = new Set(slide.hiddenLayoutObjects);
  const decorations = master.elements.filter((element) => !hidden.has(element.id)
    && (element.type !== 'text' || !element.layoutPlaceholder));
  slide.elements.unshift(...decorations.map((element, index) => {
    const old = oldCopies.get(element.id);
    if (old && unchanged(element)) return old;
    const copy = decorationCopy(slide.id, element, index);
    if (old && options.previousMaster) {
      copy.id = old.id;
      copy.z = old.z;
    }
    return copy;
  }));

  // A decoration the author removed from the master takes its per-slide copies
  // with it, so any build step aimed at one of them must go the same way --
  // every other deletion path prunes the timeline, and a step whose target no
  // longer exists is a click that does nothing during the talk. A copy that
  // only changed its id -- a slide copied onto a new page gets copies named
  // for itself -- is the same decoration, so its steps follow it. Pruned,
  // they took the build off a copied slide whose master rule built in
  // (nightly agent fuzz, seed 20261030).
  for (const element of slide.elements) retiredCopies.delete(element.id);
  if (retiredCopies.size > 0) {
    const copyOfMaster = new Map(slide.elements
      .filter((element) => element.layoutMasterId)
      .map((element) => [element.layoutMasterId!, element.id]));
    const renamed = (id: string): string | null => {
      const master = retiredCopies.get(id);
      return master === undefined ? id : copyOfMaster.get(master) ?? null;
    };
    slide.timeline = slide.timeline.flatMap((entry) => {
      const target = renamed(entry.action.target);
      const ref = entry.trigger.ref ? renamed(entry.trigger.ref) : entry.trigger.ref;
      // A step with no reference has nothing to lose; one whose reference went is gone.
      if (target === null || (entry.trigger.ref && ref === null)) return [];
      if (target === entry.action.target && ref === entry.trigger.ref) return [entry];
      return [{ ...entry, action: { ...entry.action, target }, trigger: { ...entry.trigger, ref } }];
    });
  }

  const inheritedAlready = slide.layoutBackgroundInherited === true;
  const hasNoExplicitBackground = slide.background.color === null && slide.background.image === null;
  if (options.forceBackground || inheritedAlready || (
    slide.layoutBackgroundInherited === undefined && hasNoExplicitBackground
  )) {
    slide.background = structuredClone(master.background);
    slide.layoutBackgroundInherited = true;
  } else if (slide.layoutBackgroundInherited === undefined) {
    slide.layoutBackgroundInherited = false;
  }
}

/**
 * An existing slide coming back from an authoring page in the layout it
 * already has.
 *
 * Such a page is an export: every box sits where the slide had it and is
 * styled the way it was. Putting the slide "on" its layout again
 * (`syncSlideWithLayoutMaster`) moved placeholders the author had placed,
 * stripped the formatting they chose, turned imported text boxes into body
 * prompts and added prompts the slide never had — on a page nobody touched.
 * Only a placeholder the page newly adds (`data-layout-slot`, under an id the
 * slide did not have) is the master's to place and style.
 */
export function placeNewPlaceholders(
  slide: Slide,
  layout: string,
  master: LayoutMaster,
  previous: Slide,
): void {
  slide.layout = layout;
  const known = new Set(previous.elements.map((element) => element.id));
  for (const source of master.elements) {
    if (source.type !== 'text' || !source.layoutPlaceholder) continue;
    const target = slide.elements.find((element): element is TextEl => element.type === 'text'
      && !known.has(element.id) && element.layoutPlaceholder === source.layoutPlaceholder);
    if (target) copyPlaceholderPresentation(target, source, true, isBuiltinLayout(layout)
      && (source.layoutPlaceholder === 'title' || source.layoutPlaceholder === 'body'));
  }
}

/** The layout slot a text box stands in, by its placeholder record or its role class. */
export function layoutSlotOf(element: SlideElement): string | null {
  if (element.type !== 'text') return null;
  if (element.layoutPlaceholder) return element.layoutPlaceholder;
  if (element.class.includes(roleClass('title'))) return 'title';
  if (element.class.includes(roleClass('body'))) return 'body';
  return null;
}

/**
 * Where the layout puts a text box of this role. Purely a function of the
 * role: every title-role box snaps to the title slot, every body-role box to
 * the body slot, whichever box on the slide it is. The slide's own layout
 * master answers first; a freeform slide, which places nothing, falls back to
 * the standard layout so the box still has a default to return to. Null when
 * the box has no role or no master defines the slot.
 */
export function layoutGeometryFor(
  slide: Slide,
  element: SlideElement,
  masters: Deck['layoutMasters'] = null,
): Pick<TextEl, 'x' | 'y' | 'w' | 'h' | 'rot' | 'align' | 'valign'> | null {
  const slot = layoutSlotOf(element);
  if (!slot) return null;
  const layout = slide.layout ?? 'freeform';
  const all = masters ?? defaultLayoutMasters();
  const slotIn = (master: LayoutMaster | undefined): TextEl | undefined => master?.elements.find(
    (candidate): candidate is TextEl => candidate.type === 'text' && candidate.layoutPlaceholder === slot,
  );
  const source = slotIn(getLayoutMaster(all, layout)) ?? slotIn(all.standard);
  if (!source) return null;
  const { x, y, w, h, rot, align, valign } = source;
  return { x, y, w, h, rot, align, valign };
}

/** True when the box already sits exactly where its layout puts it. */
export function elementFollowsLayout(
  slide: Slide,
  element: SlideElement,
  masters: Deck['layoutMasters'] = null,
): boolean {
  const target = layoutGeometryFor(slide, element, masters);
  if (!target || element.type !== 'text') return false;
  return (['x', 'y', 'w', 'h', 'rot', 'align', 'valign'] as const)
    .every((key) => element[key] === target[key]);
}

/**
 * Put ONE text box back where its role's layout slot is: the per-box
 * counterpart of `realignSlideToLayout`, for the title that is a few pixels
 * off with no way to find the right spot but trial and error. Never touches
 * the rest of the slide; geometry and alignment only, styling and content
 * stay. Returns whether anything moved.
 */
export function realignElementToLayout(
  slide: Slide,
  elementId: string,
  masters: Deck['layoutMasters'] = null,
): boolean {
  const element = slide.elements.find((candidate) => candidate.id === elementId);
  if (!element || element.type !== 'text') return false;
  const target = layoutGeometryFor(slide, element, masters);
  if (!target) return false;
  if (elementFollowsLayout(slide, element, masters)) return false;
  Object.assign(element, target);
  return true;
}

/** Synchronize the slides that use a changed master. */
export function syncDeckWithLayoutMasters(
  deck: Deck,
  changed?: ReadonlySet<string>,
  previousMasters: Deck['layoutMasters'] = null,
): void {
  if (!deck.layoutMasters) return;
  for (const slide of deck.slides) {
    const layout = slide.layout ?? 'freeform';
    const master = getLayoutMaster(deck.layoutMasters, layout);
    if (!master || (changed && !changed.has(layout))) continue;
    const previousMaster = getLayoutMaster(previousMasters, layout);
    if (changed && previousMaster
      && JSON.stringify(previousMaster.elements) === JSON.stringify(master.elements)
      && JSON.stringify(previousMaster.background) === JSON.stringify(master.background)) continue;
    syncSlideWithLayoutMaster(slide, layout, master, { previousMaster: changed ? previousMaster : undefined });
  }
}

/**
 * Put a slide's text boxes back where its layout puts them.
 *
 * This is "Apply layout": the geometric counterpart of "Apply theme". Only
 * position, size, rotation and alignment travel from the master to the slot's
 * text box -- no styling, no new boxes, no decorations, no background. A slide
 * on the freeform layout has nothing to align to. Returns how many boxes moved.
 */
export function realignSlideToLayout(slide: Slide, masters: Deck['layoutMasters'] = null): number {
  const layout = slide.layout ?? 'freeform';
  const master = getLayoutMaster(masters, layout);
  if (!master) return 0;
  let moved = 0;
  for (const source of master.elements) {
    if (source.type !== 'text' || !source.layoutPlaceholder) continue;
    const target = textForSlot(slide, source.layoutPlaceholder);
    if (!target) continue;
    target.x = source.x;
    target.y = source.y;
    target.w = source.w;
    target.h = source.h;
    target.rot = source.rot;
    target.align = source.align;
    target.valign = source.valign;
    moved += 1;
  }
  return moved;
}
