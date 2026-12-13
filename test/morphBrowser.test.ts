import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveDeck } from '../src/main/deckStore.js';
import { startCollabServer, type RunningCollabServer } from '../src/server/collabServer.js';
import { emptyDeck, type Deck, type Slide, type SlideElement } from '../src/shared/deck.js';
import {
  Cdp,
  electronBinary,
  eventually,
  findTarget,
  launchBrowser,
  stopBrowser,
  type RunningBrowser,
} from './support/browserSession.js';
import { collabClientDir } from './support/collabClient.js';

/**
 * Morph, measured on real slides in a real browser.
 *
 * `test/morphTransform.test.ts` proves the arithmetic against described
 * layouts. This proves the layouts: the deck below is a spread of the things
 * that actually break a transition — an alignment change, boxes that resize
 * without their text moving, auto-fit and condensed no-wrap lines, rotated
 * type, KaTeX, hairline rules, flipped shapes, images — paired through Morph
 * and played by the production Player in the production Present view.
 *
 * The assertion is the one that matters: freeze every transition at offset 0
 * and each paired object must be sitting exactly where its source object was
 * sitting on the slide before. Anything else is a fly-in.
 */

const DECK_ID = 'morph-geometry';
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** Every paired object's rendered geometry, keyed by element id. */
interface Box { left: number; top: number; right: number; bottom: number }

interface VisibleSample {
  box: Box;
  ink: Box | null;
  opacity: number;
  kind: 'target' | 'ghost';
}

interface Frame {
  slideId: string;
  boxes: Record<string, Box>;
  inks: Record<string, Box>;
  /** All rendered nodes representing a target id (the target itself plus any paint-blend ghost). */
  nodes: Record<string, VisibleSample[]>;
}

let workDir = '';
let server: RunningCollabServer | null = null;
let browser: RunningBrowser | null = null;
let presentation: Cdp | null = null;

afterEach(async () => {
  presentation?.close();
  presentation = null;
  await stopBrowser(browser?.process ?? null);
  browser = null;
  await server?.close();
  server = null;
  if (workDir) await rm(workDir, { recursive: true, force: true });
  workDir = '';
});

const base = {
  rot: 0, z: 1, opacity: 1, class: [] as string[], style: {} as Record<string, string>,
};

function textElement(
  over: Partial<Extract<SlideElement, { type: 'text' }>> & { id: string; morphId?: string },
): SlideElement {
  return {
    type: 'text', x: 0, y: 0, w: 800, h: 200, ...base, class: ['role-title'],
    html: 'Placeholder', align: 'left', valign: 'top', ...over,
  } as SlideElement;
}

function shapeElement(
  over: Partial<Extract<SlideElement, { type: 'shape' }>> & { id: string },
): SlideElement {
  return {
    type: 'shape', shape: 'rect', x: 0, y: 0, w: 200, h: 200, ...base,
    fill: '#2563eb', stroke: null, strokeWidth: 0, radius: 0, path: null,
    pathSize: null, arrowStart: false, arrowEnd: false, ...over,
  } as SlideElement;
}

function slide(id: string, elements: SlideElement[], morph: boolean): Slide {
  return {
    id, name: id, background: { color: null, image: null }, notes: '', timeline: [],
    elements,
    ...(morph ? { morphFromPrevious: true, morphDuration: 5000 } : {}),
  } as Slide;
}

/**
 * A deck whose every transition is a different way of moving the same objects.
 * Text is kept to a single line on both sides of a pair wherever the box
 * changes, so a pair's ink boxes are genuinely the same shape up to its font
 * scale and can be compared edge for edge; the one deliberate re-wrap is
 * checked more loosely, by where the block starts.
 */
