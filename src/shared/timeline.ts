import type { Slide, SlideElement, TimelineEntry } from './deck.js';
import { countParagraphs } from './paragraphs.js';
import {
  DEFAULT_TERM_DURATION,
  applyTermAction,
  defaultEmphasisDuration,
  initialTermStates,
  isEmphasisType,
  isTermBuild,
  type EmphasisType,
  termBuildLabels,
  type TermState,
} from './equationTerms.js';
import {
  applyLineAction,
  formatLineRanges,
  initialCodeLineStates,
  isLineBuild,
  lineBuildSteps,
  type CodeLineState,
} from './codeBlocks.js';

/**
 * Timeline reasoning, shared by the player and the editor's timeline panel.
 * DOM-free except for by-paragraph expansion, which counts paragraphs in the
 * target's HTML — slides without by-paragraph builds never touch the DOM.
 *
 * A slide is a sequence of *steps*. Step 0 is the state on slide entry; each
 * timeline entry with an `on: "click"` trigger starts a new step. Entries with
 * any other trigger belong to the step opened by the most recent click entry
 * (or to step 0 if they precede every click).
 */

/**
 * One runnable unit of the timeline: a stored entry, or a single paragraph of
 * a by-paragraph reveal. `sourceId` groups the fan-out back onto its card.
 */
export interface ExpandedEntry extends TimelineEntry {
  sourceId: string;
  /** Paragraph index for by-paragraph reveals; null for whole-element entries. */
  part: number | null;
  partCount: number;
}

/** An `appear` marked `byParagraph` reveals its text one paragraph at a time. */
export function isParagraphBuild(entry: TimelineEntry, slide: Slide): boolean {
  return (
    entry.action.type === 'appear' &&
    entry.action.value === 'byParagraph' &&
    findElement(slide, entry.action.target)?.type === 'text'
  );
}

/** How long a drawn-in line takes when its entry does not say. */
export const DEFAULT_DRAW_DURATION = 600;
/** How long a dissolve takes when its entry does not say (Keynote's default too). */
export const DEFAULT_DISSOLVE_DURATION = 1000;
/** How long a blur takes when its entry does not say. */
export const DEFAULT_BLUR_DURATION = 1000;
/** How long a pop takes when its entry does not say. */
export const DEFAULT_POP_DURATION = 500;
/** The size a pop grows from, and the size it overshoots to, when its entry does not say. */
export const DEFAULT_POP_FROM = 0.6;
export const DEFAULT_POP_PEAK = 1.06;

/** The sizes a pop moves through: from `from`, up to `peak`, settling at 1. */
export function popScales(entry: TimelineEntry): { from: number; peak: number } {
  return {
    from: entry.action.popFrom ?? DEFAULT_POP_FROM,
    peak: entry.action.popPeak ?? DEFAULT_POP_PEAK,
  };
}

/**
 * The animated forms an `appear` or a `disappear` can take. `dissolve` fades
 * any element in or out; `blur` fades it in out of a blur (or out into one);
 * `draw` draws a line or arrow in from its start; `pop` (appear only) grows the
 * element in from smaller, overshoots a little and settles.
 */
export type BuildEffect = 'draw' | 'dissolve' | 'blur' | 'pop' | 'terms' | 'emphasis';

/** The effect an entry animates with, or null for an instant change. */
export function buildEffect(entry: TimelineEntry, slide: Slide): BuildEffect | null {
  const { type, value } = entry.action;
  // A term fades in (or changes colour) and an emphasis swells or wobbles and
  // settles; both take time, so an "after previous" build waits them out like
  // any other.
  if (type === 'terms') return type;
  if (isEmphasisType(type)) return 'emphasis';
  if ((value === 'dissolve' || value === 'blur') && (type === 'appear' || type === 'disappear')) {
    return value;
  }
  if (value === 'pop' && type === 'appear') return 'pop';
  if (isDrawBuild(entry, slide)) return 'draw';
  return null;
}

