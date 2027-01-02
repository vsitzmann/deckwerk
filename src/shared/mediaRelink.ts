import type { Deck, Slide, SlideElement } from './deck.js';
import type { AgentOperation } from './agent.js';
import { classifyMediaName, isPendingSrc } from './media.js';
import { deckReferencedAssets } from './mediaIndex.js';

/**
 * Replace one media file with another: on one object (right-click
 * "Replace…"), everywhere the deck uses it (the Media panel's "Replace…"),
 * or to repair a file that has gone missing ("Find…").
 *
 * `planRelink` only *finds* what has to change and returns it as a short
 * list; it never copies the deck. The editor applies the list as one undo
 * step (`applyRelinkPlan` on its draft), and the collaboration server and
 * the CLI turn it into per-object operations (`relinkOperations`), so nothing
 * on the server's event loop grows with the deck. One set of rules for every
 * shell:
 *
 * - The box never moves or resizes; the new file is drawn inside it.
 * - Only a file of the same kind replaces another: picture for picture (a
 *   PDF counts as a picture), video for video, sound for sound.
 * - A crop is kept only when the new file has the shape the crop was made
 *   for; otherwise it is removed and the whole new file fits the box.
 * - "Stretch to fill" becomes "fit inside" when the shape changes, so
 *   nothing is ever distorted. "Fill and crop" never distorts and stays.
 * - A trim past the new clip's end is pulled back in.
 * - A description that is still the old file's name follows the new name.
 * - Object, background, slide-design and poster uses change; so do real file
 *   references in text, HTML and styles (`src=`, `poster=`, `url(...)`),
 *   never the same words written as prose, in code, notes or comments.
 */

export type RelinkKind = 'image' | 'video' | 'audio';

/** What importing the new file learned about it, as `ImportedAsset` reports it. */
export interface RelinkTarget {
  /** Deck-relative path of the new file, e.g. "assets/fig-v2.3f2a91c0.png". */
  src: string;
  kind: RelinkKind;
  /** Natural size in px, when known. */
  width?: number | null;
  height?: number | null;
  /** Seconds, for video and audio, when known. */
  duration?: number | null;
  /** For audio: the new clip's waveform, when the import measured one. */
  waveform?: unknown;
}

export interface RelinkOptions {
  /** Only this object, on whichever slide holds it. Omitted: every use. */
  elementId?: string;
}

type Masters = NonNullable<Deck['layoutMasters']>;
export type MasterId = keyof Masters;
type Holder = Pick<Slide, 'background' | 'elements'>;

/** Where a change lands: a slide, or a layout master (a slide design). */
export type RelinkPlace = { slideId: string } | { masterId: MasterId };

function masterEntries(deck: Deck): Array<[MasterId, Holder]> {
  return deck.layoutMasters ? (Object.entries(deck.layoutMasters) as Array<[MasterId, Holder]>) : [];
}

function samePlace(a: RelinkPlace, b: RelinkPlace): boolean {
  return 'slideId' in a ? 'slideId' in b && a.slideId === b.slideId : 'masterId' in b && a.masterId === b.masterId;
}

export interface RelinkElementChange {
  place: RelinkPlace;
  before: SlideElement;
  after: SlideElement;
}

export interface RelinkBackgroundChange {
  place: RelinkPlace;
}

export type RelinkWarning = 'wipe' | 'sync';

export interface RelinkPlan {
  oldSrc: string;
  target: RelinkTarget;
  /** Objects that change: their file, or a reference written inside them. */
  elements: RelinkElementChange[];
  /** Slide and slide-design backgrounds whose picture changes. */
  backgrounds: RelinkBackgroundChange[];
  /** Ids of the slides touched, in deck order (slide designs not included). */
  slides: string[];
  /** Ids of the slide designs touched. */
  masters: MasterId[];
  /** True when `options.elementId` named an object the deck no longer holds. */
  elementGone: boolean;
  /** Things worth telling the person, beyond the swap itself. */
  warnings: RelinkWarning[];
}