function fixtureDeck(imageSrc: string): Deck {
  const deck = emptyDeck('Morph geometry');
  const warmUp = slide('warm-up', [
    textElement({ id: 'warm', html: 'Warm up', x: 200, y: 400, w: 900, h: 200 }),
  ], false);

  const first = slide('first', [
    // A centred hero title in a full-bleed box.
    textElement({
      id: 'title-1', morphId: 'title', html: 'Morph',
      x: 0, y: 380, w: 1920, h: 300, align: 'center', valign: 'middle',
      style: { 'font-size': '128px' },
    }),
    // A body box that will grow without its text moving.
    textElement({
      id: 'body-1', morphId: 'body', class: ['role-body'], html: 'Body copy stays put',
      x: 160, y: 760, w: 700, h: 120, style: { 'font-size': '40px' },
    }),
    // An auto-fitting no-wrap line that has to shrink into a smaller box.
    textElement({
      id: 'fit-1', morphId: 'fit', html: 'Auto-fitted single line',
      x: 160, y: 120, w: 1100, h: 120, noWrap: true, autoFit: true,
      style: { 'font-size': '72px' },
    }),
    // A condensed no-wrap line: same font size, squeezed horizontally.
    textElement({
      id: 'condense-1', morphId: 'condense',
      html: 'A deliberately overlong condensed line of type',
      x: 1300, y: 120, w: 480, h: 100, noWrap: true, noWrapMode: 'condense',
      style: { 'font-size': '48px' },
    }),
    // Rotated type.
    textElement({
      id: 'rot-1', morphId: 'rot', html: 'Tilted', rot: 15,
      x: 1400, y: 700, w: 400, h: 120, align: 'center', style: { 'font-size': '56px' },
    }),
    // Math, which lays out as boxes rather than plain glyphs.
    textElement({
      id: 'math-1', morphId: 'math', html: 'Energy $E = mc^2$ today',
      x: 200, y: 950, w: 800, h: 100, align: 'center', style: { 'font-size': '44px' },
    }),
    // Display equation resized with an inline font-size span on the next slide
    // (same box size, smaller font — the exact case where a paint-blend ghost
    // used to get double-scaled and balloon before moving).
    textElement({
      id: 'eq-1', morphId: 'eq',
      html: String.raw`$$\min_{D} \; \mathbb{E}\left\| D(x_\sigma) - x_0 \right\|_2^2$$`,
      x: 120, y: 200, w: 1680, h: 210, align: 'center', valign: 'middle',
      style: { 'font-size': '50px' },
    }),
    // Text that both shrinks and changes colour.
    textElement({
      id: 'recolor-1', morphId: 'recolor', html: 'Shrink and recolour',
      x: 120, y: 440, w: 900, h: 100, align: 'left', valign: 'top',
      style: { 'font-size': '56px', color: '#111827' },
    }),
    shapeElement({ id: 'rect-1', morphId: 'rect', x: 1500, y: 900, w: 300, h: 140 }),
    // Gradient shape whose gradient and size both change (uses a paint-blend ghost).
    shapeElement({
      id: 'grad-1', morphId: 'grad', x: 100, y: 580, w: 260, h: 120,
      fill: '#2563eb', fillGradient: { to: '#9333ea', angle: 270, kind: 'linear' },
    }),
    shapeElement({
      id: 'arrow-1', morphId: 'arrow', shape: 'arrow', rot: 90, arrowEnd: true,
      x: 1000, y: 600, w: 300, h: 2, fill: null, stroke: '#111827', strokeWidth: 6,
    }),
    shapeElement({
      id: 'rule-1', morphId: 'rule', shape: 'line', x: 900, y: 200, w: 240, h: 2,
      fill: null, stroke: '#111827', strokeWidth: 4,
    }),
    {
      id: 'image-1', morphId: 'image', type: 'image', src: imageSrc, ...base,
      x: 1200, y: 300, w: 200, h: 200, fit: 'fill', alt: '', sourceBox: null,
    } as SlideElement,
    // Code block whose scheme and box size both change.
    {
      id: 'code-1', morphId: 'code', type: 'code', ...base,
      x: 1440, y: 260, w: 400, h: 160, code: 'x = 1 + 2', language: 'python',
      scheme: 'github-light', fontSize: 28,
    } as SlideElement,
    // HTML region whose style and box size both change.
    {
      id: 'html-1', morphId: 'html', type: 'html', ...base,
      x: 1440, y: 460, w: 360, h: 120, html: '<div style="width:100%;height:100%;background:#dbeafe;"></div>',
    } as SlideElement,
    // Unpaired: leaves as a ghost, so the pairs share the stage with fades.
    shapeElement({ id: 'leaving', x: 40, y: 40, w: 120, h: 120, fill: '#dc2626' }),
  ], true);

  const second = slide('second', [
    // Same title, now small, left-aligned and top-anchored: the alignment
    // change is what used to start it half a title-width off.
    textElement({
      id: 'title-2', morphId: 'title', html: 'Morph',
      x: 120, y: 80, w: 1400, h: 160, align: 'left', valign: 'top',
      style: { 'font-size': '64px' },
    }),
    textElement({
      id: 'body-2', morphId: 'body', class: ['role-body'], html: 'Body copy stays put',
      x: 160, y: 760, w: 1500, h: 120, style: { 'font-size': '40px' },
    }),
    textElement({
      id: 'fit-2', morphId: 'fit', html: 'Auto-fitted single line',
      x: 900, y: 400, w: 520, h: 80, noWrap: true, autoFit: true,
      style: { 'font-size': '72px' },
    }),
    textElement({
      id: 'condense-2', morphId: 'condense',
      html: 'A deliberately overlong condensed line of type',
      x: 200, y: 560, w: 900, h: 100, noWrap: true, noWrapMode: 'condense',
      style: { 'font-size': '48px' },
    }),
    textElement({
      id: 'rot-2', morphId: 'rot', html: 'Tilted', rot: -12,
      x: 300, y: 300, w: 400, h: 120, align: 'center', style: { 'font-size': '56px' },
    }),
    textElement({
      id: 'math-2', morphId: 'math', html: 'Energy $E = mc^2$ today',
      x: 1000, y: 980, w: 800, h: 100, align: 'right', style: { 'font-size': '44px' },
    }),
    textElement({
      id: 'eq-2', morphId: 'eq',
      html: String.raw`<span style="font-size: 38px;">$$\min_{D} \; \mathbb{E}\left\| D(x_\sigma) - x_0 \right\|_2^2$$</span>`,
      x: 120, y: 174, w: 1680, h: 210, align: 'center', valign: 'middle',
      style: { 'font-size': '38px' },
    }),
    textElement({
      id: 'recolor-2', morphId: 'recolor', html: 'Shrink and recolour',
      x: 600, y: 480, w: 700, h: 100, align: 'left', valign: 'top',
      style: { 'font-size': '36px', color: '#dc2626' },
    }),
    // Flipped on this slide, plain on the next: the authored transform has to
    // survive both directions.
    shapeElement({
      id: 'rect-2', morphId: 'rect', x: 300, y: 900, w: 500, h: 100,
      style: { transform: 'scaleX(-1)' },
    }),
    shapeElement({
      id: 'grad-2', morphId: 'grad', x: 1100, y: 680, w: 420, h: 180,
      fill: '#059669', fillGradient: { to: '#0284c7', angle: 180, kind: 'linear' },
    }),
    shapeElement({
      id: 'arrow-2', morphId: 'arrow', shape: 'arrow', rot: 24, arrowEnd: true,
      x: 1400, y: 500, w: 420, h: 2, fill: null, stroke: '#111827', strokeWidth: 6,
    }),
    // A hairline rule: dividing by its box width is how a transform ends up
    // scaled into the thousands.
    shapeElement({
      id: 'rule-2', morphId: 'rule', shape: 'line', x: 400, y: 460, w: 0.01, h: 200,
      fill: null, stroke: '#111827', strokeWidth: 4,
    }),
    {
      id: 'image-2', morphId: 'image', type: 'image', src: imageSrc, ...base,
      x: 60, y: 620, w: 420, h: 120, fit: 'fill', alt: '', sourceBox: null,
      style: { 'border-radius': '16px' },
    } as SlideElement,
    {
      id: 'code-2', morphId: 'code', type: 'code', ...base,
      x: 900, y: 200, w: 520, h: 200, code: 'x = 1 + 2', language: 'python',
      scheme: 'github-dark', fontSize: 32,
    } as SlideElement,
    {
      id: 'html-2', morphId: 'html', type: 'html', ...base,
      x: 800, y: 420, w: 220, h: 90, html: '<div style="width:100%;height:100%;background:#fee2e2;"></div>',
    } as SlideElement,
    // Arriving unpaired: fades in, and must not disturb the movers.
    shapeElement({ id: 'arriving', x: 1760, y: 40, w: 120, h: 120, fill: '#16a34a' }),
  ], true);

  const third = slide('third', [
    // Right/bottom aligned in a huge box: the third distinct alignment for
    // the same object.
    textElement({
      id: 'title-3', morphId: 'title', html: 'Morph',
      x: 200, y: 200, w: 1500, h: 700, align: 'right', valign: 'bottom',
      style: { 'font-size': '96px' },
    }),
    // The deliberate re-wrap: one line becomes two, so only the start of the
    // block can be compared.
    textElement({
      id: 'body-3', morphId: 'body', class: ['role-body'], html: 'Body copy stays put',
      x: 160, y: 40, w: 320, h: 200, style: { 'font-size': '40px' },
    }),
    textElement({
      id: 'rot-3', morphId: 'rot', html: 'Tilted', rot: 0,
      x: 1500, y: 120, w: 400, h: 120, align: 'center', style: { 'font-size': '56px' },
    }),
    shapeElement({ id: 'rect-3', morphId: 'rect', x: 1400, y: 960, w: 400, h: 80 }),
    {
      id: 'image-3', morphId: 'image', type: 'image', src: imageSrc, ...base,
      x: 900, y: 700, w: 260, h: 260, fit: 'fill', alt: '', sourceBox: null,
    } as SlideElement,
  ], true);

  deck.slides = [warmUp, first, second, third];
  return deck;
}