/** Milliseconds an animated build takes. */
export function effectDuration(entry: TimelineEntry, effect: BuildEffect): number {
  return entry.action.duration
    ?? (effect === 'terms' ? DEFAULT_TERM_DURATION
      : effect === 'emphasis' ? defaultEmphasisDuration(entry.action.type as EmphasisType)
      : effect === 'draw' ? DEFAULT_DRAW_DURATION
      : effect === 'blur' ? DEFAULT_BLUR_DURATION
      : effect === 'pop' ? DEFAULT_POP_DURATION : DEFAULT_DISSOLVE_DURATION);
}

/**
 * An `appear` marked `draw` on a shape draws it in the way a pen would, as
 * Keynote's Line Draw does: a line or arrow from its start to its end, and a
 * rectangle, ellipse or drawn path along its outline, its fill following once
 * the outline is complete. Anything else so marked is an ordinary appear:
 * text and pictures have no stroke to follow.
 */
export function isDrawBuild(entry: TimelineEntry, slide: Slide): boolean {
  if (entry.action.type !== 'appear' || entry.action.value !== 'draw') return false;
  return findElement(slide, entry.action.target)?.type === 'shape';
}

/** Milliseconds a draw build takes. */
export function drawDuration(entry: TimelineEntry): number {
  return effectDuration(entry, 'draw');
}

/**
 * The timeline with by-paragraph entries fanned out into one unit per
 * paragraph, in document order — paragraphs cannot be reordered or split
 * apart, so a card stays a single stored entry and this expansion is where
 * it becomes steps. The card's trigger applies to every paragraph: `click`
 * takes one click each; any other trigger reveals the first paragraph on the
 * card's trigger and cascades the rest `afterPrev` with the card's delay.
 */
export function expandTimeline(slide: Slide): ExpandedEntry[] {
  const out: ExpandedEntry[] = [];
  for (const entry of slide.timeline) {
    // A code block built line by line fans out the same way, one unit per
    // line, each naming its lines so it can be run on its own
    // (shared/codeBlocks.ts). A build that names its lines is one unit.
    if (isLineBuild(entry, slide) && !entry.action.lines) {
      const steps = lineBuildSteps(entry, slide);
      if (steps.length > 0) {
        steps.forEach((lines, index) => out.push({
          id: index === 0 ? entry.id : `${entry.id}#l${index}`,
          sourceId: entry.id,
          part: null,
          partCount: 1,
          trigger: index === 0
            ? entry.trigger
            : { on: entry.trigger.on === 'click' ? 'click' : 'afterPrev', ref: null, delay: entry.trigger.delay },
          action: { ...entry.action, lines: formatLineRanges(lines) },
        }));
        continue;
      }
    }
    // An equation's terms fan out the same way, one unit per term label, each
    // naming its term so it can be run on its own.
    if (isTermBuild(entry) && !entry.action.term) {
      const labels = termBuildLabels(entry, slide);
      if (labels.length > 0) {
        labels.forEach((term, index) => out.push({
          id: index === 0 ? entry.id : `${entry.id}#t${index}`,
          sourceId: entry.id,
          part: null,
          partCount: 1,
          trigger: index === 0
            ? entry.trigger
            : { on: entry.trigger.on === 'click' ? 'click' : 'afterPrev', ref: null, delay: entry.trigger.delay },
          action: { ...entry.action, term },
        }));
        continue;
      }
    }
    if (!isParagraphBuild(entry, slide)) {
      out.push({ ...entry, sourceId: entry.id, part: null, partCount: 1 });
      continue;
    }
    const el = findElement(slide, entry.action.target) as Extract<SlideElement, { type: 'text' }>;
    const count = countParagraphs(el.html, entry.action.revealSubBullets);
    for (let part = 0; part < count; part++) {
      out.push({
        id: part === 0 ? entry.id : `${entry.id}#p${part}`,
        sourceId: entry.id,
        part,
        partCount: count,
        trigger: part === 0
          ? entry.trigger
          : {
              on: entry.trigger.on === 'click' ? 'click' : 'afterPrev',
              ref: null,
              delay: entry.trigger.delay,
            },
        action: entry.action,
      });
    }
  }
  return out;
}

/** Expanded timeline units grouped by the step they belong to. Always length >= 1. */
export function groupIntoSteps(slide: Slide): ExpandedEntry[][] {
  const steps: ExpandedEntry[][] = [[]];
  for (const entry of expandTimeline(slide)) {
    if (entry.trigger.on === 'click') steps.push([entry]);
    else steps[steps.length - 1].push(entry);
  }
  return steps;
}

