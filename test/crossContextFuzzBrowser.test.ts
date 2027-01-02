import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Cdp, electronBinary, eventually, findTarget, wait } from './support/browserSession.js';
import {
  FAR,
  IMAGE,
  LIST,
  MOD,
  PARA,
  SHIFT,
  elementSelector,
  startCrossSession,
  type CrossSession,
  type CrossState,
} from './support/crossContextSession.js';
import { sidebarSelectionProbes } from './support/selectionSession.js';
import { multiPagePdf } from './support/mediaFixtures.js';

/**
 * Cross-context fuzz: a seeded random walk over a slide holding THREE
 * different elements — a paragraph textbox, a list textbox and an image —
 * plus a second slide, all driven by real input. The existing fuzzers each
 * work a single textbox, so every fault that needs two editing contexts, an
 * element selection, or a slide switch is outside their state space. This
 * walk's vocabulary is exactly those moves: clicking the other textbox
 * mid-typing, Escape and empty-canvas clicks mid-edit, shift-click
 * multi-select, marquee drags, rail hops mid-edit, double-clicking the image,
 * Cmd+B mid-word, undo/redo at random points, Backspace with an element
 * selection, Cmd+A in both contexts, Backspace on a multi-slide rail
 * selection (which must ask first; cancelled, or confirmed and undone), and
 * resizing a selected word from the sidebar's Font size field, flipping
 * the selection from the sidebar, panning and zooming the view with a
 * plain mouse and the keyboard (each time also showing or hiding the
 * rulers), picking up the pen to put it down again or to draw a line
 * that is undone, a freehand Pencil stroke (Shift+P) that is undone,
 * a line from the Shape menu whose points are opened with a double-click
 * and bent with Cmd/Ctrl-drag, then undone, and builds added in the Build
 * tab, picked together with Shift or Cmd/Ctrl and deleted with a key, and
 * a sound file pasted, switched to its speaker icon in Props and undone, and
 * a three-page PDF dropped, its page picked, changed from Props ("Change
 * page…", once cancelled with Escape) and undone.
 *
 * After EVERY step five oracles run: the whole-editor invariant set from
 * selectionSession, keystroke routing via per-step nonce strings, an element
 * census, an undo/redo round-trip check, and a page-error trap.
 *
 * Two bugs are already known and must not drown the walk:
 *  - clicking an already-selected box inside a multi-selection enters edit
 *    mode without narrowing the selection ("editing X while the selection is
 *    [X, …]") — counted, not reported;
 *  - formatting+typing coalescing into one undo entry — the round-trip oracle
 *    is deliberately insensitive to undo granularity, so it cannot re-fire.
 *
 * `CROSS_FUZZ_SEEDS`, `CROSS_FUZZ_STEPS` and `CROSS_FUZZ_TRACE=1` are the
 * knobs a failure needs.
 */
const DECK_ID = 'cross-context-fuzz';
const SEEDS = Number.parseInt(process.env.CROSS_FUZZ_SEEDS ?? '', 10) || 8;
const STEPS = Number.parseInt(process.env.CROSS_FUZZ_STEPS ?? '', 10) || 15;
const TRACE = process.env.CROSS_FUZZ_TRACE === '1';

let session: CrossSession;
let close: (() => Promise<void>) | null = null;

beforeAll(async () => {
  if (!electronBinary) return;
  const started = await startCrossSession(DECK_ID, 'Cross Context Fuzz');
  session = started.session;
  close = started.close;
}, 180_000);

afterAll(async () => {
  await close?.();
  close = null;
});