/**
 * Read every element's rendered box, every text's rendered ink box, and every
 * live representation (target plus any paint-blend ghost right after it) with
 * its computed opacity.
 */
const CAPTURE = `(() => {
  const slide = document.querySelector('.slide');
  const round = (rect) => ({
    left: Math.round(rect.left * 100) / 100,
    top: Math.round(rect.top * 100) / 100,
    right: Math.round(rect.right * 100) / 100,
    bottom: Math.round(rect.bottom * 100) / 100,
  });
  const measureInk = (node) => {
    const content = node.querySelector('.text-content');
    if (!content) return null;
    // Display math (.katex-display, .katex, .katex-html) is display: block
    // at 100% container width, so a Range over .text-content measures the
    // container width instead of the glyphs. Union the .katex-html > span
    // children when the content is a display equation.
    const displays = content.querySelectorAll('.katex-display .katex-html > span');
    if (displays.length > 0 && content.textContent.trim() === [...content.querySelectorAll('.katex-display')].map((d) => d.textContent).join('').trim()) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const base of displays) {
        const r = base.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        left = Math.min(left, r.left);
        top = Math.min(top, r.top);
        right = Math.max(right, r.right);
        bottom = Math.max(bottom, r.bottom);
      }
      if (left < right && top < bottom) return round({ left, top, right, bottom });
    }
    const range = document.createRange();
    range.selectNodeContents(content);
    const rect = round(range.getBoundingClientRect());
    range.detach?.();
    return rect;
  };
  const boxes = {};
  const inks = {};
  const nodes = {};
  for (const node of slide.querySelectorAll('[data-element-id]')) {
    const id = node.dataset.elementId;
    const box = round(node.getBoundingClientRect());
    const ink = measureInk(node);
    boxes[id] = box;
    if (ink) inks[id] = ink;
    const list = [{
      box,
      ink,
      opacity: Number(getComputedStyle(node).opacity),
      kind: 'target',
    }];
    // Paint-blend ghosts are inserted right after their target (unpaired
    // leaving ghosts carry data-morph-source-id and sit at the end of the slide).
    let sibling = node.nextElementSibling;
    while (sibling && sibling.classList.contains('morph-ghost') && !sibling.dataset.morphSourceId) {
      list.push({
        box: round(sibling.getBoundingClientRect()),
        ink: measureInk(sibling),
        opacity: Number(getComputedStyle(sibling).opacity),
        kind: 'ghost',
      });
      sibling = sibling.nextElementSibling;
    }
    nodes[id] = list;
  }
  return { slideId: slide.dataset.slideId, boxes, inks, nodes };
})()`;

