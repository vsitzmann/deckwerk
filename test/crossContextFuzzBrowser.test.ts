import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { electronBinary, eventually, wait } from './support/browserSession.js';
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
 * tab, picked together with Shift or Cmd/Ctrl and deleted with a key.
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
  | 'rail hop' | 'undo' | 'redo' | 'undo round-trip' | 'delete selection'
  | 'cmd+a' | 'click with stray hover' | 'rail multi-delete' | 'stack key' | 'spelling fix'
  | 'size from sidebar' | 'flip from sidebar' | 'viewport gesture' | 'pen abandoned' | 'pen line undone'
  | 'pencil stroke undone' | 'line bent and undone' | 'build multi-delete' | 'cancel citation';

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

describe.skipIf(!electronBinary)('citation editing', () => {
  it('stores imported BibTeX, edits sources and citations, and generates a reference slide', async () => {
    await session.reset();
    const dir = await mkdtemp(join(tmpdir(), 'deckwerk-citations-'));
    try {
      const bibliography = join(dir, 'references.bib');
      await writeFile(bibliography, '@book{birds, title={City Archive Interview}, author={Meier, Eva}, year={2024},'
        + ' url={https://example.org/interview}}');
      await openCitation();
      const { root } = await session.cdp.call('DOM.getDocument');
      const { nodeId } = await session.cdp.call('DOM.querySelector', {
        nodeId: root.nodeId, selector: '.citation-dialog input[type=file]',
      });
      await session.cdp.call('DOM.setFileInputFiles', { nodeId, files: [bibliography] });
      await eventually(() => session.cdp.evaluate<boolean>(
        'Boolean(document.querySelector(".citation-dialog option[value=birds]"))'), 'BibTeX source becomes available');

      await session.cdp.click('.citation-dialog select');
      await session.key('ArrowDown', 40);
      await session.key('Enter', 13);
      await session.cdp.click('.citation-dialog input[type=text]');
      await session.cdp.call('Input.insertText', { text: 'p. 2' });
      await session.cdp.click('.citation-dialog button[type=submit]');
      const mark = '.slide-layer [data-citation-key=birds]';
      const rendered = () => session.cdp.evaluate<string | null>(
        `document.querySelector(${JSON.stringify(mark)})?.textContent ?? null`);
      await eventually(async () => await rendered() === '(Meier, 2024, p. 2)', 'citation appears on canvas');
      expect(await session.cdp.evaluate(`(() => {
        const box = window.store.slide.elements.find(item => item.class.includes('citation-box'));
        const { w, h } = window.store.get().deck.canvas;
        return box.x > 0 && box.x + box.w <= w && box.y > h * 0.8 && box.y + box.h < h;
      })()`)).toBe(true);
      expect(await session.cdp.evaluate(`document.querySelector('${mark} a')?.href`))
        .toBe('https://example.org/interview');
      expect(await session.cdp.evaluate(`(() => {
        const link = document.querySelector('${mark} a');
        return getComputedStyle(link).color === getComputedStyle(link.parentElement).color;
      })()`)).toBe(true);
      expect(await session.cdp.evaluate('window.api.loadBibliography()')).toContain('@book{birds');

      await openCitation();
      expect(await session.cdp.evaluate('document.querySelector(".citation-dialog h2")?.textContent')).toBe('Edit citation');
      expect(await session.cdp.evaluate('document.querySelector(".citation-dialog input[type=text]")?.value')).toBe('p. 2');
      await session.cdp.click('.citation-dialog input[type=text]');
      await session.chord('a', 'KeyA', 65, MOD);
      await session.cdp.call('Input.insertText', { text: '1:23–1:56' });
      await session.cdp.click('.citation-dialog button[type=submit]');
      await eventually(async () => await rendered() === '(Meier, 2024, 1:23–1:56)', 'citation locator updates');
      expect(await session.cdp.evaluate(`document.querySelectorAll('${mark}').length`)).toBe(1);
      await session.chord('z', 'KeyZ', 90, MOD);
      await eventually(async () => await rendered() === '(Meier, 2024, p. 2)', 'undo restores the original locator');

      await openCitation();
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-dialog button")].some(b => b.textContent === "Place on slide…" && !b.disabled)'),
      'the existing citation can be repositioned');
      await session.cdp.clickByText('.citation-dialog button', 'Place on slide…');
      await eventually(() => session.cdp.evaluate<boolean>(
        'Boolean(document.querySelector(".citation-position-picker"))'), 'the canvas is ready for placement');
      await session.cdp.click('.citation-position-picker');
      await eventually(() => session.cdp.evaluate<boolean>(`(() => {
        const box = window.store.slide.elements.find(item => item.class.includes('citation-box'));
        const { w, h } = window.store.get().deck.canvas;
        return box.x > w * 0.4 && Math.abs(box.y - h / 2) < 3;
      })()`), 'clicking the slide repositions the same citation');
      await session.clickEmpty();
      await session.cdp.click(`${mark} a`);
      await eventually(() => session.cdp.evaluate<boolean>(`window.store.slide.elements.some(item =>
        item.class.includes('citation-box') && window.store.get().selection.has(item.id))`),
      'the citation link itself is a direct selection target');

      await openCitation();
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-tabs button")].some(b => b.textContent === "Sources" && !b.disabled)'),
      'source form can be opened after loading');
      await session.cdp.clickByText('.citation-tabs button', 'Sources');
      const sourceTitle = '.bibliography-form textarea[aria-label="title"]';
      await eventually(() => session.cdp.evaluate<boolean>(
        `document.querySelector(${JSON.stringify(sourceTitle)})?.value === 'City Archive Interview'`),
      'source form has the selected record');
      await session.cdp.click(sourceTitle);
      await session.chord('a', 'KeyA', 65, MOD);
      await session.cdp.call('Input.insertText', { text: 'The City Archive' });
      await session.cdp.clickByText('.bibliography-form button', 'Add field');
      await session.cdp.click('.bibliography-field-row:last-child input');
      await session.cdp.call('Input.insertText', { text: 'note' });
      await session.cdp.click('.bibliography-field-row:last-child textarea');
      await session.cdp.call('Input.insertText', { text: 'Digitised in 2025' });
      await session.cdp.clickByText('.bibliography-form button', 'Save source');
      await eventually(async () => String(await session.cdp.evaluate('window.api.loadBibliography()'))
        .includes('note = {Digitised in 2025}'), 'source fields are saved to the deck');
      expect(await session.cdp.evaluate('window.api.loadBibliography()')).toContain('title = {The City Archive}');
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-tabs button")].some(b => b.textContent === "Cite" && !b.disabled)'),
      'citation tab can reopen after saving');
      await session.cdp.clickByText('.citation-tabs button', 'Cite');
      await session.cdp.click('.citation-fields label:nth-child(3) select');
      await session.key('End', 35);
      await session.key('ArrowUp', 38);
      await session.key('Enter', 13);
      await session.cdp.click('.citation-dialog button[type=submit]');
      await eventually(async () => await rendered() === '[1, p. 2]', 'numbered footnote appears');

      await openCitation();
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-dialog button")].some(b => b.textContent === "Insert references" && !b.disabled)'),
      'references can be generated after opening the bibliography');
      await session.cdp.click('.citation-fields > .field-check input');
      await session.cdp.clickByText('.citation-dialog .workflow-actions button', 'Insert references');
      const entry = '.slide-layer [data-bibliography-key=birds]';
      await eventually(() => session.cdp.evaluate<boolean>(
        `document.querySelector('${entry}')?.textContent.includes('The City Archive') ?? false`),
      'generated references include the edited title');
      expect(await session.cdp.evaluate(`document.querySelector('${entry}')?.textContent.startsWith('[1]')`)).toBe(true);
      expect(await session.cdp.evaluate(`document.querySelector('${entry}')?.textContent`)).toContain('Slide 1');
      await openCitation();
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-dialog button")].some(b => b.textContent === "Update references" && !b.disabled)'),
      'reference slide can be updated');
      expect(await session.cdp.evaluate('document.querySelector(".citation-fields > .field-check input")?.checked')).toBe(true);
      await session.cdp.clickByText('.citation-dialog .workflow-actions button', 'Update references');
      expect(await session.cdp.evaluate(
        'window.store.get().deck.slides.filter(slide => slide.name === "References").length')).toBe(1);

      // Keep browser tests independent of the public metadata services.
      await session.cdp.evaluate(`window.lookupRequests = 0; window.api.lookupBibliography = async (id) => {
        window.lookupRequests++;
        return { type: 'article', label: 'paper2025', properties: {
          title: 'A paper from DOI', author: 'Meier, Eva', year: '2025', doi: id,
        } };
      }`);
      await openCitation();
      await openCitationSources();
      await session.cdp.click('.bibliography-lookup input');
      await session.cdp.call('Input.insertText', { text: '10.1234/paper' });
      await session.cdp.clickByText('.bibliography-lookup button', 'Look up');
      await eventually(() => session.cdp.evaluate<boolean>(
        `document.querySelector(${JSON.stringify(sourceTitle)})?.value === 'A paper from DOI'`),
      'lookup fills editable source fields');
      expect(await session.cdp.evaluate('window.api.loadBibliography()')).not.toContain('paper2025');
      await session.cdp.clickByText('.bibliography-form button', 'Save source');
      await eventually(async () => String(await session.cdp.evaluate('window.api.loadBibliography()'))
        .includes('doi = {10.1234/paper}'), 'reviewed DOI metadata can be saved');
      await eventually(() => session.cdp.evaluate<boolean>(
        'document.querySelector(".bibliography-form select")?.value === "paper2025"'),
      'the saved entry becomes the active source');
      await session.cdp.click('.bibliography-form select');
      await session.key('Home', 36);
      await session.key('Enter', 13);
      await session.cdp.clickByText('.bibliography-lookup button', 'Look up');
      await eventually(() => session.cdp.evaluate<boolean>(
        'document.querySelector(".citation-dialog > .citation-library-status")?.textContent.includes("already in your bibliography") ?? false'),
      'lookup finds the existing source directly in the deck');
      expect(await session.cdp.evaluate('window.lookupRequests')).toBe(1);
      await session.cdp.clickByText('.citation-dialog button', 'Check bibliography');
      await eventually(() => session.cdp.evaluate<boolean>(
        'document.querySelector(".confirm-dialog")?.textContent.includes("journaltitle") ?? false'),
      'optional sanity check explains the missing journal field');
      await session.cdp.clickByText('.confirm-dialog button', 'Done');

      await session.cdp.clickByText('.citation-tabs button', 'Cite');
      await session.cdp.click('.citation-fields label:nth-child(3) select');
      await session.key('End', 35);
      await session.key('Enter', 13);
      await session.cdp.click('.citation-custom-style input[type=text]');
      await session.chord('a', 'KeyA', 65, MOD);
      await session.cdp.call('Input.insertText', { text: '[{number}] {title}[[ · {locator}]]' });
      await session.cdp.click('.citation-custom-style input[type=checkbox]');
      await session.cdp.clickByText('.citation-dialog button', 'Apply style to deck');
      await eventually(() => session.cdp.evaluate<boolean>(`window.store.get().deck.slides.some(
        slide => slide.elements.some(element => element.html?.includes('[1] The City Archive · p. 2')
          && element.html.includes('data-citation-superscript="true"')))`),
      'custom deck-wide style keeps the cited title, number, locator and superscript');

      expect(await session.cdp.evaluate<boolean>(`window.api.loadBibliography().then(
        text => window.api.saveBibliography(text, text.replace('The City Archive', 'Updated Archive')))`)).toBe(true);
      const exportMenu = await session.cdp.evaluate<string>(`[...document.querySelectorAll('#toolbar .shape-menu-trigger')]
        .find(button => button.getBoundingClientRect().width && ['Save As…', 'File'].includes(button.textContent?.trim() ?? ''))
        ?.textContent.trim() ?? ''`);
      await session.cdp.clickByText('#toolbar .shape-menu-trigger', exportMenu);
      await session.cdp.clickByText('#toolbar .shape-menu-item', exportMenu === 'File' ? 'Export PDF…' : 'PDF…');
      await eventually(() => session.cdp.evaluate<boolean>(
        'document.querySelector(".confirm-dialog")?.textContent.includes("reference slides are out of date") ?? false'),
      'PDF export offers a local warning before the actual export dialog');
      await session.cdp.clickByText('.confirm-dialog button', 'Back to deck');

      await session.clickRail(0);
      await session.doubleClick(PARA);
      const textContent = `${elementSelector(PARA)} .text-content`;
      await session.cdp.clickTextAtOffset(textContent, 6);
      await openCitation();
      expect(await session.cdp.evaluate('document.querySelector(".citation-dialog h2")?.textContent'))
        .toBe('Insert inline citation');
      await eventually(() => session.cdp.evaluate<boolean>(
        'Boolean(document.querySelector(".citation-fields > label:first-child option[value=birds]"))'),
      'the inline dialog has loaded its sources');
      await session.cdp.chooseByKeys('.citation-fields > label:first-child select', 'birds');
      await session.cdp.clickByText('.citation-fields > button', 'Add another source');
      await session.cdp.chooseByKeys('.citation-group-row select', 'paper2025');
      await session.cdp.click('.citation-group-row input');
      await session.cdp.call('Input.insertText', { text: 'fig. 4' });
      await session.cdp.click('.citation-dialog button[type=submit]');
      await eventually(() => session.cdp.evaluate<boolean>(`(() => {
        const box = document.querySelector(${JSON.stringify(textContent)});
        const group = box?.querySelector('[data-citation-group]');
        return !!group && group.parentElement.tagName === 'P'
          && group.parentElement.textContent.startsWith('plain ')
          && group.parentElement.textContent.endsWith('one')
          && group.querySelectorAll('[data-citation-key]').length === 2
          && group.querySelector('[data-citation-key=paper2025]')?.dataset.citationLocator === 'fig. 4';
      })()`), 'the group is inserted between the words at the caret');

      await session.click(IMAGE);
      await openCitation();
      expect(await session.cdp.evaluate('document.querySelector(".citation-dialog h2")?.textContent'))
        .toBe('Add source caption');
      await eventually(() => session.cdp.evaluate<boolean>(
        'Boolean(document.querySelector(".citation-fields > label:first-child option[value=paper2025]"))'),
      'the caption dialog has loaded its sources');
      await session.cdp.chooseByKeys('.citation-fields > label:first-child select', 'paper2025');
      await session.cdp.clickByText('.citation-dialog button', 'Save source caption');
      await eventually(() => session.cdp.evaluate<boolean>(`Boolean(document.querySelector(
        ${JSON.stringify(elementSelector(IMAGE) + ' > .citation-caption a')})
      ) && window.store.slide.elements.some(e => e.id === ${JSON.stringify(IMAGE)} && e.citationCaption?.includes('paper2025'))`),
      'the source line is part of the image object');
      const captionSelector = elementSelector(IMAGE) + ' > .citation-caption';
      const captionSide = (above: boolean) => session.cdp.evaluate<boolean>(`(() => {
        const caption = document.querySelector(${JSON.stringify(captionSelector)});
        const object = caption?.parentElement?.getBoundingClientRect();
        const line = caption?.getBoundingClientRect();
        return !!line && !!object && ${above ? 'line.bottom < object.top' : 'line.top > object.bottom'};
      })()`);
      expect(await captionSide(false)).toBe(true);
      await session.click(IMAGE);
      await openCitation();
      await session.cdp.chooseByKeys('.citation-fields select:has(option[value=above])', 'above');
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-dialog button")].some(b => b.textContent === "Save source caption" && !b.disabled)'),
      'the existing caption can be updated');
      await session.cdp.clickByText('.citation-dialog button', 'Save source caption');
      await eventually(() => captionSide(true), 'the caption moves above its image');

      await session.clickEmpty();
      await openCitation();
      await eventually(() => session.cdp.evaluate<boolean>(
        '[...document.querySelectorAll(".citation-dialog button")].some(b => b.textContent === "Update references" && !b.disabled)'),
      'the reference list can be reformatted');
      await session.cdp.clickByText('.citation-reference-options summary', 'Reference list format');
      await session.cdp.chooseByKeys('.citation-reference-options select', 'alphabetical');
      await session.cdp.click('.citation-reference-options input');
      await session.cdp.call('Input.insertText', { text: '{number}. {title}' });
      await session.cdp.clickByText('.citation-dialog button', 'Update references');
      await eventually(() => session.cdp.evaluate<boolean>(`document.querySelector(
        '.slide-layer [data-bibliography-list] p'
      )?.textContent.startsWith('2. A paper from DOI') ?? false`), 'alphabetical custom references retain citation numbers');
      await session.cdp.click('.slide-layer [data-bibliography-list] a[aria-label="Slide 1"]');
      await eventually(async () => (await session.state()).slideIndex === 0, 'a reference link switches the editor slide');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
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