/** A small, reproducible pseudo-random source. */
function random(seed: number): () => number {
  let state = seed % 2147483647;
  if (state <= 0) state += 2147483646;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

/**
 * Element ids an op legitimately created and then undid within itself — the
 * blank slide a confirmed whole-deck delete leaves. A later redo, in this walk
 * or (the walks share one history) a later one, may bring them back, and that
 * is not undo materialising something new.
 */
const producedIds = new Set<string>();

const pick = <T,>(next: () => number, list: T[]): T =>
  list[Math.floor(next() * list.length)];

/**
 * Typed markers must be unique across the whole run, not just within a step:
 * undo can resurrect state from an earlier seed (the walks share one editor
 * and one history), so a reused marker string would let the routing oracle
 * blame a fresh keystroke for text a previous walk legitimately typed.
 */
let tokenCounter = 0;
/** Decimal, so every marker contains a digit and cannot collide with fixture
 * words ("item two" contains "wo", which a base-36 token once produced). */
const uniqueToken = () => `${tokenCounter++}`;

/**
 * KNOWN BUG #1 (selectionStateBugs.test.ts): a click on an already-selected
 * box inside a multi-selection begins an edit without narrowing the
 * selection. Its invariant signature is "editing X while the selection is
 * [... X ...]"; the same broken state also mislabels focus/caret against the
 * multi-selection, so those two strings are carved out only while the
 * signature itself is present.
 */
function splitKnown(problems: string[]): { known: string[]; unknown: string[] } {
  const known: string[] = [];
  const unknown: string[] = [];
  const signature = problems.find((problem) => {
    const match = /^editing (\S+) while the selection is \[(.*)\]$/.exec(problem);
    if (!match) return false;
    const listed = match[2].split(',').map((id) => id.trim());
    return listed.length > 1 && listed.includes(match[1]);
  });
  for (const problem of problems) {
    if (signature && problem === signature) known.push(problem);
    else unknown.push(problem);
  }
  return { known, unknown };
}

/**
 * BUG (new, found by this fuzzer — see the directed repro below): ending a
 * text-edit session that changed nothing leaves `style="outline: none;
 * cursor: text"` on the .text-content (beginTextEdit sets them at
 * canvas.ts:2189, commitTextEdit's no-change branch never clears them), and
 * the app's own render-invariant checker reports the canvas DOM as stale at
 * the next in-place patch. Counted here so it does not drown the walk.
 */
function isKnownStaleEditChrome(error: string): boolean {
  if (!error.includes('[render-invariant]')) return false;
  if (!error.includes('div.text-content')) return false;
  const properties = [...error.matchAll(/style\.([a-z-]+)/g)].map((m) => m[1]);
  return properties.length > 0 && properties.every((property) =>
    ['outline-color', 'outline-style', 'outline-width', 'cursor'].includes(property));
}

/**
 * BUG (new, found by this fuzzer — see the directed repro below): navigating
 * between two structurally identical slides takes render()'s in-place patch
 * path, which never rewrites slide-scoped DOM (data-slide-id stays on the
 * previous slide's value). Counted here so it does not drown the walk.
 */
function isKnownStaleSlideIdentity(error: string): boolean {
  return error.includes('[render-invariant]')
    && error.includes('@data-slide-id')
    && !/style\.[a-z-]+/.test(error);
}

type OpName =
  | 'click' | 'shift-click' | 'double-click text' | 'double-click image then text'
  | 'type nonce' | 'bold mid-word' | 'escape' | 'click empty' | 'marquee'
  | 'rail hop' | 'slide section round-trip' | 'undo' | 'redo' | 'undo round-trip' | 'delete selection'
  | 'cmd+a' | 'click with stray hover' | 'rail multi-delete' | 'stack key' | 'spelling fix'
  | 'size from sidebar' | 'flip from sidebar' | 'viewport gesture' | 'pen abandoned' | 'pen line undone'
  | 'present in editor' | 'present in window' | 'present shortcut' | 'video badge preference' | 'style round-trip' | 'pencil stroke undone' | 'line bent and undone' | 'build multi-delete' | 'sound shown as icon and undone'
  | 'slide size round-trip'
  | 'restore image aspect' | 'pdf export dialog cancelled' | 'pdf page picked, changed and undone';

/** A real mp3, pasted as a file copied in the file manager would be. */
const TONE_BASE64 = readFileSync(join(process.cwd(), 'test', 'fixtures', 'media', 'tone.mp3')).toString('base64');

/** Three pages, each its own shape and colour (red, blue, green). */
const PAGES_BASE64 = multiPagePdf([
  { w: 400, h: 300, rgb: [1, 0, 0] },
  { w: 300, h: 500, rgb: [0, 0, 1] },
  { w: 300, h: 300, rgb: [0, 1, 0] },
]).toString('base64');

interface Violation { seed: number; step: number; op: OpName; oracle: string; detail: string }

interface OracleStats {
  invariants: number;
  routing: number;
  census: number;
  undoRoundTrip: number;
  pageErrors: number;
  knownMultiSelectEdit: number;
  knownStaleEditChrome: number;
  knownStaleSlideIdentity: number;
}

describe.skipIf(!electronBinary)('cross-context fuzz over three elements and two slides', () => {
  it('opens and closes windowed playback between editing operations', async () => {
    await session.reset();
    await performOp('present in window', random(902026), await session.state(), () => {});
    await performOp('present in editor', random(902026), await session.state(), () => {});
    await performOp('present shortcut', random(902026), await session.state(), () => {});
    await performOp('video badge preference', random(902026), await session.state(), () => {});
    await performOp('pdf export dialog cancelled', random(902026), await session.state(), () => {});
    await performOp('restore image aspect', random(902026), await session.state(), () => {});
    await performOp('style round-trip', random(902026), await session.state(), () => {});
    await performOp('slide size round-trip', random(902026), await session.state(), (oracle, detail) => {
      throw new Error(`[${oracle}] ${detail}`);
    });
    expect(await session.problems()).toEqual([]);
  });

  it(`survives ${SEEDS} seeded walks of ${STEPS} cross-context steps`, {
    timeout: 30 * 60_000,
  }, async () => {
    const violations: Violation[] = [];
    const stats: OracleStats = {
      invariants: 0, routing: 0, census: 0, undoRoundTrip: 0, pageErrors: 0,
      knownMultiSelectEdit: 0, knownStaleEditChrome: 0, knownStaleSlideIdentity: 0,
    };
    const opCounts = new Map<OpName, number>();

    for (let seedIndex = 0; seedIndex < SEEDS; seedIndex++) {
      const seed = 90_2026 + seedIndex * 7919;
      const next = random(seed);
      await session.reset();
      await session.drainPageErrors();
      /** ids ever seen in the deck, slide-qualified — undo may resurrect any. */
      const everKnown = new Set(await session.allElementIds());
      /** what the census expects right now. */
      let expectedIds = [...everKnown];
      const steps: string[] = [];

      for (let step = 0; step < STEPS; step++) {
        const pre = await session.state();
        const op = chooseOp(next, pre);
        opCounts.set(op, (opCounts.get(op) ?? 0) + 1);
        steps.push(op);
        const label = `seed ${seed} step ${step + 1} (${op}) after [${steps.join(' → ')}]`;
        if (TRACE) console.log(label);

        const flag = (oracle: keyof OracleStats, detail: string) => {
          stats[oracle] += 1;
          violations.push({ seed, step: step + 1, op, oracle, detail: `${label}: ${detail}` });
        };

        let censusMode: 'same' | 'resync' | string[] = 'same';
        try {
          censusMode = await performOp(op, next, pre, flag);
        } catch (error) {
          flag('invariants', `the op itself failed: ${(error as Error).message}`);
          break;
        }

        // Oracle 1: the whole-editor invariant set, with the known-bug carve-out.
        const { known, unknown } = splitKnown(await session.problems());
        stats.knownMultiSelectEdit += known.length;
        if (unknown.length > 0) {
          flag('invariants', unknown.join(' | '));
          break; // a broken editor cascades; stop this seed at the first fault
        }

        // Oracle 3: element census — nothing appears or disappears except via
        // an explicit delete, and undo/redo only ever resurrect known ids.
        const ids = await session.allElementIds();
        if (new Set(ids).size !== ids.length) {
          flag('census', `duplicate element ids: [${ids.join(', ')}]`);
          break;
        }
        if (censusMode === 'resync') {
          const foreign = ids.filter((id) => !everKnown.has(id) && !producedIds.has(id));
          if (foreign.length > 0) {
            flag('census', `undo/redo materialised never-seen elements: [${foreign.join(', ')}]`);
            break;
          }
          expectedIds = ids;
        } else {
          const expected = Array.isArray(censusMode) ? censusMode : expectedIds;
          if ([...ids].sort().join('|') !== [...expected].sort().join('|')) {
            flag('census', `elements changed: expected [${expected.join(', ')}] got [${ids.join(', ')}]`);
            break;
          }
          expectedIds = expected;
        }
        for (const id of ids) everKnown.add(id);

        // Oracle 5: nothing on the page blew up.
        const errors = await session.drainPageErrors();
        stats.knownStaleEditChrome += errors.filter(isKnownStaleEditChrome).length;
        stats.knownStaleSlideIdentity += errors.filter(isKnownStaleSlideIdentity).length;
        const realErrors = errors.filter((error) =>
          !isKnownStaleEditChrome(error) && !isKnownStaleSlideIdentity(error));
        if (realErrors.length > 0) {
          flag('pageErrors', realErrors.join(' | '));
          break;
        }
      }
    }

    console.log('cross-context fuzz stats:', JSON.stringify({
      seeds: SEEDS,
      steps: STEPS,
      ops: Object.fromEntries(opCounts),
      oracleFirings: stats,
    }, null, 2));

    expect(
      violations,
      violations.map((v) => `[${v.oracle}] ${v.detail}`).join('\n\n'),
    ).toEqual([]);
  });
});

describe.skipIf(!electronBinary)('directed repros minimised from the fuzz walk', () => {
  // BUG (new): ending a text-edit session that changed nothing leaves the
  // edit-session inline styles (`outline: none; cursor: text`) on the
  // .text-content. beginTextEdit writes them (canvas.ts:2189-2190);
  // commitTextEdit removes contenteditable and the .editing class but never
  // these styles, and its no-change branch does not re-render either, so
  // after the session the box permanently shows a text cursor on hover and
  // the app's own render-invariant checker reports "canvas DOM is stale
  // after an in-place patch" at the next patch (here: nudging the box with an
  // arrow key; in the fuzz walk it was an undo). Expected: leaving an
  // unchanged edit restores the node exactly and no render-invariant error
  // fires. Observed: the stale styles persist and the checker fires.
  // Minimised from fuzz seed 941621 step 2 (double-click text → undo).
  it('leaves no stale edit styling after an unchanged edit session', {
    timeout: 120_000,
  }, async () => {
    await session.reset();
    await session.drainPageErrors();
    // A real history entry, so the later undo produces an in-place patch.
    await session.click(PARA);
    await session.key('ArrowRight', 39);
    await wait(200);
    await session.doubleClick(PARA); // enter edit
    await session.key('Escape', 27); // leave without changing anything
    const residue = await session.cdp.evaluate<string>(`(() => {
      const body = document.querySelector('${elementSelector(PARA)} .text-content');
      return body ? body.getAttribute('style') ?? '' : '(missing)';
    })()`);
    // Undoing the move patches the slide in place, which runs the app's own
    // staleness check while nothing is being edited.
    await session.clickEmpty();
    await session.chord('z', 'KeyZ', 90, MOD);
    await wait(300);

    const errors = await session.drainPageErrors();
    expect(
      errors,
      `stale edit chrome after an unchanged edit (inline style left behind: "${residue}")`,
    ).toEqual([]);
  });
});

describe.skipIf(!electronBinary)('directed repro: stale slide identity across a rail hop', () => {
  // BUG (new): navigating between two slides whose element lists are
  // structurally identical (here: both emptied by Cmd+A + Backspace) takes
  // the in-place patch path — render() checks sameStructure(renderedSlide,
  // slide) (canvas.ts:529) BEFORE it checks whether the slide index changed,
  // and sameStructure (canvas.ts:4486) compares only the elements, never the
  // slide's own identity or background. The canvas therefore keeps showing
  // the previous slide's DOM: data-slide-id stays stale (the app's own
  // render-invariant checker reports 'canvas has "slide-1", a fresh render
  // gives "slide-2"'), and anything else keyed off the slide node — e.g. a
  // different slide background — would keep the old slide's paint. Expected:
  // a rail hop always shows the target slide's DOM identity. Observed: the
  // slide node still carries the previous slide's data-slide-id. Minimised
  // from fuzz seed 989135 step 16.
  it('shows the target slide identity after hopping between identical slides', {
    timeout: 120_000,
  }, async () => {
    await session.reset();
    await session.drainPageErrors();
    // Empty slide 1 with real input: select every object, delete them.
    await session.chord('a', 'KeyA', 65, MOD);
    await session.key('Backspace', 8);
    // Empty slide 2 the same way. The rail keeps keyboard focus after a rail
    // click, so click the canvas first — otherwise Cmd+A selects slides.
    await session.clickRail(1);
    await session.clickEmpty();
    await session.chord('a', 'KeyA', 65, MOD);
    await session.key('Backspace', 8);
    await session.drainPageErrors();
    // Hop back: two structurally identical (empty) slides.
    await session.clickRail(0);
    await wait(300);

    const identity = await session.cdp.evaluate<{ dom: string; model: string }>(`(() => {
      const state = window.store.get();
      return {
        dom: document.querySelector('.slide-layer .slide')?.getAttribute('data-slide-id')
          ?? '(none)',
        model: state.deck.slides[state.slideIndex]?.id ?? '(none)',
      };
    })()`);
    const errors = (await session.drainPageErrors())
      .filter((error) => !isKnownStaleEditChrome(error));
    expect(
      identity.dom,
      `the canvas still shows ${identity.dom} after navigating to ${identity.model}`
      + (errors.length > 0 ? ` (page errors: ${errors.join(' | ')})` : ''),
    ).toBe(identity.model);
    expect(errors, 'no staleness reported by the render-invariant checker').toEqual([]);
  });
});

describe.skipIf(electronBinary)('cross-context fuzz (skipped)', () => {
  it('needs Electron', () => expect(electronBinary).toBe(''));
});

/** Pen ▾ → Pen, from whichever copy of the toolbar's control is showing. */
async function openPen(): Promise<void> {
  await session.cdp.evaluate(`[...document.querySelectorAll('.pen-tool-menu')]
    .find((node) => node.getBoundingClientRect().width > 0)?.click()`);
  await session.cdp.click('.pen-tool-popover [data-drawing-tool="pen"]', 'Pen ▾ → Pen');
  await wait(60);
}

/** Shape → `label`, from whichever copy of the toolbar's menu is showing. */
async function insertFromShapeMenu(label: string): Promise<void> {
  await session.cdp.evaluate(`[...document.querySelectorAll('.shape-menu-trigger')]
    .find((node) => node.getBoundingClientRect().width > 0 && node.textContent?.trim() === 'Shape')?.click()`);
  await session.cdp.clickByText('.shape-menu-item', label, `Shape → ${label}`);
  await wait(80);
}

const pencilIsOut = () => session.cdp.evaluate<boolean>(
  `document.querySelector('.canvas-host')?.classList.contains('pencil-tool') ?? false`);

/**
 * Slides in the deck. The walks share one history, so a redo can bring back
 * a confirmed whole-deck deletion (see 'rail multi-delete') and leave one.
 */
const slideCount = () => session.cdp.evaluate<number>('window.store.get().deck.slides.length');

const penIsDown = () => session.cdp.evaluate<boolean>(
  `document.querySelector('.canvas-host')?.classList.contains('pen-tool') ?? false`);

/** The elements an op can aim at on the current slide, live. */
function targetsOn(pre: CrossState): string[] {
  const known = [PARA, LIST, IMAGE, FAR];
  return pre.elements.filter((id) => known.includes(id));
}

function chooseOp(next: () => number, pre: CrossState): OpName {
  const targets = targetsOn(pre);
  const ops: OpName[] = [];
  const add = (op: OpName, weight: number) => {
    for (let i = 0; i < weight; i++) ops.push(op);
  };
  add('present in window', 1);
  add('present in editor', 1);
  add('present shortcut', 1);
  if (pre.elements.includes(PARA) && pre.elements.includes(LIST)) add('style round-trip', 1);
  add('video badge preference', 1);
  if (targets.length > 0) {
    add('click', 3);
    add('shift-click', 2);
    add('click with stray hover', 1);
    if (targets.some((id) => id !== IMAGE)) add('double-click text', 3);
  }
  if (pre.slideIndex === 0 && pre.elements.includes(IMAGE)
    && pre.elements.some((id) => id === PARA || id === LIST)) {
    add('double-click image then text', 1);
  }
  if (pre.editing !== null) {
    add('type nonce', 3);
    add('bold mid-word', 2);
    add('click', 2); // click the other box mid-typing, no Escape first
    add('spelling fix', 1);
    add('size from sidebar', 2);
  }
  add('escape', 1);
  add('click empty', 1);
  add('marquee', 1);
  add('rail hop', 2);
  if (pre.editing === null) add('slide section round-trip', 1);
  add('undo', 2);
  add('redo', 1);
  add('undo round-trip', 1);
  if (pre.editing === null && pre.selection.length > 0) add('delete selection', 2);
  if (pre.editing === null && pre.selection.length > 0) add('flip from sidebar', 1);
  add('cmd+a', 1);
  add('rail multi-delete', 1);
  add('stack key', 1);
  add('viewport gesture', 2);
  if (pre.editing === null) {
    if (pre.elements.includes(IMAGE)) add('restore image aspect', 1);
    add('pen abandoned', 1);
    add('pen line undone', 1);
    add('pencil stroke undone', 1);
    add('line bent and undone', 1);
    if (targets.length >= 2) add('build multi-delete', 1);
    add('sound shown as icon and undone', 1);
    add('pdf export dialog cancelled', 1);
    add('pdf page picked, changed and undone', 1);
    add('slide size round-trip', 1);
  }
  return pick(next, ops);
}

/**
 * Perform one op and run its op-specific oracle (keystroke routing, deletion,
 * round-trip). Returns how the census should treat the step: 'same' (no
 * element change allowed), 'resync' (undo/redo/round-trip may restore any
 * known state), or the explicit id list expected after a delete.
 */
async function performOp(
  op: OpName,
  next: () => number,
  pre: CrossState,
  flag: (oracle: 'routing' | 'undoRoundTrip' | 'census', detail: string) => void,
): Promise<'same' | 'resync' | string[]> {
  const targets = targetsOn(pre);
  switch (op) {
    case 'style round-trip': {
      const before = await session.deckSnapshot();
      await session.click(PARA);
      await session.chord('ç', 'KeyC', 67, MOD | 1);
      await session.click(LIST);
      await session.chord('√', 'KeyV', 86, MOD | 1);
      if (await session.deckSnapshot() !== before) await session.chord('z', 'KeyZ', 90, MOD);
      expect(await session.deckSnapshot()).toBe(before);
      return 'same';
    }
    case 'pdf export dialog cancelled': {
      // File > Export PDF..., an option changed, then backed out three ways:
      // nothing is exported, nothing in the deck changes, nothing is
      // remembered. This harness is the browser client, which prints through
      // the browser and so does not offer the image quality the desktop app
      // does (pdfImageQualityDesktopBrowser.test.ts drives that one).
      const before = await session.deckSnapshot();
      const remembered = await session.cdp.evaluate<string | null>("localStorage.getItem('deckwerk.pdfExport.imageQuality')");
      const compact = await session.cdp.evaluate<boolean>(`[...document.querySelectorAll('.shape-menu-trigger')]
        .some((t) => t.textContent.trim() === 'File' && t.getClientRects().length)`);
      await session.cdp.clickByText('.shape-menu-trigger', compact ? 'File' : 'Save As…');
      await session.cdp.clickByText('.shape-menu-item', compact ? 'Export PDF…' : 'PDF…');
      const way = pick(next, ['cancel', 'escape', 'outside'] as const);
      try {
        await eventually(() => session.cdp.evaluate<boolean>("Boolean(document.querySelector('.pdf-export-dialog .pdf-export-builds input'))"),
          'the PDF dialog did not open');
        expect(await session.cdp.evaluate<boolean>("Boolean(document.querySelector('.pdf-export-dialog select'))")).toBe(false);
        await session.cdp.click('.pdf-export-dialog .pdf-export-builds input', 'Include each stage of builds');
        if (way === 'cancel') await session.cdp.clickByText('.pdf-export-dialog button', 'Cancel');
        else if (way === 'escape') await session.key('Escape', 27);
        else {
          const corner = await session.cdp.evaluate<{ x: number; y: number }>(`(() => {
            const r = document.querySelector('.workflow-overlay').getBoundingClientRect();
            return { x: r.left + 4, y: r.top + 4 };
          })()`);
          await session.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...corner, button: 'left', clickCount: 1 });
          await session.cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...corner, button: 'left', clickCount: 1 });
        }
        await eventually(() => session.cdp.evaluate<boolean>("!document.querySelector('.pdf-export-dialog')"),
          `the PDF dialog stayed open after ${way}`);
      } finally {
        // A failed check must not leave the overlay over every later step.
        await session.cdp.evaluate("document.querySelector('.pdf-export-dialog')?.closest('.workflow-overlay')?.remove(); true");
      }
      expect(await session.cdp.evaluate<string | null>("localStorage.getItem('deckwerk.pdfExport.imageQuality')")).toBe(remembered);
      expect(await session.cdp.evaluate<number>('document.querySelectorAll(".workflow-overlay").length')).toBe(0);
      expect(await session.deckSnapshot()).toBe(before);
      return 'same';
    }
    case 'slide size round-trip': {
      // Design → Slide size, picked by keyboard type-ahead: the canvas takes
      // the new shape and no object on any slide moves; undoing every change
      // the walk made returns the deck exactly. Then back to Props, where the
      // other sidebar ops expect to find their fields.
      const menu = '#themePanel [data-control="slide-size"]';
      const slides = () => session.cdp.evaluate<string>('JSON.stringify(window.store.get().deck.slides)');
      const sized = () => session.cdp.evaluate<string>(`(() => {
        const { canvas, layoutMasters, slides } = window.store.get().deck;
        return JSON.stringify({ canvas, layoutMasters, slides });
      })()`);
      const canvasOf = () => session.cdp.evaluate<string>('JSON.stringify(window.store.get().deck.canvas)');
      const before = await sized();
      const canvasBefore = await canvasOf();
      const slidesBefore = await slides();
      await session.cdp.click('#side-tabs button[data-panel="themePanel"]', 'Design tab');
      const start = await eventually(
        () => session.cdp.evaluate<string>(`document.querySelector(${JSON.stringify(menu)})?.value ?? ''`),
        'the Design tab did not show the slide size',
        (value) => value !== '',
      );
      const walk = await session.cdp.chooseByKeys(menu, pick(next, ['standard-4-3', 'wide-16-10', 'a4-portrait']), 'Slide size menu');
      const changes = walk.filter((value, index) => value !== (index === 0 ? start : walk[index - 1])).length;
      const canvas = await canvasOf();
      if (changes > 0 && canvas === canvasBefore) {
        flag('routing', `choosing ${walk.join(' → ')} in the Slide size menu left the canvas at ${canvas}`);
      }
      if (await slides() !== slidesBefore) {
        flag('census', `changing the slide size to ${canvas} changed a slide; diff: ${firstDiff(slidesBefore, await slides())}`);
      }
      await session.cdp.click('#side-tabs button[data-panel="inspector"]', 'Props tab');
      for (let undo = 0; undo < changes; undo++) {
        await session.chord('z', 'KeyZ', 90, MOD);
        await wait(150);
      }
      let after = await sized();
      for (let poll = 0; poll < 10 && after !== before; poll++) {
        await wait(200);
        after = await sized();
      }
      if (after !== before) {
        flag('undoRoundTrip', `undoing ${changes} slide size change(s) did not restore the deck;`
          + ` diff: ${firstDiff(before, after)}`);
      }
      return 'same';
    }
    case 'video badge preference': {
      const shown = await session.cdp.evaluate<string>('document.documentElement.dataset.showVideoBadges');
      await session.cdp.click('.brand-button');
      // Opening the menu commits any live text edit. Only toggling the preference must be a no-op.
      const before = await session.deckSnapshot();
      await session.cdp.clickByText('[role="menuitemcheckbox"]', 'Show video badges');
      expect(await session.cdp.evaluate<string>('document.documentElement.dataset.showVideoBadges')).toBe(shown === 'false' ? 'true' : 'false');
      expect(await session.deckSnapshot()).toBe(before);
      return 'same';
    }
    case 'present shortcut':
    case 'present in editor':
    case 'present in window': {
      const before = await session.deckSnapshot();
      // The hidden Electron harness exercises floating-window fallback.
      if (op !== 'present in editor') await session.cdp.evaluate(`Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true }); true`);
      await session.cdp.click('[aria-label="Presentation options"]');
      await session.cdp.clickByText('button', op === 'present in editor' ? 'In Editor' : 'In Window');
      if (op === 'present shortcut') {
        await session.cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'π', code: 'KeyP', windowsVirtualKeyCode: 80, modifiers: 5 });
        await session.cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'π', code: 'KeyP', windowsVirtualKeyCode: 80, modifiers: 5 });
      } else await session.cdp.clickByText('button', 'Present', 'Present');
      const inEditor = op === 'present in editor';
      let playback = session.cdp;
      if (!inEditor) {
        const target = await findTarget(session.debugPort, t => t.title === 'DeckWerk — Presenting', () => '');
        playback = await Cdp.connect(target.webSocketDebuggerUrl!);
      }
      try {
        await eventually(
          async () => playback.evaluate(`!!document.querySelector('iframe[src*="present.html"]')?.contentDocument?.querySelector('#stage .slide')`),
          'The presentation did not paint in its playback surface', Boolean,
        );
        expect(await session.cdp.evaluate('document.fullscreenElement === null')).toBe(true);
        if (op === 'present in editor') {
          const visible = await session.cdp.evaluate<number[]>(`[...document.querySelectorAll('.rail-item[data-index]:not(.skipped)')].map(row => Number(row.dataset.index))`);
          if (visible.length) {
            const index = pick(next, visible);
            const wanted = await session.cdp.evaluate<string>(`window.store.get().deck.slides[${index}].id`);
            await session.clickRail(index);
            await eventually(() => session.cdp.evaluate<string>(`document.querySelector('iframe[data-editor-presentation]')?.contentDocument?.querySelector('#stage .slide')?.dataset.slideId`),
              'rail navigation did not reach the playing slide', id => id === wanted);
          }
        }
        await playback.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', windowsVirtualKeyCode: 27 }).catch((error: Error) => {
          if (!error.message.includes('connection closed')) throw error;
        });
        await eventually(async () => session.cdp.evaluate(`!document.querySelector('iframe[src*="present.html"]')`),
          'Escape did not return to the editor', Boolean);
      } finally {
        if (playback !== session.cdp) playback.close();
      }
      expect(await session.deckSnapshot()).toBe(before);
      return 'same';
    }
    case 'click':
      await session.click(pick(next, targets));
      return 'same';
    case 'shift-click':
      await session.shiftClick(pick(next, targets));
      return 'same';
    case 'click with stray hover': {
      // A click is not a drag, whatever the window system reports in between:
      // nothing on the slide may have moved.
      const where = `(() => {
        const state = window.store.get();
        return Object.fromEntries(state.deck.slides[state.slideIndex].elements
          .map((element) => [element.id, element.x + ',' + element.y]));
      })()`;
      const before = await session.cdp.evaluate<Record<string, string>>(where);
      await session.clickWithStrayHover(pick(next, targets));
      const after = await session.cdp.evaluate<Record<string, string>>(where);
      for (const [id, at] of Object.entries(before)) {
        if (after[id] !== undefined && after[id] !== at) {
          flag('census', `${id} moved from ${at} to ${after[id]} on a click with a stray hover`);
        }
      }
      return 'same';
    }
    case 'double-click text':
      await session.doubleClick(pick(next, targets.filter((id) => id !== IMAGE)));
      return 'same';
    case 'double-click image then text': {
      await session.doubleClick(IMAGE);
      const boxes = targets.filter((id) => id === PARA || id === LIST);
      await session.doubleClick(pick(next, boxes));
      return 'same';
    }
    case 'type nonce': {
      const nonce = `q${uniqueToken()}z`;
      await session.type(nonce);
      await wait(120);
      await checkRouting(pre, nonce, flag);
      return 'same';
    }
    case 'bold mid-word': {
      const head = `w${uniqueToken()}`;
      const tail = `t${uniqueToken()}x`;
      await session.type(head);
      await session.chord('b', 'KeyB', 66, MOD);
      await session.type(tail);
      await wait(120);
      await checkRouting(pre, head, flag);
      await checkRouting(pre, tail, flag);
      return 'same';
    }
    case 'size from sidebar': {
      // Select a word, resize it from the sidebar's Font size field, and click
      // back into the text. While the field has focus the edit, the selection
      // and its paint survive (the browser's own selection moved into the
      // field, so the editor shows it); back in the text the paint is gone.
      const editing = pre.editing!;
      const probes = sidebarSelectionProbes(session.cdp);
      const length = (await session.textOf(editing)).length;
      if (length > 0) await probes.selectWord(editing, Math.min(6, length - 1));
      const selected = await probes.selectedText();
      await probes.setField('Font size', pick(next, ['36', '44']));
      const after = await session.state();
      if (after.editing !== editing) {
        flag('routing', `sizing from the sidebar ended the edit of ${editing}`
          + ` (now ${after.editing ?? 'nothing'})`);
        return 'same';
      }
      if (selected) {
        const still = await probes.selectedText();
        if (still !== selected) {
          flag('routing', `sizing from the sidebar changed the selection from`
            + ` ${JSON.stringify(selected)} to ${JSON.stringify(still)}`);
        }
        const painted = await probes.paintedSelection();
        if (painted.join('') !== selected) {
          flag('routing', `the selection ${JSON.stringify(selected)} shows as`
            + ` ${JSON.stringify(painted)} while the Font size field has focus`);
        }
      }
      if (length > 0) {
        await session.cdp.clickTextAtOffset(`${elementSelector(editing)} .text-content`, 0,
          `the start of ${editing}`);
        await wait(80);
      } else {
        await session.click(editing);
      }
      const back = await session.state();
      if (back.editing !== editing || back.focus !== `inside ${editing}`) {
        flag('routing', `clicking back into ${editing} from the sidebar left editing`
          + ` ${back.editing ?? 'nothing'} with focus ${back.focus}`);
      }
      const kept = await probes.keptHighlight();
      if (kept.length > 0) {
        flag('routing', `the kept selection ${JSON.stringify(kept)} survived the click back`
          + ` into ${editing}`);
      }
      return 'same';
    }
    case 'restore image aspect': {
      await session.click(IMAGE);
      const read = () => session.cdp.evaluate<{ w: number; h: number; fit: string }>(
        `window.store.slide.elements.find(e => e.id === ${JSON.stringify(IMAGE)})`);
      const before = await read();
      await session.cdp.click('[data-action="restore-aspect"]');
      const after = await read();
      // The fixture is a square PNG in a rectangular frame.
      expect(after.w).toBeCloseTo(after.h);
      expect(after.fit).toBe(before.fit);
      return 'same';
    }
    case 'flip from sidebar': {
      // Props → Geometry → Flip, with a real click: every selected object
      // mirrors where it stands (its box never moves) and nothing else does.
      const axis = pick(next, ['horizontal', 'vertical'] as const);
      const read = (fields: string) => session.cdp.evaluate<string>(
        `JSON.stringify(window.store.selectedElements().map((e) => [e.id, ${fields}]))`,
      );
      const boxes = await read('e.x, e.y, e.w, e.h');
      const flips = await read('Boolean(e.flipX), Boolean(e.flipY)');
      await session.cdp.click(`.geometry-section button[data-flip="${axis}"]`, `Flip ${axis}`);
      await wait(80);
      const after = await read('e.x, e.y, e.w, e.h');
      if (after !== boxes) flag('routing', `flipping ${axis} moved the selection: ${boxes} -> ${after}`);
      if (await read('Boolean(e.flipX), Boolean(e.flipY)') === flips) {
        flag('routing', `flipping ${axis} left ${pre.selection.join(', ')} unflipped`);
      }
      return 'same';
    }
    case 'escape':
      await session.key('Escape', 27);
      return 'same';
    case 'click empty':
      await session.clickEmpty();
      return 'same';
    case 'marquee': {
      const layer = await session.boxOf('.slide-layer');
      const sweepTo = pre.slideIndex === 0
        ? pick(next, [PARA, LIST, IMAGE].filter((id) => pre.elements.includes(id)))
        : pre.elements.includes(FAR) ? FAR : null;
      const end = sweepTo
        ? await session.boxOf(elementSelector(sweepTo))
        : { left: layer.left, top: layer.top, width: 10, height: 10 };
      await session.dragPath([
        { x: layer.left + layer.width * 0.55, y: layer.top + layer.height * 0.94 },
        { x: layer.left + layer.width * 0.4, y: layer.top + layer.height * 0.6 },
        { x: end.left + end.width / 2, y: end.top + end.height / 2 },
      ]);
      return 'same';
    }
    case 'slide section round-trip': {
      if (await slideCount() < 2) return 'same';
      if (await session.cdp.evaluate<boolean>('window.store.get().deck.slides.some((s) => s.indentLevel)')) return 'same';
      await session.clickRail(1);
      await session.key('Tab', 9);
      expect(await session.cdp.evaluate<number>('window.store.get().deck.slides[1].indentLevel')).toBe(1);
      await session.clickRail(0);
      await session.key('ArrowLeft', 37);
      expect(await session.cdp.evaluate<number>('document.querySelectorAll(".rail-item[data-index]").length'))
        .toBe(await slideCount() - 1);
      await session.key('ArrowRight', 39);
      await session.clickRail(1);
      await session.chord('Tab', 'Tab', 9, 8);
      expect(await session.cdp.evaluate<number>('window.store.get().deck.slides[1].indentLevel ?? 0')).toBe(0);
      return 'same';
    }
    case 'rail hop': {
      if (await slideCount() < 2) return 'same';
      const other = pre.slideIndex === 0 ? 1 : 0;
      await session.clickRail(other);
      if (next() < 0.6) await session.clickRail(pre.slideIndex);
      return 'same';
    }
    case 'undo':
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      return 'resync';
    case 'redo':
      await session.chord('z', 'KeyZ', 90, MOD | 8);
      await wait(250);
      return 'resync';
    case 'undo round-trip': {
      // Oracle 4: undo then redo must return to the pre-undo committed state.
      // This is deliberately insensitive to undo granularity, so the known
      // formatting+typing coalescing bug cannot re-fire here.
      if (pre.editing !== null) {
        await session.key('Escape', 27);
      }
      await wait(900); // let any typing run seal
      const before = await session.deckSnapshot();
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      await session.chord('z', 'KeyZ', 90, MOD | 8);
      await wait(400);
      let after = await session.deckSnapshot();
      for (let poll = 0; poll < 10 && after !== before; poll++) {
        await wait(200);
        after = await session.deckSnapshot();
      }
      if (after !== before) {
        flag('undoRoundTrip', `undo+redo did not restore the committed deck;`
          + ` diff: ${firstDiff(before, after)}`);
      }
      return 'resync';
    }
    case 'delete selection': {
      const texts = await session.allTexts();
      const survivors = pre.elements.filter((id) => !pre.selection.includes(id));
      const useForwardDelete = next() < 0.4;
      if (useForwardDelete) await session.key('Delete', 46);
      else await session.key('Backspace', 8);
      await wait(150);
      // Element selection + Backspace/Delete must delete the elements, and
      // must never eat text out of a box that was not focused.
      const post = await session.state();
      const remaining = post.elements;
      for (const id of pre.selection) {
        if (remaining.includes(id)) {
          flag('census', `selected ${id} survived ${useForwardDelete ? 'Delete' : 'Backspace'}`);
        }
      }
      const afterTexts = await session.allTexts();
      for (const id of survivors) {
        if (afterTexts[id] !== undefined && texts[id] !== undefined
          && afterTexts[id] !== texts[id]) {
          flag('routing', `deleting the selection changed text in unselected ${id}: `
            + `"${texts[id]}" -> "${afterTexts[id]}"`);
        }
      }
      const expected = (await session.allElementIds());
      return expected;
    }
    case 'stack key': {
      // [ ] restack the selection, but inside a text edit they are text: the
      // character goes into the box and nothing moves in the stack.
      const stacking = () => session.cdp.evaluate<string>(`JSON.stringify(window.store.slide.elements.map((e) => [e.id, e.z]))`);
      const before = await stacking();
      await session.stackKey(next() < 0.5, next() < 0.5);
      if (pre.editing !== null) {
        const after = await stacking();
        if (after !== before) flag('routing', `a bracket typed into ${pre.editing} restacked the slide: ${before} -> ${after}`);
      }
      return 'same';
    }
    case 'cmd+a':
      await session.chord('a', 'KeyA', 65, MOD, pre.editing !== null ? ['selectAll'] : undefined);
      return 'same';
    case 'pen abandoned': {
      // Pen ▾ → Pen, one point, Escape: nothing is drawn, and the
      // pen is put down.
      await openPen();
      await session.cdp.clickWithin('.slide-layer', 0.45, 0.96, 'a pen point');
      await session.key('Escape', 27);
      if (await penIsDown()) flag('routing', 'Escape left the pen drawing');
      return 'same';
    }
    case 'pen line undone': {
      // Two points and Return draw a line; undo takes it away whole.
      const before = await session.deckSnapshot();
      const idsBefore = await session.allElementIds();
      await openPen();
      await session.cdp.clickWithin('.slide-layer', 0.45, 0.96, 'a pen point');
      await session.cdp.clickWithin('.slide-layer', 0.6, 0.96, 'a second pen point');
      await session.key('Enter', 13);
      await wait(120);
      if (await penIsDown()) flag('routing', 'Return left the pen drawing');
      const drawn = await session.allElementIds();
      if (drawn.length !== idsBefore.length + 1) {
        flag('census', `the pen drew ${drawn.length - idsBefore.length} objects, not one`);
      }
      for (const id of drawn) producedIds.add(id);
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      if (await session.deckSnapshot() !== before) flag('undoRoundTrip', 'undo did not take back the drawn line');
      return 'same';
    }
    case 'pencil stroke undone': {
      // Shift+P, one freehand stroke: one smooth path, the pencil still out
      // for the next; Escape puts it down, and one undo takes the stroke back.
      const before = await session.deckSnapshot();
      const idsBefore = await session.allElementIds();
      await session.chord('P', 'KeyP', 80, SHIFT);
      await wait(60);
      if (!await pencilIsOut()) {
        flag('routing', 'Shift+P did not take up the pencil');
        return 'same';
      }
      const layer = await session.boxOf('.slide-layer');
      const at = (fx: number, fy: number) => ({ x: layer.left + layer.width * fx, y: layer.top + layer.height * fy });
      await session.dragPath([at(0.3, 0.9), at(0.38, 0.84), at(0.46, 0.93), at(0.54, 0.85), at(0.62, 0.92)]);
      await wait(120);
      const drawn = await session.allElementIds();
      if (drawn.length !== idsBefore.length + 1) {
        flag('census', `one pencil stroke drew ${drawn.length - idsBefore.length} objects, not one`);
      }
      for (const id of drawn) producedIds.add(id);
      if (!await pencilIsOut()) flag('routing', 'the pencil went down after one stroke');
      await session.key('Escape', 27);
      if (await pencilIsOut()) flag('routing', 'Escape left the pencil out');
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      if (await session.deckSnapshot() !== before) flag('undoRoundTrip', 'undo did not take back the pencil stroke');
      return 'same';
    }
    case 'line bent and undone': {
      // Shape → Line, a double-click opens its two points, Cmd/Ctrl-drag on
      // its middle bends it into a curve that is still a line; Escape, then
      // two undos take back the bend and the line.
      const before = await session.deckSnapshot();
      const idsBefore = await session.allElementIds();
      await insertFromShapeMenu('Line');
      const added = (await session.allElementIds()).filter((id) => !idsBefore.includes(id));
      if (added.length !== 1) {
        flag('census', `Shape → Line added ${added.length} objects, not one`);
        return 'resync';
      }
      producedIds.add(added[0]);
      // Census ids are "slide:element".
      const id = added[0].slice(added[0].indexOf(':') + 1);
      const box = await session.boxOf(elementSelector(id));
      const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      await session.cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...middle, button: 'none', buttons: 0 });
      for (const clickCount of [1, 2]) {
        await session.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...middle, button: 'left', buttons: 1, clickCount });
        await session.cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...middle, button: 'left', buttons: 0, clickCount });
      }
      await wait(120);
      const editing = await session.cdp.evaluate<number>(`document.querySelectorAll('.path-anchor').length`);
      if (editing !== 2) {
        flag('routing', `double-clicking a line showed ${editing} points, not its two ends`);
        await session.key('Escape', 27);
        return 'resync';
      }
      const modifiers = MOD;
      await session.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...middle, button: 'left', buttons: 1, clickCount: 1, modifiers });
      for (const dy of [-20, -50, -80]) {
        await session.cdp.call('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: middle.x, y: middle.y + dy, button: 'left', buttons: 1, modifiers,
        });
        await wait(30);
      }
      await session.cdp.call('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: middle.x, y: middle.y - 80, button: 'left', buttons: 0, clickCount: 1, modifiers,
      });
      await wait(120);
      const bent = await session.cdp.evaluate<{ shape: string; control: unknown } | null>(
        `(() => { const el = window.store.slide?.elements.find((e) => e.id === ${JSON.stringify(id)}); return el ? { shape: el.shape, control: el.control ?? null } : null; })()`);
      if (!bent || bent.shape !== 'line' || !bent.control) {
        flag('census', `bending a line left ${JSON.stringify(bent)}, not a curved line`);
      }
      await session.key('Escape', 27);
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(200);
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      if (await session.deckSnapshot() !== before) flag('undoRoundTrip', 'two undos did not take back the bent line');
      return 'same';
    }
    case 'viewport gesture':
      await viewportGesture(next, pre, flag);
      return 'same';
    case 'build multi-delete': {
      // Two objects get a build each in the Build tab; both builds are picked
      // in the build order (Shift, or Cmd/Ctrl, on the second row) and a
      // deletion key removes them -- the builds only, never the objects the
      // window's own Delete would take. Two undos restore the deck.
      const before = await session.deckSnapshot();
      const timeline = () => session.cdp.evaluate<string[]>('window.store.slide.timeline.map((entry) => entry.id)');
      const builds = await timeline();
      const [first, second] = [...targets].sort(() => next() - 0.5);
      // Objects first: picking one ends a multi-slide rail selection, which
      // leaves only Props and Design open.
      await session.click(first);
      await session.shiftClick(second);
      await session.cdp.click('#side-tabs button[data-panel="timeline"]', 'Build tab');
      await session.cdp.clickByText('.build-elements-section .panel-action', 'Add animation', 'Add animation');
      await wait(120);
      const added = (await timeline()).filter((id) => !builds.includes(id));
      if (added.length !== 2) {
        flag('census', `Add animation on two objects added ${added.length} builds`);
        await session.cdp.click('#side-tabs button[data-panel="inspector"]', 'Props tab');
        return 'resync';
      }
      const row = (id: string) => `.build-overview-row[data-entry-id="${id}"]`;
      await session.cdp.click(row(added[0]), 'the first new build');
      await session.cdp.clickModified(row(added[1]), next() < 0.5 ? SHIFT : MOD, 'the second new build');
      await wait(80);
      const picked = await session.cdp.evaluate<string[]>(
        `[...document.querySelectorAll('.build-overview-row.selected')].map((row) => row.dataset.entryId)`);
      if (picked.length !== 2 || !added.every((id) => picked.includes(id))) {
        flag('routing', `picking two builds picked [${picked.join(', ')}], not [${added.join(', ')}]`);
      }
      if (next() < 0.5) await session.key('Backspace', 8);
      else await session.key('Delete', 46);
      await wait(150);
      const left = await timeline();
      if (added.some((id) => left.includes(id))) flag('census', `a deletion key left picked builds: [${left.join(', ')}]`);
      const ids = (await session.state()).elements;
      for (const id of pre.elements) {
        if (!ids.includes(id)) flag('census', `deleting picked builds deleted the object ${id}`);
      }
      await session.cdp.click('#side-tabs button[data-panel="inspector"]', 'Props tab');
      await session.clickEmpty();
      await session.chord('z', 'KeyZ', 90, MOD);
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      const after = await session.deckSnapshot();
      if (after !== before) {
        flag('undoRoundTrip', `two undos did not restore the objects; diff: ${firstDiff(before, after)}`);
      }
      const restored = await timeline();
      if (restored.join('|') !== builds.join('|')) {
        flag('undoRoundTrip', `two undos left the builds [${restored.join(', ')}], not [${builds.join(', ')}]`);
      }
      return 'resync';
    }
    case 'sound shown as icon and undone': {
      // A sound file pasted onto the slide lands as a waveform with a click
      // build that plays it; Props → Audio → Show → Icon (a real click)
      // reshapes it; two undos take back the look and then the paste.
      const before = await session.deckSnapshot();
      // The sound this paste adds, not one an earlier redo brought back.
      const audioBefore = JSON.stringify(await session.cdp.evaluate<string[]>(
        `window.store.slide.elements.filter((e) => e.type === 'audio').map((e) => e.id)`));
      await session.clickEmpty();
      await session.cdp.evaluate(`(() => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(TONE_BASE64)}), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], 'tone.mp3', { type: 'audio/mpeg' }));
        document.body.focus();
        window.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
      })()`);
      const soundOf = () => session.cdp.evaluate<{ id: string; display: string; w: number; build: boolean } | null>(`(() => {
        const slide = window.store.slide;
        const el = slide.elements.find((e) => e.type === 'audio' && !e.src.startsWith('pending:')
          && !${audioBefore}.includes(e.id));
        return el ? {
          id: el.id, display: el.display, w: el.w,
          build: slide.timeline.some((t) => t.action.target === el.id && t.action.type === 'play' && t.trigger.on === 'click'),
        } : null;
      })()`);
      let sound = await soundOf();
      for (let tries = 0; !sound && tries < 50; tries++) {
        await wait(100);
        sound = await soundOf();
      }
      if (!sound) {
        flag('census', 'pasting a sound file put no sound on the slide');
        return 'resync';
      }
      // Pasted here and undone below: a later redo may bring it back, which is
      // not undo materialising something new (as for the pen's lines).
      producedIds.add(`${(await session.state()).slideIndex}:${sound.id}`);
      if (!sound.build) flag('census', 'a pasted sound came without the click build that plays it');
      const selected = (await session.state()).selection;
      if (selected.join('|') !== sound.id) flag('routing', `a pasted sound left the selection [${selected.join(', ')}]`);
      await session.cdp.click('#side-tabs button[data-panel="inspector"]', 'Props tab');
      // The paste finishes in steps (the file lands, then the sound is
      // measured), each one redrawing Props. A click whose press and release
      // straddle a redraw is lost, so wait for the deck to go quiet first.
      await session.cdp.evaluate(`new Promise((resolve) => {
        let last = window.store.get().deck;
        let quiet = 0;
        const started = Date.now();
        const tick = () => {
          const now = window.store.get().deck;
          quiet = now === last ? quiet + 1 : 0;
          last = now;
          if (quiet >= 4 || Date.now() - started > 3000) resolve(true);
          else setTimeout(tick, 75);
        };
        tick();
      })`);
      await session.cdp.click('.audio-display-options .segment-button[data-value="icon"]', 'Show: Icon');
      await wait(150);
      const icon = await soundOf();
      if (icon?.display !== 'icon' || icon.w !== 120) {
        flag('census', `Show → Icon left the sound ${JSON.stringify(icon)}`);
      }
      await session.clickEmpty();
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(150);
      if ((await soundOf())?.display !== 'waveform') flag('undoRoundTrip', 'one undo did not bring the waveform back');
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(250);
      const after = await session.deckSnapshot();
      if (after !== before) flag('undoRoundTrip', `two undos did not take back the pasted sound; diff: ${firstDiff(before, after)}`);
      return 'resync';
    }
    case 'pdf page picked, changed and undone': {
      // A three-page PDF dropped on the slide opens the page picker; page 2
      // is picked with real clicks. Props → PDF → "Change page…" opens it
      // again on page 2: Escape (a real key) cancels and changes nothing, and
      // a second visit picks page 3. Undo takes back the page change and then
      // the drop. While a picker is open, no key may reach the editor.
      const before = await session.deckSnapshot();
      // The PDF this drop adds, not one an earlier redo brought back.
      const imagesBefore = JSON.stringify(await session.cdp.evaluate<string[]>(
        `window.store.slide.elements.filter((e) => e.type === 'image').map((e) => e.id)`));
      await session.clickEmpty();
      await session.cdp.evaluate(`(() => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(PAGES_BASE64)}), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], 'pages.pdf', { type: 'application/pdf' }));
        const host = document.getElementById('canvas');
        const box = host.querySelector('.slide').getBoundingClientRect();
        host.dispatchEvent(new DragEvent('drop', {
          bubbles: true, cancelable: true, dataTransfer: transfer,
          clientX: Math.round(box.left + box.width * 0.3), clientY: Math.round(box.top + box.height * 0.6),
        }));
      })()`);
      const pickerOpen = async (): Promise<string | null> => {
        for (let tries = 0; tries < 50; tries++) {
          const selected = await session.cdp.evaluate<string | null>(
            `document.querySelector('.pdf-page-picker .pdf-page-tile.selected')?.dataset.page ?? null`);
          if (selected) return selected;
          await wait(100);
        }
        return null;
      };
      const pick = async (page: number): Promise<void> => {
        await session.cdp.click(`.pdf-page-picker .pdf-page-tile[data-page="${page}"]`, `page ${page}`);
        await session.cdp.click('.pdf-page-picker .workflow-actions button.primary', 'Place/Show page');
      };
      if (await pickerOpen() !== '1') {
        flag('census', 'dropping a three-page PDF opened no page picker on page 1');
        return 'resync';
      }
      await pick(2);
      const pdfOf = () => session.cdp.evaluate<{ id: string; page: number; pending: boolean } | null>(`(() => {
        const el = window.store.slide.elements.find((e) => e.type === 'image' && !${imagesBefore}.includes(e.id));
        return el ? { id: el.id, page: el.pdfPage ?? 1, pending: el.src.startsWith('pending:') } : null;
      })()`);
      let pdf = await pdfOf();
      for (let tries = 0; (!pdf || pdf.pending) && tries < 100; tries++) {
        await wait(100);
        pdf = await pdfOf();
      }
      if (!pdf || pdf.pending) {
        flag('census', `the dropped PDF never landed: ${JSON.stringify(pdf)}`);
        return 'resync';
      }
      // Dropped here and undone below: a later redo may bring it back.
      producedIds.add(`${(await session.state()).slideIndex}:${pdf.id}`);
      if (pdf.page !== 2) flag('census', `picking page 2 placed page ${pdf.page}`);
      const selected = (await session.state()).selection;
      if (selected.join('|') !== pdf.id) flag('routing', `a dropped PDF left the selection [${selected.join(', ')}]`);

      await session.cdp.click('#side-tabs button[data-panel="inspector"]', 'Props tab');
      const change = '.pdf-page-options .panel-action';
      await session.cdp.click(change, 'Change page…');
      if (await pickerOpen() !== '2') flag('census', '"Change page…" did not open the picker on the current page');
      const deckWhileOpen = await session.deckSnapshot();
      await session.key('Escape', 27);
      await wait(100);
      if (await session.cdp.evaluate<boolean>(`Boolean(document.querySelector('.pdf-page-picker'))`)) {
        flag('routing', 'Escape did not close the page picker');
      }
      if (await session.deckSnapshot() !== deckWhileOpen) flag('census', 'cancelling the page picker changed the deck');
      await session.cdp.click(change, 'Change page…');
      if (await pickerOpen() === null) {
        flag('census', '"Change page…" did not open the picker a second time');
        return 'resync';
      }
      await pick(3);
      await wait(150);
      if ((await pdfOf())?.page !== 3) flag('census', `"Change page…" to page 3 left page ${(await pdfOf())?.page}`);

      await session.clickEmpty();
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(150);
      if ((await pdfOf())?.page !== 2) flag('undoRoundTrip', 'one undo did not bring page 2 back');
      // The drop is the placeholder and then the uploaded file: undo until
      // the slide is as it was, within a bound.
      let after = await session.deckSnapshot();
      for (let undos = 0; after !== before && undos < 3; undos++) {
        await session.chord('z', 'KeyZ', 90, MOD);
        await wait(250);
        after = await session.deckSnapshot();
      }
      if (after !== before) flag('undoRoundTrip', `undo did not take back the dropped PDF; diff: ${firstDiff(before, after)}`);
      return 'resync';
    }
    case 'rail multi-delete': {
      // Select both slides in the rail with real clicks, then a deletion key.
      // More than one slide must never go without a confirmation: Escape
      // keeps everything (and gives the rail its focus back); Return deletes,
      // and one undo restores exactly what was there.
      const snapshot = () => session.cdp.evaluate<string>(
        `JSON.stringify(window.store.get().deck.slides.map((slide) => [slide.id, slide.elements.map((el) => el.id)]))`);
      const dialogOpen = () => session.cdp.evaluate<boolean>(
        `Boolean(document.querySelector('.workflow-dialog[role="alertdialog"]'))`);
      if (await slideCount() < 2) return 'same';
      await session.clickRail(pre.slideIndex);
      await session.cdp.clickModified(`.rail-item[data-index="${pre.slideIndex === 0 ? 1 : 0}"]`,
        SHIFT, 'shift-click the other rail slide');
      await wait(120);
      const before = await snapshot();
      const selected = await session.cdp.evaluate<number>('window.store.get().slideSelection.size');
      if (selected < 2) {
        flag('routing', `shift-clicking the other rail slide selected ${selected} slide(s)`);
        return 'same';
      }
      if (next() < 0.5) await session.key('Backspace', 8);
      else await session.key('Delete', 46);
      await wait(150);
      if (await snapshot() !== before) {
        flag('census', 'a deletion key on a multi-slide rail selection deleted without asking');
        return 'resync';
      }
      if (!await dialogOpen()) {
        flag('census', 'a deletion key on a multi-slide rail selection asked nothing');
        return 'same';
      }
      if (next() < 0.7) {
        await session.key('Escape', 27);
        await wait(120);
        if (await dialogOpen()) flag('routing', 'Escape left the slide-delete confirmation open');
        if (!await session.cdp.evaluate<boolean>(
          `document.getElementById('rail')?.contains(document.activeElement) === true`)) {
          flag('routing', 'cancelling the slide-delete confirmation did not return focus to the rail');
        }
        if (await snapshot() !== before) flag('census', 'cancelling the confirmation still deleted slides');
        return 'same';
      }
      await session.key('Enter', 13);
      await wait(250);
      const slides = await session.cdp.evaluate<number>('window.store.get().deck.slides.length');
      if (slides !== 1) flag('census', `confirming deletion of the whole deck left ${slides} slides, not one blank slide`);
      for (const id of await session.allElementIds()) producedIds.add(id);
      await session.chord('z', 'KeyZ', 90, MOD);
      await wait(300);
      if (await snapshot() !== before) {
        flag('undoRoundTrip', `undo after the confirmed slide deletion did not restore the deck: ${await snapshot()}`);
      }
      return 'same';
    }
    case 'spelling fix': {
      // Type a misspelling, wait for Harper's mark, and take the first
      // suggestion from the right-click menu: a programmatic edit inside the
      // live session that must land in the box being edited, as its own step.
      // Prefix with a real word so Harper never shadows the Spelling lint with a
      // sentence-initial Capitalization lint when the caret is at offset 0.
      await session.type(' hello wrold ');
      let point: { x: number; y: number } | null = null;
      const deadline = Date.now() + 20_000;
      while (!point && Date.now() < deadline) {
        point = await session.cdp.evaluate<{ x: number; y: number } | null>(`(() => {
          const h = CSS.highlights.get('deckwerk-spelling');
          const r = h && [...h].find((range) => range.toString() === 'wrold');
          if (!r) return null;
          const box = r.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        })()`);
        if (!point) await wait(100);
      }
      if (!point) {
        flag('routing', 'typed "wrold" while editing but Harper never marked it');
        return 'same';
      }
      await session.cdp.rightClickAt(point.x, point.y);
      await session.cdp.clickByText('#ctx-menu button', 'world');
      await wait(120);
      const texts = await session.allTexts();
      if (pre.editing && !texts[pre.editing]?.includes('world')) {
        flag('routing', `the spelling fix did not land in ${pre.editing}: "${texts[pre.editing]}"`);
      }
      return 'same';
    }
  }
}