const SAMPLE_FRACTIONS = [0, 0.25, 0.49, 0.51, 0.75, 0.999] as const;

/**
 * Advance one slide and sample every animation across its duration (including
 * offset 0, across the midpoint swap, and just before end), then report the
 * settled target state too. All in one page turn so no frame can slip between
 * samples.
 */
const ADVANCE_AND_SAMPLE = `(() => {
  const capture = () => ${CAPTURE};
  const before = capture();
  window.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const animations = document.getAnimations();
  for (const animation of animations) animation.pause();
  const samples = [];
  for (const fraction of ${JSON.stringify(SAMPLE_FRACTIONS)}) {
    for (const animation of animations) {
      const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
      animation.currentTime = end * fraction;
    }
    samples.push(capture());
  }
  // Hand the slide back to CSS so we can read the settled render and so the
  // next transition starts from the settled slide.
  for (const animation of animations) animation.cancel();
  for (const ghost of document.querySelectorAll('.slide > .morph-ghost')) ghost.remove();
  const settled = capture();
  return { before, samples, settled };
})()`;

/**
 * The point an object is pinned to, as a fraction of its rendered box: the
 * corner or edge its alignment anchors the text to, and the centre for
 * everything else.
 */
function anchorFraction(element: SlideElement): { x: number; y: number } {
  if (element.type !== 'text') return { x: 0.5, y: 0.5 };
  return {
    x: { left: 0, center: 0.5, right: 1, justify: 0 }[element.align] ?? 0,
    y: { top: 0, middle: 0.5, bottom: 1 }[element.valign] ?? 0,
  };
}