/** The kind of media a path's extension says it is, or null. */
export function relinkKindOfPath(src: string): RelinkKind | null {
  return classifyMediaName(src.replace(/[?#].*$/, ''));
}

/** The kind of object whose file can be replaced, or null. Web pages are not. */
export function relinkableKind(el: SlideElement): RelinkKind | null {
  if (el.type === 'image' || el.type === 'video' || el.type === 'audio') return el.type;
  return null;
}

const KIND_WORDS: Record<RelinkKind, string> = { image: 'picture', video: 'video', audio: 'sound' };

/** A plain-words reason a swap is refused, or null when it is allowed. */
export function relinkRefusal(oldKind: RelinkKind | null, newKind: RelinkKind | null): string | null {
  if (!oldKind) return 'Only pictures, videos and sounds can be replaced.';
  if (!newKind) return `That file is not a ${KIND_WORDS[oldKind]} DeckWerk can show.`;
  if (oldKind !== newKind) {
    return `A ${KIND_WORDS[oldKind]} can only be replaced with another ${KIND_WORDS[oldKind]}, not a ${KIND_WORDS[newKind]}.`;
  }
  return null;
}

/**
 * The name a person gave a file: its last path segment without the content
 * hash the importer adds ("assets/fig.3f2a91c0.png" → "fig.png").
 */
export function relinkDisplayName(src: string): string {
  const name = src.replace(/[?#].*$/, '').split('/').pop() ?? src;
  return name.replace(/\.[0-9a-f]{8}(?=\.[^.]+$)/i, '');
}

const ASPECT_TOLERANCE = 0.01;

function aspectsMatch(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0 && Math.abs(a - b) / a <= ASPECT_TOLERANCE;
}

function targetAspect(target: RelinkTarget): number | null {
  return target.width && target.height ? target.width / target.height : null;
}

type Framed = Extract<SlideElement, { type: 'image' | 'video' }>;

/**
 * The crop and fit rules. A crop (`sourceBox`) is where the whole old file
 * sat, so its shape is the old file's shape: no need to measure the old file,
 * which may be the missing one.
 */
function reframe<T extends Framed>(el: T, target: RelinkTarget): T {
  const aspect = targetAspect(target);
  const next = { ...el };
  if (next.sourceBox && !(aspect && aspectsMatch(next.sourceBox.w / next.sourceBox.h, aspect))) {
    next.sourceBox = null;
  }
  if (next.fit === 'fill' && !next.sourceBox && !(aspect && aspectsMatch(next.w / next.h, aspect))) {
    next.fit = 'contain';
  }
  return next;
}

function trimWithin(
  start: number,
  end: number | null,
  duration: number | null | undefined,
): { start: number; end: number | null } {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return { start, end };
  if (start >= duration) return { start: 0, end: null };
  if (end !== null && end > duration) return { start, end: null };
  return { start, end };
}

type AudioWaveform = NonNullable<Extract<SlideElement, { type: 'audio' }>['waveform']>;

function isWaveform(value: unknown): value is AudioWaveform {
  if (!value || typeof value !== 'object') return false;
  const wave = value as { max?: unknown; min?: unknown; rms?: unknown };
  return Array.isArray(wave.max) && Array.isArray(wave.min) && Array.isArray(wave.rms)
    && wave.max.length === wave.min.length && wave.rms.length === wave.max.length;
}

/** One object showing `target` instead of its own file, by the rules above. */
export function relinkElement(el: SlideElement, target: RelinkTarget): SlideElement {
  if (el.type === 'image') {
    const next = reframe({ ...el, src: target.src }, target);
    const oldName = relinkDisplayName(el.src);
    if (next.alt === oldName || next.alt === (el.src.split('/').pop() ?? '')) {
      next.alt = relinkDisplayName(target.src);
    }
    return next;
  }
  if (el.type === 'video') {
    const next = reframe(
      { ...el, src: target.src, poster: null, ...trimWithin(el.start, el.end, target.duration) },
      target,
    );
    delete next.editingPreviewTime;
    return next;
  }
  if (el.type === 'audio') {
    const next = { ...el, src: target.src, ...trimWithin(el.start, el.end, target.duration) };
    if (isWaveform(target.waveform)) next.waveform = target.waveform;
    else delete next.waveform;
    return next;
  }
  return el;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The forms that are real file references, the ones the Media panel counts
 * as uses: an HTML `src`/`poster` attribute and a CSS `url(...)`. Each keeps
 * what surrounds the path and swaps the path alone; a path inside a longer
 * name (`fig.png.bak`) does not match.
 */
function referencePatterns(oldSrc: string): RegExp[] {
  const path = `(\\./)?${escapeRegExp(oldSrc)}`;
  return [
    new RegExp(`(\\b(?:src|poster)\\s*=\\s*["'])${path}(?=[?#"'])`, 'gi'),
    new RegExp(`(url\\(\\s*["']?)${path}(?=[?#"')\\s])`, 'gi'),
  ];
}

function rewriteReferences(text: string, patterns: RegExp[], newSrc: string): string {
  let out = text;
  for (const pattern of patterns) {
    out = out.replace(pattern, (_match, lead: string, dot: string | undefined) => `${lead}${dot ?? ''}${newSrc}`);
  }
  return out;
}

/** The object with every real reference to the old file rewritten, or itself when there is none. */
function rewriteElementReferences(el: SlideElement, patterns: RegExp[], target: RelinkTarget, oldSrc: string): SlideElement {
  let out = el;
  if ((out.type === 'video' || out.type === 'web') && out.poster === oldSrc && target.kind === 'image') {
    out = { ...out, poster: target.src };
  }
  if (out.type === 'text' || out.type === 'html') {
    const html = rewriteReferences(out.html, patterns, target.src);
    if (html !== out.html) out = { ...out, html };
  }
  if (out.type === 'html' && out.css) {
    const css = rewriteReferences(out.css, patterns, target.src);
    if (css !== out.css) out = { ...out, css };
  }
  let style: Record<string, string> | null = null;
  for (const [key, value] of Object.entries(out.style)) {
    const rewritten = rewriteReferences(value, patterns, target.src);
    if (rewritten === value) continue;
    style ??= { ...out.style };
    style[key] = rewritten;
  }
  if (style) out = { ...out, style } as SlideElement;
  return out;
}

/** Is this object one layer of a before/after wipe on its slide? */
function inWipe(el: SlideElement, siblings: readonly SlideElement[]): boolean {
  if ((el.type === 'image' || el.type === 'video') && el.compare === 'wipe') return true;
  return siblings.some((other) => other !== el
    && (other.type === 'image' || other.type === 'video') && other.compare === 'wipe'
    && other.x === el.x && other.y === el.y && other.w === el.w && other.h === el.h);
}

/**
 * What replacing `oldSrc` with `target` changes in `deck`: on one object when
 * `options.elementId` is given, otherwise everywhere. Reads the deck only.
 */
export function planRelink(
  deck: Deck,
  oldSrc: string,
  target: RelinkTarget,
  options: RelinkOptions = {},
): RelinkPlan {
  const plan: RelinkPlan = {
    oldSrc, target, elements: [], backgrounds: [], slides: [], masters: [], elementGone: false, warnings: [],
  };
  if (!oldSrc || isPendingSrc(oldSrc) || oldSrc === target.src) return plan;
  const everywhere = options.elementId === undefined;
  const patterns = referencePatterns(oldSrc);
  const warn = (warning: RelinkWarning): void => {
    if (!plan.warnings.includes(warning)) plan.warnings.push(warning);
  };

  const visit = (holder: Holder, place: RelinkPlace): boolean => {
    let touched = false;
    if (everywhere && target.kind === 'image' && holder.background.image === oldSrc) {
      plan.backgrounds.push({ place });
      touched = true;
    }
    for (const el of holder.elements) {
      if (!everywhere && el.id !== options.elementId) continue;
      let after = el;
      if ('src' in el && el.src === oldSrc && relinkableKind(el) === target.kind) {
        after = relinkElement(el, target);
        if (inWipe(el, holder.elements)) warn('wipe');
        if (el.type === 'video' && el.syncGroup) warn('sync');
      }
      if (everywhere) after = rewriteElementReferences(after, patterns, target, oldSrc);
      if (after !== el) {
        plan.elements.push({ place, before: el, after });
        touched = true;
      }
    }
    return touched;
  };

  let found = everywhere;
  for (const slide of deck.slides) {
    if (!everywhere && !slide.elements.some((el) => el.id === options.elementId)) continue;
    found = true;
    if (visit(slide, { slideId: slide.id })) plan.slides.push(slide.id);
    if (!everywhere) break;
  }
  if (everywhere) {
    for (const [id, master] of masterEntries(deck)) {
      if (visit(master, { masterId: id })) plan.masters.push(id);
    }
  }
  plan.elementGone = !found;
  return plan;
}

/** True when the plan changes anything. */
export function relinkPlanChanges(plan: RelinkPlan): boolean {
  return plan.elements.length + plan.backgrounds.length > 0;
}

/** How many uses the plan changes: every object and background, for an honest count. */
export function relinkUseCount(plan: RelinkPlan): number {
  return plan.elements.length + plan.backgrounds.length;
}

function holderOf(deck: Deck, place: RelinkPlace): Holder | undefined {
  if ('slideId' in place) return deck.slides.find((slide) => slide.id === place.slideId);
  return deck.layoutMasters?.[place.masterId];
}

/** Apply the plan's changes that land on `place` to `holder`, in place. */
function applyToHolder(holder: Holder, place: RelinkPlace, plan: RelinkPlan): void {
  if (plan.backgrounds.some((change) => samePlace(change.place, place)) && holder.background.image === plan.oldSrc) {
    holder.background = { ...holder.background, image: plan.target.src };
  }
  for (const change of plan.elements) {
    if (!samePlace(change.place, place)) continue;
    const index = holder.elements.findIndex((el) => el.id === change.before.id);
    // Only an object still as the plan saw it: one a collaborator changed
    // meanwhile is left alone rather than overwritten with a stale copy.
    if (index >= 0 && sameElement(holder.elements[index], change.before)) holder.elements[index] = change.after;
  }
}

function sameElement(a: SlideElement, b: SlideElement): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Apply a plan to a deck in place: the editor's draft inside `store.commit`,
 * so the change is one undo step.
 */
export function applyRelinkPlan(deck: Deck, plan: RelinkPlan): void {
  for (const slideId of plan.slides) {
    const holder = holderOf(deck, { slideId });
    if (holder) applyToHolder(holder, { slideId }, plan);
  }
  for (const masterId of plan.masters) {
    const holder = holderOf(deck, { masterId });
    if (holder) applyToHolder(holder, { masterId }, plan);
  }
}

/**
 * The plan as collaboration operations, for the server and the CLI: one
 * `replaceElement` per changed object on a slide (text carrying the html it
 * was changed from, so a collaborator's typing in that box merges instead of
 * being overwritten), one `setSlideProperties` per slide background, and one
 * `updateDeck` for the slide designs when any changed. Only the touched
 * slides and objects are read; nothing here grows with the deck.
 */
export function relinkOperations(deck: Deck, plan: RelinkPlan): AgentOperation[] {
  const ops: AgentOperation[] = [];
  for (const change of plan.backgrounds) {
    const place = change.place;
    if (!('slideId' in place)) continue;
    const slide = deck.slides.find((candidate) => candidate.id === place.slideId);
    if (!slide) continue;
    ops.push({
      op: 'setSlideProperties',
      slideId: slide.id,
      slide: { id: slide.id, background: { ...slide.background, image: plan.target.src } },
    });
  }
  for (const change of plan.elements) {
    const place = change.place;
    if (!('slideId' in place)) continue;
    const op: AgentOperation = {
      op: 'replaceElement',
      slideId: place.slideId,
      elementId: change.before.id,
      element: change.after,
    };
    if ('html' in change.before && typeof change.before.html === 'string') op.baseHtml = change.before.html;
    ops.push(op);
  }
  if (plan.masters.length > 0 && deck.layoutMasters) {
    const masters = { ...deck.layoutMasters };
    for (const id of plan.masters) {
      const master = structuredClone(masters[id]);
      applyToHolder(master, { masterId: id }, plan);
      masters[id] = master;
    }
    ops.push({ op: 'updateDeck', layoutMasters: masters });
  }
  return ops;
}

/**
 * Which file `ref` means, for an agent naming the file to replace: a path as
 * the deck names it (`assets/fig.3f2a91c0.png`), the same without `assets/`,
 * or a file name as a person gave it (`fig.png`) when only one file the deck
 * uses has it. Only files the deck refers to can be named, so a path outside
 * the deck can never be reached through it.
 */
export function resolveRelinkSource(deck: Deck, ref: string): { src: string } | { error: string } {
  const used = [...deckReferencedAssets(deck)].filter((src) => src !== deck.theme && relinkKindOfPath(src) !== null);
  const clean = ref.replace(/^\.\//, '');
  for (const candidate of [clean, `assets/${clean}`]) if (used.includes(candidate)) return { src: candidate };
  const named = used.filter((src) => relinkDisplayName(src) === clean || src.split('/').pop() === clean);
  if (named.length === 1) return { src: named[0] };
  if (named.length > 1) return { error: `${ref} could mean ${named.join(', ')}; name one of them` };
  return {
    error: used.length === 0
      ? 'The deck uses no pictures, videos or sounds'
      : `The deck does not use ${ref}. It uses: ${used.join(', ')}`,
  };
}

/** The plan's notes in words, for an agent to pass on. */
export function relinkWarningText(plan: RelinkPlan): string[] {
  const notes: string[] = [];
  if (plan.warnings.includes('wipe')) notes.push('One side of a before/after wipe changed; check the two sides still line up.');
  if (plan.warnings.includes('sync')) notes.push('A video in a sync group changed; the group may now run a different length.');
  return notes;
}