/**
 * The click each unit of `expandTimeline(slide)` runs on, in the same order:
 * 0 for what builds as the slide appears, then 1, 2, ... The editor numbers
 * builds by these, on the slide and in the panel alike, so a number reads as
 * "comes on my n-th click".
 */
export function unitClicks(slide: Slide): number[] {
  let click = 0;
  return expandTimeline(slide).map((unit) => (unit.trigger.on === 'click' ? ++click : click));
}

/** Number of distinct states this slide advances through, minimum 1. */
export function stepCount(slide: Slide): number {
  return groupIntoSteps(slide).length;
}

/**
 * Which elements are visible before any step has run.
 *
 * An element starts hidden only if the first visibility action targeting it is
 * an `appear`; otherwise it is on screen from slide entry. That rule is what
 * makes "no timeline at all" mean "everything visible", so the common case
 * needs no authoring.
 */
export function initiallyHidden(slide: Slide): Set<string> {
  const hidden = new Set<string>();
  const decided = new Set<string>();
  for (const { action } of slide.timeline) {
    if (action.type !== 'appear' && action.type !== 'disappear') continue;
    if (decided.has(action.target)) continue;
    decided.add(action.target);
    if (action.type === 'appear') hidden.add(action.target);
  }
  return hidden;
}

export interface SlideState {
  /** Ids of elements that should be in the DOM and visible. */
  visible: Set<string>;
  /** Ids of video and audio elements that should be playing. */
  playing: Set<string>;
  /** Each element's classes at this step: its authored `class`, then `addClass`/`removeClass` on top. */
  classes: Map<string, Set<string>>;
  /** Seek positions in seconds requested by `seek` actions. */
  seeks: Map<string, number>;
  /** A count is meaningful only in the grouping of the active paragraph build. */
  parts: Map<string, { revealed: number; revealSubBullets?: boolean }>;
  /** For equations with term builds: which terms are still hidden, and term colours. */
  terms: Map<string, TermState>;
  /**
   * For code blocks with line builds: which lines are still hidden, and the
   * highlight or dim that holds. A block with none shows every line plainly.
   */
  lines: Map<string, CodeLineState>;
}

/**
 * The state a slide should be in at `step`, computed by replaying every entry
 * from step 0 up to and including `step` with delays collapsed to zero.
 *
 * This is the authority for *jumping* — restoring a slide when you arrow
 * backwards or reopen the deck mid-talk. Live forward playback uses the same
 * actions but honours `delay` and `mediaEnd`, so the two agree on the endpoint.
 */
export function resolveState(slide: Slide, step: number): SlideState {
  const hidden = initiallyHidden(slide);
  const state: SlideState = {
    visible: new Set(
      slide.elements.filter((e) => !hidden.has(e.id)).map((e) => e.id),
    ),
    playing: new Set(
      slide.elements
        .filter((e) => (e.type === 'video' || e.type === 'audio') && e.autoplay && !hidden.has(e.id))
        .map((e) => e.id),
    ),
    // Seeded with the authored classes so `removeClass` can take one away.
    classes: new Map(slide.elements.map((e) => [e.id, new Set(e.class)])),
    seeks: new Map(),
    // Seeding every by-paragraph target at zero tells the renderers which
    // elements need per-paragraph reconciliation even before their first step.
    parts: new Map(
      slide.timeline
        .filter((entry) => isParagraphBuild(entry, slide))
        .map((entry) => [entry.action.target, { revealed: 0 }]),
    ),
    terms: initialTermStates(slide),
    lines: initialCodeLineStates(slide),
  };

  const steps = groupIntoSteps(slide);
  const last = Math.min(step, steps.length - 1);
  for (let i = 0; i <= last; i++) {
    for (const entry of steps[i]) applyAction(state, entry, slide);
  }
  return state;
}