async function openCitation(): Promise<void> {
  await session.cdp.click('.text-insert-trigger');
  await session.cdp.clickByText('.shape-menu-item', 'Citation…', 'Text → Citation');
}

async function openCitationSources(): Promise<void> {
  await eventually(() => session.cdp.evaluate<boolean>(
    '[...document.querySelectorAll(".citation-tabs button")].some(b => b.textContent === "Sources" && !b.disabled)'),
  'source form can be opened after loading');
  await session.cdp.clickByText('.citation-tabs button', 'Sources');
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
  add('undo', 2);
  add('redo', 1);
  add('undo round-trip', 1);
  if (pre.editing === null && pre.selection.length > 0) add('delete selection', 2);
  if (pre.editing === null && pre.selection.length > 0) add('flip from sidebar', 1);
  add('cmd+a', 1);
  add('rail multi-delete', 1);
  add('stack key', 1);
  add('viewport gesture', 2);
  add('cancel citation', 1);
  if (pre.editing === null) {
    add('pen abandoned', 1);
    add('pen line undone', 1);
    add('pencil stroke undone', 1);
    add('line bent and undone', 1);
    if (targets.length >= 2) add('build multi-delete', 1);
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
    case 'cancel citation': {
      await openCitation();
      const interaction = next();
      if (interaction < 0.33) {
        await openCitationSources();
        await eventually(() => session.cdp.evaluate<boolean>(
          'Boolean(document.querySelector(".bibliography-lookup input")?.getBoundingClientRect().width)'),
        'lookup field is visible');
        await session.cdp.click('.bibliography-lookup input');
        await session.cdp.call('Input.insertText', { text: '2303.08774' });
      } else if (interaction < 0.67) {
        await session.cdp.click('.citation-fields label:nth-child(3) select');
        await session.key('End', 35);
        await session.key('Enter', 13);
        await session.cdp.click('.citation-custom-style input[type=text]');
        await session.cdp.call('Input.insertText', { text: '[[, {locator}]]' });
      } else {
        await session.cdp.click('.citation-dialog input[type=text]');
        await session.cdp.call('Input.insertText', { text: 'frame 156' });
      }
      await session.key('Escape', 27);
      if (await session.cdp.evaluate('Boolean(document.querySelector(".citation-dialog"))')) {
        flag('routing', 'Escape left the citation dialog open');
      }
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
      await session.type(' wrold ');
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