/**
 * Oracle 2: the typed marker must land in exactly the element the UI showed
 * as editing when the keystrokes were sent, and nowhere else.
 */
async function checkRouting(
  pre: CrossState,
  nonce: string,
  flag: (oracle: 'routing', detail: string) => void,
): Promise<void> {
  const texts = await session.allTexts();
  const landed = Object.entries(texts)
    .filter(([, text]) => text.includes(nonce))
    .map(([id]) => id);
  const editing = pre.editing;
  if (editing === null) return;
  if (!landed.includes(editing)) {
    flag('routing', `typed "${nonce}" while the UI showed editing ${editing}, `
      + `but it landed in [${landed.join(', ') || 'nowhere'}]`);
  }
  const strays = landed.filter((id) => id !== editing);
  if (strays.length > 0) {
    flag('routing', `typed "${nonce}" into ${editing} but it also appears in `
      + `[${strays.join(', ')}]`);
  }
}

/**
 * Pan or zoom the view the way a plain mouse and the keyboard do it — a
 * Ctrl/Cmd wheel notch, Shift and the wheel, a middle-button drag, Space and
 * a drag, Ctrl/Cmd + or - — over a random object or the empty slide, mid-edit
 * or not. None of it is an edit: every object stays where it was, and the
 * selection, the text edit and the slide are as they were. Nor may the page
 * itself zoom. Ctrl/Cmd+0 then fits the view again, so later ops aim at an
 * unpanned slide.
 */