/** Fold a single timeline entry's action into a mutable state. */
export function applyAction(
  state: SlideState,
  entry: TimelineEntry | ExpandedEntry,
  slide: Slide,
): void {
  const { type, target, value } = entry.action;
  switch (type) {
    case 'appear': {
      const part = (entry as Partial<ExpandedEntry>).part;
      if (typeof part === 'number') {
        const previous = state.parts.get(target);
        const revealSubBullets = !!entry.action.revealSubBullets;
        const alreadyShown = previous && !!previous.revealSubBullets === revealSubBullets ? previous.revealed : 0;
        state.parts.set(target, { revealed: Math.max(alreadyShown, part + 1), revealSubBullets });
      }
      state.visible.add(target);
      // Revealing a video that wants to autoplay also starts it, so the common
      // "click to reveal a demo clip" case needs one entry rather than two.
      const el = findElement(slide, target);
      if ((el?.type === 'video' || el?.type === 'audio') && el.autoplay) state.playing.add(target);
      break;
    }
    case 'disappear':
      state.visible.delete(target);
      state.playing.delete(target);
      if (state.parts.has(target)) state.parts.set(target, { revealed: 0 });
      break;
    case 'play':
      state.playing.add(target);
      break;
    case 'pause':
      state.playing.delete(target);
      break;
    case 'seek':
      if (typeof value === 'number') state.seeks.set(target, value);
      break;
    case 'addClass':
      if (typeof value === 'string') classSet(state, target).add(value);
      break;
    case 'removeClass':
      if (typeof value === 'string') classSet(state, target).delete(value);
      break;
    case 'terms':
      applyTermAction(state.terms, entry, slide);
      break;
    // An emphasis changes nothing it leaves behind: the state after it is
    // the state before it, which is what makes it safe to jump over.
    case 'pulse':
    case 'jiggle':
    case 'pop':
      break;
    case 'lines':
      applyLineAction(state.lines, entry, slide);
      break;
  }
}

function classSet(state: SlideState, target: string): Set<string> {
  let set = state.classes.get(target);
  if (!set) {
    set = new Set();
    state.classes.set(target, set);
  }
  return set;
}

export function findElement(
  slide: Slide,
  id: string,
): SlideElement | undefined {
  return slide.elements.find((e) => e.id === id);
}

/** Absolute (slide, step) position, used for deck-wide navigation. */
export interface Cursor {
  slide: number;
  step: number;
}

/**
 * Advance one step, rolling onto the next presentable slide at the end.
 * Skipped slides are stepped over entirely; clamps at the end of the deck.
 */
export function nextCursor(slides: Slide[], cur: Cursor): Cursor {
  const slide = slides[cur.slide];
  if (slide && cur.step < stepCount(slide) - 1) {
    return { slide: cur.slide, step: cur.step + 1 };
  }
  for (let i = cur.slide + 1; i < slides.length; i++) {
    if (!slides[i].skipped) return { slide: i, step: 0 };
  }
  return cur;
}

/** A step whose every build is an emphasis: stepping back over it changes nothing. */
function isEmphasisStep(step: ExpandedEntry[] | undefined): boolean {
  return Boolean(step?.length) && step!.every((entry) => isEmphasisType(entry.action.type));
}

/**
 * Go back one step, rolling onto the *last* step of the previous slide so that
 * stepping backwards over a slide boundary restores the fully-built state
 * rather than resetting it. Steps that only play an emphasis are stepped over.
 */
export function prevCursor(slides: Slide[], cur: Cursor): Cursor {
  const slide = slides[cur.slide];
  if (slide && cur.step > 0) {
    // Undoing an emphasis changes nothing on screen, so a press that only
    // stepped back over one would look ignored: keep going until the step
    // undone is one that changed the picture. A slide whose steps so far were
    // all emphasis has nothing to undo, and goes back to the previous slide.
    const steps = groupIntoSteps(slide);
    let step = cur.step - 1;
    while (step > 0 && isEmphasisStep(steps[step + 1])) step -= 1;
    if (step > 0 || !isEmphasisStep(steps[1])) return { slide: cur.slide, step };
  }
  for (let i = cur.slide - 1; i >= 0; i--) {
    if (slides[i].skipped) continue;
    return { slide: i, step: stepCount(slides[i]) - 1 };
  }
  // The first slide: nothing before it, so its start, ready to play again.
  return cur.step > 0 ? { slide: cur.slide, step: 0 } : cur;
}