describe.skipIf(!electronBinary)('Morph geometry in the browser', () => {
  it('starts every paired object exactly where its source object was', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'morph-browser-'));
    const decksRoot = join(workDir, 'decks');
    const deckDir = join(decksRoot, DECK_ID);
    const clientDir = await collabClientDir();
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(deckDir, 'assets', 'dot.png'),
      Buffer.from(PNG_BASE64, 'base64'),
    );
    await saveDeck(deckDir, fixtureDeck('assets/dot.png'));
    await writeFile(join(deckDir, 'theme.css'), [
      '.slide { background: #ffffff; color: #111827; }',
      '.role-title { font: 700 96px/1.1 sans-serif; }',
      '.role-body { font: 400 40px/1.3 sans-serif; }',
      '',
    ].join('\n'), 'utf8');

    server = await startCollabServer({
      rootDir: decksRoot, clientDir, host: '127.0.0.1', port: 0,
    });
    browser = await launchBrowser(
      `http://127.0.0.1:${server.port}/present.html?deck=${DECK_ID}`,
      profileDir,
    );
    const target = await findTarget(
      browser.debugPort,
      (candidate) => candidate.url.includes('/present.html'),
      browser.log,
    );
    presentation = await Cdp.connect(target.webSocketDebuggerUrl!);

    // Wait for the deck, its web fonts and its image: every measurement below
    // is a layout measurement, and an unloaded font re-lays-out the text.
    await eventually(async () => presentation!.evaluate<string>(`(async () => {
      await document.fonts.ready;
      const image = document.querySelector('img');
      return (document.querySelector('.slide')?.dataset.slideId ?? '') +
        (image && !image.complete ? ':loading' : '');
    })()`), 'the presentation never painted the warm-up slide',
    (value) => value === 'warm-up');

    // The first click may be spent on the fullscreen gesture the Present view
    // owes the browser, so click until the deck actually moves.
    await eventually(async () => presentation!.evaluate<string>(`(() => {
      window.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return document.querySelector('.slide')?.dataset.slideId ?? '';
    })()`), 'clicking never advanced past the warm-up slide',
    (value) => value === 'first');

    const deck = fixtureDeck('assets/dot.png');
    // Text whose line count changes cannot be compared edge for edge; only
    // where its block starts is meaningful.
    const rewrapped = new Set(['body-3']);
    // A hairline box cannot be scaled onto a 240px one without a scale in the
    // thousands, so the degenerate ratio is deliberately clamped: the rule
    // stays where its source was, at its own size.
    const unscalable = new Set(['rule-2', 'rule-3']);

    for (const step of [1, 2]) {
      const previous = deck.slides[step];
      const next = deck.slides[step + 1];
      const { before, samples, settled } = await presentation.evaluate<{
        before: Frame; samples: Frame[]; settled: Frame;
      }>(ADVANCE_AND_SAMPLE);
      expect(before.slideId).toBe(previous.id);
      expect(samples[0].slideId).toBe(next.id);
      expect(settled.slideId).toBe(next.id);

      const pairs = next.elements.flatMap((target) => {
        const source = previous.elements
          .find((candidate) => candidate.morphId
            && candidate.morphId === target.morphId);
        return source ? [{ source, target }] : [];
      });
      // The fixture is only worth anything if it really is pairing objects.
      expect(pairs.length).toBeGreaterThanOrEqual(5);

      const sizeOf = (rect: Box) => ({ w: rect.right - rect.left, h: rect.bottom - rect.top });
      const at = (rect: Box, fraction: { x: number; y: number }) => ({
        x: rect.left + fraction.x * (rect.right - rect.left),
        y: rect.top + fraction.y * (rect.bottom - rect.top),
      });

      for (const { source, target } of pairs) {
        const isText = source.type === 'text' && target.type === 'text';
        const from = (isText ? before.inks : before.boxes)[source.id];
        const end = (isText ? settled.inks : settled.boxes)[target.id];
        expect(from, `${source.id} was never measured`).toBeTruthy();
        expect(end, `${target.id} was never measured`).toBeTruthy();
        const label = `${previous.id} -> ${next.id}: ${source.id} -> ${target.id}`;
        const anchor = anchorFraction(target);
        const slack = source.type === 'text' ? 0.03 : 0.005;
        const rectOf = (sample: VisibleSample): Box => (isText ? (sample.ink ?? sample.box) : sample.box);
        const visibleAt = (frame: Frame): VisibleSample[] =>
          (frame.nodes[target.id] ?? []).filter((entry) => entry.opacity > 0.01);

        // 1. Offset 0: EVERY visible representation (target and/or ghost) must
        // sit where the source sat, at the source's size. Checking only the
        // target node misses a paint-blend ghost that balloons or jumps while
        // the target is hidden behind it.
        const startVisible = visibleAt(samples[0]);
        expect(startVisible.length, `${label} nothing visible at t=0`).toBeGreaterThan(0);
        for (const entry of startVisible) {
          const rect = rectOf(entry);
          const started = at(rect, anchor);
          const wanted = at(from, anchor);
          expect(Math.hypot(started.x - wanted.x, started.y - wanted.y), `${label} (${entry.kind}) start anchor`)
            .toBeLessThan(3);
          if (rewrapped.has(target.id) || unscalable.has(target.id)) continue;
          const got = sizeOf(rect);
          const want = sizeOf(from);
          expect(Math.abs(got.w - want.w), `${label} (${entry.kind}) start width: ${got.w} vs ${want.w}`)
            .toBeLessThan(Math.max(2, slack * want.w));
          expect(Math.abs(got.h - want.h), `${label} (${entry.kind}) start height: ${got.h} vs ${want.h}`)
            .toBeLessThan(Math.max(2, slack * want.h));
        }

        // 2. Just before finish (t=0.999): every visible representation must
        // arrive at the settled target's anchor and size.
        const endVisible = visibleAt(samples[samples.length - 1]);
        expect(endVisible.length, `${label} nothing visible at t=0.999`).toBeGreaterThan(0);
        for (const entry of endVisible) {
          const rect = rectOf(entry);
          const arrived = at(rect, anchor);
          const wanted = at(end, anchor);
          expect(Math.hypot(arrived.x - wanted.x, arrived.y - wanted.y), `${label} (${entry.kind}) end anchor`)
            .toBeLessThan(4);
          if (rewrapped.has(target.id) || unscalable.has(target.id)) continue;
          const got = sizeOf(rect);
          const want = sizeOf(end);
          expect(Math.abs(got.w - want.w), `${label} (${entry.kind}) end width: ${got.w} vs ${want.w}`)
            .toBeLessThan(Math.max(3, slack * want.w));
          expect(Math.abs(got.h - want.h), `${label} (${entry.kind}) end height: ${got.h} vs ${want.h}`)
            .toBeLessThan(Math.max(3, slack * want.h));
        }

        if (rewrapped.has(target.id) || unscalable.has(target.id)) continue;

        // 3. No size overshoot/ballooning at any sample: for unrotated, unflipped
        // pairs (rotation changes an axis-aligned bounding box's width/height as
        // it turns, and a changing flip animates scale through zero), rendered
        // width and height stay between source and target.
        const rotatedOrFlipped = Boolean(
          source.rot || target.rot
          || source.flipX !== target.flipX || source.flipY !== target.flipY
          || source.style.transform !== target.style.transform,
        );
        if (!rotatedOrFlipped) {
          const fromSize = sizeOf(from);
          const endSize = sizeOf(end);
          const minW = Math.min(fromSize.w, endSize.w);
          const maxW = Math.max(fromSize.w, endSize.w);
          const minH = Math.min(fromSize.h, endSize.h);
          const maxH = Math.max(fromSize.h, endSize.h);
          const padW = Math.max(3, slack * maxW);
          const padH = Math.max(3, slack * maxH);
          for (let i = 0; i < samples.length; i++) {
            const visible = visibleAt(samples[i]);
            expect(visible.length, `${label} nothing visible at t=${SAMPLE_FRACTIONS[i]}`).toBeGreaterThan(0);
            for (const entry of visible) {
              const got = sizeOf(rectOf(entry));
              expect(
                got.w,
                `${label} (${entry.kind}) t=${SAMPLE_FRACTIONS[i]} width ${got.w} outside [${minW}, ${maxW}]`,
              ).toBeGreaterThanOrEqual(minW - padW);
              expect(
                got.w,
                `${label} (${entry.kind}) t=${SAMPLE_FRACTIONS[i]} width ${got.w} outside [${minW}, ${maxW}]`,
              ).toBeLessThanOrEqual(maxW + padW);
              expect(
                got.h,
                `${label} (${entry.kind}) t=${SAMPLE_FRACTIONS[i]} height ${got.h} outside [${minH}, ${maxH}]`,
              ).toBeGreaterThanOrEqual(minH - padH);
              expect(
                got.h,
                `${label} (${entry.kind}) t=${SAMPLE_FRACTIONS[i]} height ${got.h} outside [${minH}, ${maxH}]`,
              ).toBeLessThanOrEqual(maxH + padH);
            }
            // Whenever both ghost and target are visible simultaneously
            // (dissolve), they must sit on top of each other.
            if (visible.length === 2) {
              const a = rectOf(visible[0]);
              const b = rectOf(visible[1]);
              const da = at(a, anchor);
              const db = at(b, anchor);
              expect(
                Math.hypot(da.x - db.x, da.y - db.y),
                `${label} t=${SAMPLE_FRACTIONS[i]} ghost/target anchor mismatch`,
              ).toBeLessThan(4);
              const sa = sizeOf(a);
              const sb = sizeOf(b);
              expect(
                Math.abs(sa.w - sb.w),
                `${label} t=${SAMPLE_FRACTIONS[i]} ghost/target width mismatch: ${sa.w} vs ${sb.w}`,
              ).toBeLessThan(Math.max(3, slack * Math.max(sa.w, sb.w)));
              expect(
                Math.abs(sa.h - sb.h),
                `${label} t=${SAMPLE_FRACTIONS[i]} ghost/target height mismatch: ${sa.h} vs ${sb.h}`,
              ).toBeLessThan(Math.max(3, slack * Math.max(sa.h, sb.h)));
            }
          }
        }

        // 4. Continuity across the midpoint swap (t=0.49 -> t=0.51): swapping
        // from ghost to target must not jump in position or size.
        const preMid = visibleAt(samples[2])[0];
        const postMid = visibleAt(samples[3])[0];
        expect(preMid && postMid, `${label} missing midpoint sample`).toBeTruthy();
        const preRect = rectOf(preMid);
        const postRect = rectOf(postMid);
        const totalDist = Math.hypot(
          at(end, anchor).x - at(from, anchor).x,
          at(end, anchor).y - at(from, anchor).y,
        );
        const midJump = Math.hypot(
          at(postRect, anchor).x - at(preRect, anchor).x,
          at(postRect, anchor).y - at(preRect, anchor).y,
        );
        // 2% of eased duration can move at most ~5% of total travel plus layout slack.
        expect(midJump, `${label} midpoint anchor jump: ${midJump}px`).toBeLessThan(Math.max(12, totalDist * 0.08));
        if (!rotatedOrFlipped) {
          const preSize = sizeOf(preRect);
          const postSize = sizeOf(postRect);
          const totalDw = Math.abs(sizeOf(end).w - sizeOf(from).w);
          const totalDh = Math.abs(sizeOf(end).h - sizeOf(from).h);
          expect(
            Math.abs(postSize.w - preSize.w),
            `${label} midpoint width jump: ${preSize.w} -> ${postSize.w}`,
          ).toBeLessThan(Math.max(6, totalDw * 0.1 + slack * Math.max(preSize.w, postSize.w)));
          expect(
            Math.abs(postSize.h - preSize.h),
            `${label} midpoint height jump: ${preSize.h} -> ${postSize.h}`,
          ).toBeLessThan(Math.max(6, totalDh * 0.1 + slack * Math.max(preSize.h, postSize.h)));
        }
      }
    }
  }, 240_000);
});