async function viewportGesture(
  next: () => number,
  pre: CrossState,
  flag: (oracle: 'routing' | 'census', detail: string) => void,
): Promise<void> {
  const { cdp } = session;
  const snapshot = () => cdp.evaluate<string>(`(() => {
    const state = window.store.get();
    return JSON.stringify({
      geometry: state.deck.slides.map((slide) => slide.elements.map((element) =>
        [element.id, element.x, element.y, element.w, element.h, element.rot])),
      slide: state.slideIndex,
      selection: [...state.selection].sort(),
      editing: window.canvas.editingElementId(),
    });
  })()`);
  const before = await snapshot();
  const ratio = await cdp.evaluate<number>('window.devicePixelRatio');
  const targets = targetsOn(pre);
  const aim = targets.length > 0 && next() < 0.7
    ? await session.boxOf(elementSelector(pick(next, targets)))
    : await session.boxOf('.slide-layer');
  const x = aim.left + aim.width * (0.2 + 0.6 * next());
  const y = aim.top + aim.height * (0.2 + 0.6 * next());
  const mouse = (type: string, at: { x: number; y: number }, button: string, buttons: number) =>
    cdp.call('Input.dispatchMouseEvent', {
      type, x: at.x, y: at.y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  const drag = async (button: 'left' | 'middle', buttons: number) => {
    const dx = (next() - 0.5) * 300;
    const dy = (next() - 0.5) * 200;
    await mouse('mouseMoved', { x, y }, 'none', 0);
    await mouse('mousePressed', { x, y }, button, buttons);
    for (let i = 1; i <= 4; i++) {
      await mouse('mouseMoved', { x: x + (dx * i) / 4, y: y + (dy * i) / 4 }, button, buttons);
      await wait(16);
    }
    await mouse('mouseReleased', { x: x + dx, y: y + dy }, button, 0);
  };
  // Space pans only from the canvas or from nothing in particular; with the
  // rail or a field focused, it is theirs, and a Space drag would be a plain
  // drag. Mid-edit, Space is a typed space.
  const spaceIsFree = pre.editing === null && await cdp.evaluate<boolean>(`(() => {
    const focus = document.activeElement;
    return !focus || focus === document.body || Boolean(focus.closest('#canvas'));
  })()`);
  const gestures = ['notch', 'shift wheel', 'middle drag', 'zoom keys', ...(spaceIsFree ? ['space drag'] : [])];
  const gesture = pick(next, gestures);
  switch (gesture) {
    case 'notch':
      await cdp.call('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x, y, deltaX: 0, deltaY: next() < 0.5 ? -120 : 100, modifiers: MOD,
      });
      break;
    case 'shift wheel':
      await cdp.call('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x, y, deltaX: 0, deltaY: (next() - 0.5) * 240, modifiers: SHIFT,
      });
      break;
    case 'middle drag':
      await drag('middle', 4);
      break;
    case 'zoom keys':
      if (next() < 0.5) await session.chord('=', 'Equal', 187, MOD);
      else await session.chord('-', 'Minus', 189, MOD);
      break;
    case 'space drag': {
      const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
      await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...space });
      await cdp.call('Input.dispatchKeyEvent', { type: 'char', text: ' ', unmodifiedText: ' ', ...space });
      await drag('left', 1);
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
      break;
    }
  }
  // Every gesture also flips the rulers from the zoom pill, mid-edit or
  // not: that moves the slide over by their width, so the steps after it aim
  // at a slide placed somewhere else. It draws nothing from the walk's
  // random stream, so each seed keeps the path it had before the rulers.
  const rulersShown = () => cdp.evaluate<boolean>(
    `!document.querySelector('#canvas .canvas-ruler-top').hasAttribute('hidden')`);
  const rulersWere = await rulersShown();
  await cdp.click('#canvas .zoom-controls .rulers-toggle', 'the rulers toggle');
  if (await rulersShown() === rulersWere) flag('routing', 'the rulers toggle did not show or hide the rulers');
  await wait(120);
  const after = await snapshot();
  if (after !== before) {
    flag('census', `${gesture} and the rulers toggle changed the deck or the editing state; diff: ${firstDiff(before, after)}`);
  }
  await session.chord('0', 'Digit0', 48, MOD);
  const view = await cdp.evaluate<{ zoom: string; ratio: number }>(`({
    zoom: document.querySelector('#canvas .zoom-value').value,
    ratio: window.devicePixelRatio,
  })`);
  if (view.ratio !== ratio) flag('routing', `${gesture} zoomed the page itself: ${ratio} -> ${view.ratio}`);
  if (view.zoom !== '100%') flag('routing', `Ctrl/Cmd+0 after ${gesture} left the canvas at ${view.zoom}`);
}

function firstDiff(a: string, b: string): string {
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index++;
  const from = Math.max(0, index - 60);
  return `…${a.slice(from, index + 120)}… vs …${b.slice(from, index + 120)}…`;
}
