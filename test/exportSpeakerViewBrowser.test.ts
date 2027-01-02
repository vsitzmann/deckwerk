import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { exportDeck } from '../src/main/exportDeck.js';
import { parseDeck } from '../src/shared/deck.js';
import { Cdp, eventually, findTarget, launchBrowser, stopBrowser } from './support/browserSession.js';

it('keeps offline export windows in sync over builds, slides, blanking and reopening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'export-speaker-'));
  const deckDir = join(dir, 'deck');
  const plain = join(dir, 'plain');
  const output = join(dir, 'show');
  const url = pathToFileURL(join(output, 'index.html')).href;
  const connections: Cdp[] = [];
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    await mkdir(deckDir);
    const deck = parseDeck({ version: 1, title: 'Offline speaker test', slides: [
      { id: 'first', notes: 'First note', background: { color: '#000' }, elements: [
        { id: 'build', type: 'text', html: 'Appears on click', x: 10, y: 10, w: 500, h: 100 },
      ], timeline: [
        { id: 'show', trigger: { on: 'click' }, action: { type: 'appear', target: 'build' } },
      ] },
      { id: 'hidden', skipped: true, notes: 'Hidden note' },
      { id: 'second', notes: 'Second note' },
    ] });
    await exportDeck(deckDir, deck, plain, undefined, { dropSkipped: true });
    expect(existsSync(join(plain, 'speaker.js'))).toBe(false);
    await exportDeck(deckDir, deck, output, undefined, { dropSkipped: true, speakerView: true });

    browser = await launchBrowser(url, join(dir, 'profile'));
    const { debugPort, log } = browser;
    const connect = async (filter: (targetUrl: string) => boolean): Promise<Cdp> => {
      const target = await findTarget(debugPort, ({ url: targetUrl }) => filter(targetUrl), log);
      const page = await Cdp.connect(target.webSocketDebuggerUrl!);
      connections.push(page);
      return page;
    };
    const audience = await connect((targetUrl) => targetUrl === url);
    const control = (selector: string): string =>
      `document.querySelector('[data-export-controls]')?.shadowRoot?.querySelector(${JSON.stringify(selector)})`;
    for (const [width, height] of [[1200, 420], [420, 800]]) {
      await audience.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await eventually(() => audience.evaluate<boolean>(`(() => {
        const toggle = (${control('.toggle')})?.getBoundingClientRect();
        const slide = document.querySelector('.stage')?.getBoundingClientRect();
        return !document.fullscreenElement && innerWidth === ${width} && innerHeight === ${height}
          && toggle && slide && toggle.left >= slide.left && toggle.right <= slide.right
          && toggle.top >= slide.top && toggle.bottom <= slide.bottom;
      })()`), `menu sits on the slide in a ${width} × ${height} window`);
    }
    const clickControl = async (selector: string): Promise<void> => {
      const point = await eventually(() => audience.evaluate<{ x: number; y: number } | null>(`(() => {
        const box = (${control(selector)})?.getBoundingClientRect();
        return box && box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0
          && box.right <= innerWidth && box.bottom <= innerHeight
          ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
      })()`), `${selector} fits in the small audience window`);
      await audience.clickAt(point!.x, point!.y);
    };
    const connectSpeaker = (): Promise<Cdp> => connect((targetUrl) => targetUrl.startsWith(`${url}#speaker=`));

    const controlsHidden = (): Promise<boolean> => audience.evaluate<boolean>(`(() => {
      const toggle = ${control('.toggle')};
      return toggle && getComputedStyle(toggle).opacity === '0' && (${control('.menu')}).hidden;
    })()`);
    await eventually(controlsHidden, 'presentation controls disappear when idle');
    await audience.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 210, y: 400 });
    expect(await controlsHidden()).toBe(true);
    const near = await audience.evaluate<{ x: number; y: number }>(`(() => {
      const box = (${control('.toggle')}).getBoundingClientRect();
      return { x: box.left - 20, y: box.top - 20 };
    })()`);
    await audience.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...near });
    await eventually(() => audience.evaluate(`getComputedStyle(${control('.toggle')}).opacity === '1'`),
      'hovering near the corner reveals the controls');
    await clickControl('.toggle');
    expect(await audience.evaluate(`(${control('.toggle')}).getAttribute('aria-expanded')`)).toBe('true');
    const chrome = await audience.evaluate<{ palette: string; dots: number; label: number; outline: number }>(`(() => {
      const toggleStyle = getComputedStyle(${control('.toggle')});
      const labelStyle = getComputedStyle(${control('.launch-speaker')});
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      function luminance(color) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((channel) => {
          const c = channel / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      function contrast(foreground, background) {
        const a = luminance(foreground) + 0.05;
        const b = luminance(background) + 0.05;
        return Math.max(a, b) / Math.min(a, b);
      }
      return {
        palette: toggleStyle.getPropertyValue('--text').trim(),
        dots: contrast(toggleStyle.color, toggleStyle.backgroundColor),
        label: contrast(labelStyle.color, labelStyle.backgroundColor),
        outline: contrast(toggleStyle.borderTopColor, '#000'),
      };
    })()`);
    expect(chrome.palette, 'shared palette survives the production build inside the shadow root').not.toBe('');
    expect(chrome.dots, 'dots remain distinguishable from the button face').toBeGreaterThanOrEqual(4.5);
    expect(chrome.label, 'menu text remains readable').toBeGreaterThanOrEqual(4.5);
    expect(chrome.outline, 'button outline is distinguishable on the black slide').toBeGreaterThanOrEqual(3);
    await eventually(controlsHidden, 'an open menu also disappears in a window without fullscreen');
    await clickControl('.toggle');
    expect(await audience.evaluate(`(${control('.toggle')}).getAttribute('aria-expanded')`)).toBe('true');
    await audience.key('Escape', 27);
    expect(await audience.evaluate(`(${control('.menu')}).hidden`)).toBe(true);
    await clickControl('.toggle');
    await clickControl('.launch-speaker');
    let speaker = await connectSpeaker();
    expect(await audience.evaluate(`(${control('.menu')}).hidden`)).toBe(true);
    const positions = [
      { slide: 0, step: 0, id: 'first', notes: 'First note', visible: false },
      { slide: 0, step: 1, id: 'first', notes: 'First note', visible: true },
      { slide: 1, step: 0, id: 'second', notes: 'Second note', visible: false },
    ];
    let position = 0;
    let blanked = false;
    const assertState = async (): Promise<void> => {
      const expected = positions[position];
      await eventually(() => audience.evaluate<{ slide: number; step: number; blanked: boolean } | null>(`(() => {
        const player = window.__SLIDE_PLAYER__;
        return player ? { ...player.getCursor(), blanked: player.isBlanked() } : null;
      })()`), `audience follows cursor ${position} and blank=${blanked}`, (actual) => actual?.slide === expected.slide
        && actual.step === expected.step && actual.blanked === blanked);
      await eventually(() => speaker.evaluate<boolean>(`(() => {
        const current = document.querySelector('.speaker-current [data-slide-id]');
        const build = current?.querySelector('[data-element-id="build"]');
        return current?.dataset.slideId === ${JSON.stringify(expected.id)}
          && document.querySelector('.speaker-notes')?.value === ${JSON.stringify(expected.notes)}
          && Boolean(build && getComputedStyle(build).visibility === 'visible') === ${expected.visible};
      })()`), `speaker previews and notes follow cursor ${position}`);
    };

    await assertState();
    expect(await speaker.evaluate(`document.querySelector('.speaker-next [data-slide-id]')?.dataset.slideId`)).toBe('second');
    // A seeded walk exercises interleaved commands from both windows against
    // the same three-state model, including clamped motion at either end.
    const actions = [
      async () => { await speaker.click('.speaker-next-button'); position = Math.min(2, position + 1); },
      async () => { await speaker.click('.speaker-prev'); position = Math.max(0, position - 1); },
      async () => { await audience.key('ArrowRight', 39); position = Math.min(2, position + 1); },
      async () => { await audience.key('ArrowLeft', 37); position = Math.max(0, position - 1); },
      async () => { await speaker.click('.speaker-blank'); blanked = !blanked; },
      async () => { await audience.key('b', 66); blanked = !blanked; },
    ];
    let seed = 37;
    for (let i = 0; i < 14; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      await actions[seed % actions.length]();
      await assertState();
    }

    // − and + resize the notes text in place, and move nothing in the show.
    const notesSize = () => speaker.evaluate<number>(
      'parseFloat(getComputedStyle(document.querySelector(".speaker-notes")).fontSize)',
    );
    const before = await notesSize();
    await speaker.click('.speaker-notes-larger', 'larger notes');
    expect(await notesSize()).toBeGreaterThan(before);
    await speaker.click('.speaker-notes-smaller', 'smaller notes');
    await speaker.click('.speaker-notes-smaller', 'smaller notes again');
    expect(await notesSize()).toBeLessThan(before);
    await speaker.click('.speaker-notes-larger', 'back to the default');
    expect(await notesSize()).toBe(before);
    await assertState();

    // The time on the current slide can be hidden, leaving the talk's clock.
    const display = (selector: string) => speaker.evaluate<string>(
      `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).display`,
    );
    await speaker.click('.speaker-slide-timer-toggle', 'Hide slide timer');
    expect(await display('.speaker-slide-timer')).toBe('none');
    expect(await display('.speaker-presentation-timer')).not.toBe('none');
    await speaker.click('.speaker-slide-timer-toggle', 'Show slide timer');
    expect(await display('.speaker-slide-timer')).not.toBe('none');

    // The drag bars need a next slide to measure: start from the first.
    await speaker.click('.speaker-grid', 'All slides');
    await speaker.click('.speaker-overview-slide[data-slide="0"]', 'slide 1 in the grid');
    position = 0;
    await assertState();

    // Dragging the gutter between the slide and the notes side resizes both,
    // and the current slide's preview rescales to the narrower panel.
    const widths = () => speaker.evaluate<{ current: number; side: number; stage: number; bar: { x: number; y: number } }>(`(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const bar = box('.speaker-splitter');
      return {
        current: box('.speaker-current').width,
        side: box('.speaker-sidebar').width,
        stage: box('.speaker-current .stage').width,
        bar: { x: bar.left + bar.width / 2, y: bar.top + bar.height / 2 },
      };
    })()`);
    const wide = await widths();
    const drag = await speaker.beginDrag(wide.bar.x, wide.bar.y);
    await drag.moveTo(wide.bar.x - 150, wide.bar.y);
    await drag.moveTo(wide.bar.x - 300, wide.bar.y);
    await drag.drop();
    const narrow = await eventually(widths, 'the drag did not move the split', (w) => w.current < wide.current - 250);
    expect(narrow.side).toBeGreaterThan(wide.side + 250);
    await eventually(widths, 'the current slide did not rescale to its panel', (w) => Math.abs(w.stage - w.current) <= 2);

    // With the notes side that wide, the next slide used to grow past the
    // timers. The side stacks without overlap, and the bar between the next
    // slide and the timers trades height between it and the notes.
    const stack = () => speaker.evaluate<{
      nextBottom: number; timersTop: number; timersBottom: number; notesTop: number; notesHeight: number;
      notesBottom: number; sideBottom: number;
      preview: { w: number; h: number; cx: number }; frame: { w: number; h: number; cx: number }; stage: { w: number; h: number };
      bar: { x: number; y: number };
    }>(`(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const size = (rect) => ({ w: rect.width, h: rect.height, cx: rect.left + rect.width / 2 });
      const bar = box('.speaker-next-splitter');
      return {
        nextBottom: box('.next-panel').bottom,
        timersTop: box('.timers').top,
        timersBottom: box('.timers').bottom,
        notesTop: box('.notes-panel').top,
        notesHeight: box('.speaker-notes').height,
        notesBottom: box('.notes-panel').bottom,
        sideBottom: box('.speaker-sidebar').bottom,
        preview: size(box('.speaker-next')),
        frame: size(box('.speaker-next-frame')),
        stage: size(box('.speaker-next .stage')),
        bar: { x: bar.left + bar.width / 2, y: bar.top + bar.height / 2 },
      };
    })()`);
    type Stack = Awaited<ReturnType<typeof stack>>;
    const inOrder = (s: Stack) =>
      s.nextBottom <= s.timersTop + 0.5 && s.timersBottom <= s.notesTop + 0.5 && s.notesBottom <= s.sideBottom + 0.5;
    // The next slide stays 16:9 inside the height its row leaves it, centred, with the slide fitted to it.
    const fitted = (s: Stack) =>
      Math.abs(s.preview.w / s.preview.h - 16 / 9) < 0.02
      && s.preview.h <= s.frame.h + 0.5 && s.preview.w <= s.frame.w + 0.5
      && Math.abs(s.stage.w - s.preview.w) <= 2
      && Math.abs(s.preview.cx - s.frame.cx) <= 1;
    const settled = await eventually(stack, 'the notes side did not stack without overlap', (s) => inOrder(s) && fitted(s));
    // The old layout squeezed the notes to a sliver at this width.
    expect(settled.notesHeight).toBeGreaterThan(100);

    const down = await speaker.beginDrag(settled.bar.x, settled.bar.y);
    await down.moveTo(settled.bar.x, settled.bar.y + 120);
    await down.moveTo(settled.bar.x, settled.bar.y + 600);
    await down.drop();
    const tall = await eventually(stack, 'dragging the bar down did not grow the next slide',
      (s) => s.preview.h > settled.preview.h + 20 && inOrder(s) && fitted(s));
    expect(tall.notesHeight).toBeLessThan(settled.notesHeight);

    const up = await speaker.beginDrag(tall.bar.x, tall.bar.y);
    await up.moveTo(tall.bar.x, tall.bar.y - 120);
    await up.moveTo(tall.bar.x, tall.bar.y - 900);
    await up.drop();
    const short = await eventually(stack, 'dragging the bar up did not give the notes the room',
      (s) => s.notesHeight > tall.notesHeight + 100 && inOrder(s) && fitted(s));
    expect(short.preview.h).toBeLessThan(tall.preview.h);
    // Short enough that the height limits it, so the centring checked above is real.
    expect(short.preview.w).toBeLessThan(short.frame.w - 50);

    // Hiding the slide timer shortens the timers and gives the next slide more
    // height; the slide inside its box follows rather than keeping its old scale.
    await speaker.click('.speaker-slide-timer-toggle', 'Hide slide timer');
    const grown = await eventually(stack, 'the next slide did not follow its box when the timers shrank',
      (s) => s.preview.h > short.preview.h + 5 && inOrder(s) && fitted(s));
    expect(grown.preview.w).toBeGreaterThan(short.preview.w);
    await speaker.click('.speaker-slide-timer-toggle', 'Show slide timer');

    // The laser pointer: the real pointer resting on the current slide's
    // preview, then L, puts a dot on the same spot of the presentation's slide.
    const audienceDot = () => audience.evaluate<{ x: number; y: number } | null>(`(() => {
      const dot = document.querySelector('.laser-pointer');
      if (!dot || dot.hidden) return null;
      const d = dot.getBoundingClientRect();
      const s = document.querySelector('#root > .stage').getBoundingClientRect();
      return { x: (d.left + d.width / 2 - s.left) / s.width, y: (d.top + d.height / 2 - s.top) / s.height };
    })()`);
    const at = (x: number, y: number) => (dot: { x: number; y: number } | null) =>
      dot !== null && Math.abs(dot.x - x) < 0.01 && Math.abs(dot.y - y) < 0.01;
    const gone = (dot: { x: number; y: number } | null) => dot === null;
    await speaker.hoverWithin('.speaker-current .stage', 0.25, 0.4, 'the current slide');
    await speaker.key('l', 76);
    expect(await speaker.evaluate('document.querySelector(".speaker-laser").getAttribute("aria-pressed")')).toBe('true');
    await eventually(audienceDot, 'the laser did not appear where the pointer rested', at(0.25, 0.4));
    await speaker.hoverWithin('.speaker-current .stage', 0.8, 0.7, 'the current slide');
    await eventually(audienceDot, 'the laser did not follow the pointer', at(0.8, 0.7));
    // Off the slide it goes; Blank hides it; turning it off takes it away.
    await speaker.hoverWithin('.speaker-notes', 0.5, 0.5, 'the notes');
    await eventually(audienceDot, 'the laser stayed after the pointer left the slide', gone);
    await speaker.hoverWithin('.speaker-current .stage', 0.5, 0.5, 'the current slide');
    await eventually(audienceDot, 'the laser did not come back', at(0.5, 0.5));
    await speaker.key('b', 66);
    await eventually(audienceDot, 'Blank left the laser on the presentation', gone);
    await speaker.key('b', 66);
    await speaker.hoverWithin('.speaker-current .stage', 0.4, 0.5, 'the current slide');
    await eventually(audienceDot, 'the laser did not return after Blank', at(0.4, 0.5));
    await speaker.click('.speaker-laser', 'Laser pointer off');
    await eventually(audienceDot, 'turning the laser off left its dot', gone);
    await assertState();

    // Reset restarts both clocks. Speaker View never restarts its own: the
    // 00:00 is the new start the presentation sends back.
    const clocks = () => speaker.evaluate<{ talk: string; slide: string }>(`({
      talk: document.querySelector('.speaker-presentation-timer').textContent,
      slide: document.querySelector('.speaker-slide-timer').textContent,
    })`);
    await eventually(clocks, 'the presentation timer never left 00:00', (c) => c.talk !== '00:00');
    await speaker.click('.speaker-reset-timer', 'Reset');
    await eventually(clocks, 'Reset did not restart the timers', (c) => c.talk === '00:00' && c.slide === '00:00');

    await speaker.click('.speaker-end');
    await eventually(async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const targets = await response.json() as Array<{ url: string }>;
      return targets.every((target) => !target.url.startsWith(`${url}#speaker=`));
    }, 'closing Speaker View leaves only the audience window');
    await audience.key('s', 83);
    speaker = await connectSpeaker();
    await assertState();

    // However far left the bar goes in a small window, the current slide's
    // panel stays in its column: its heading gives way rather than pushing the
    // panel, preview and all, over the notes side.
    await speaker.call('Emulation.setDeviceMetricsOverride', { width: 800, height: 700, deviceScaleFactor: 1, mobile: false });
    const columns = () => speaker.evaluate<{
      width: number; panelRight: number; contentRight: number; barLeft: number; barRight: number; sideLeft: number;
    }>(`(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const panel = box('.current-panel');
      return {
        width: innerWidth,
        panelRight: panel.right,
        contentRight: Math.max(...[...document.querySelectorAll('.current-panel *')]
          .map((node) => node.getBoundingClientRect().right)),
        barLeft: box('.speaker-splitter').left,
        barRight: box('.speaker-splitter').right,
        sideLeft: box('.speaker-sidebar').left,
      };
    })()`);
    const before800 = await eventually(columns, 'the window did not take the small size', (c) => c.width === 800);
    const barY = await speaker.evaluate<number>(`(() => { const b = document.querySelector('.speaker-splitter').getBoundingClientRect(); return b.top + b.height / 2; })()`);
    const squeeze = await speaker.beginDrag((before800.barLeft + before800.barRight) / 2, barY);
    await squeeze.moveTo(200, barY);
    await squeeze.moveTo(5, barY);
    await squeeze.drop();
    const squeezed = await eventually(columns, 'the bar did not move left', (c) => c.barLeft < before800.barLeft - 50);
    expect(squeezed.panelRight, 'the current slide panel ran past its column').toBeLessThanOrEqual(squeezed.barLeft + 0.5);
    expect(squeezed.contentRight, 'something in the current slide panel ran over the notes side').toBeLessThanOrEqual(squeezed.barLeft + 0.5);
    expect(squeezed.sideLeft).toBeGreaterThanOrEqual(squeezed.barRight - 0.5);
    // And the other way: the notes side, at its narrowest, keeps its content inside the window.
    const widen = await speaker.beginDrag((squeezed.barLeft + squeezed.barRight) / 2, barY);
    await widen.moveTo(600, barY);
    await widen.moveTo(795, barY);
    await widen.drop();
    await eventually(columns, 'the bar did not move right', (c) => c.barLeft > before800.barLeft + 50);
    const sideContentRight = await speaker.evaluate<number>(`Math.max(...[...document.querySelectorAll('.speaker-sidebar *')]
      .map((node) => node.getBoundingClientRect().right))`);
    expect(sideContentRight, 'something in the notes side ran out of the window').toBeLessThanOrEqual(800 + 0.5);
    // Held at its minimum width, the side still ends at the row's edge: the current slide takes the rest.
    const row = await speaker.evaluate<{ layoutRight: number; sideRight: number }>(`({
      layoutRight: document.querySelector('.speaker-layout').getBoundingClientRect().right,
      sideRight: document.querySelector('.speaker-sidebar').getBoundingClientRect().right,
    })`);
    expect(row.sideRight, 'the columns left an empty strip at the right').toBeCloseTo(row.layoutRight, 0);

    // A narrow Speaker View window (a phone, a small tablet) has its own
    // arrangement, which places every pane itself: no bars, nothing outside it.
    await speaker.call('Emulation.setDeviceMetricsOverride', { width: 500, height: 800, deviceScaleFactor: 1, mobile: false });
    await eventually(() => speaker.evaluate<boolean>(`(() => {
      const bars = [...document.querySelectorAll('.speaker-bar')];
      const side = document.querySelector('.speaker-sidebar').getBoundingClientRect();
      const inside = ['.next-panel', '.timers', '.notes-panel'].every((selector) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return box.height > 0 && box.top >= side.top - 0.5 && box.bottom <= side.bottom + 0.5;
      });
      return innerWidth === 500 && bars.length === 2 && bars.every((bar) => getComputedStyle(bar).display === 'none') && inside;
    })()`), 'the narrow Speaker View kept its drag bars or spilled a pane');
  } finally {
    for (const page of connections) page.close();
    await stopBrowser(browser?.process ?? null);
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

it('plays the opening builds of a slide Speaker View jumps to, as the other presenters do', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'export-speaker-jump-'));
  const output = join(dir, 'show');
  const url = pathToFileURL(join(output, 'index.html')).href;
  const connections: Cdp[] = [];
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    await mkdir(join(dir, 'deck'));
    // Slide 2 builds its caption by itself, 1.5 s after it opens.
    const deck = parseDeck({ version: 1, title: 'Jump builds', slides: [
      { id: 'first' },
      { id: 'second', elements: [
        { id: 'late', type: 'text', html: 'After a moment', x: 10, y: 10, w: 500, h: 100 },
      ], timeline: [
        { id: 'wait', trigger: { on: 'afterPrev', delay: 1500 }, action: { type: 'appear', target: 'late' } },
      ] },
    ] });
    await exportDeck(join(dir, 'deck'), deck, output, undefined, { dropSkipped: true, speakerView: true });
    browser = await launchBrowser(url, join(dir, 'profile'));
    const { debugPort, log } = browser;
    const connect = async (filter: (targetUrl: string) => boolean): Promise<Cdp> => {
      const target = await findTarget(debugPort, ({ url: targetUrl }) => filter(targetUrl), log);
      const page = await Cdp.connect(target.webSocketDebuggerUrl!);
      connections.push(page);
      return page;
    };
    const audience = await connect((targetUrl) => targetUrl === url);
    await eventually(() => audience.evaluate<boolean>('Boolean(window.__SLIDE_PLAYER__)'), 'the player starts');
    await audience.key('s', 83);
    const speaker = await connect((targetUrl) => targetUrl.startsWith(`${url}#speaker=`));
    await eventually(() => speaker.evaluate<boolean>(`Boolean(document.querySelector('.speaker-current [data-slide-id="first"]'))`),
      'Speaker View pairs with the presentation');

    await speaker.click('.speaker-grid', 'All slides');
    await speaker.click('.speaker-overview-slide[data-slide="1"]', 'slide 2 in the grid');
    await eventually(() => audience.evaluate<number>('window.__SLIDE_PLAYER__.getCursor().slide'),
      'the jump reaches the presentation', (slide) => slide === 1);
    const lateVisibility = () => audience.evaluate<string>(
      `getComputedStyle(document.querySelector('#root > .stage [data-element-id="late"]')).visibility`,
    );
    // Its timed build plays as it would arriving any other way: not yet, then on time.
    expect(await lateVisibility(), 'the delayed build was applied at once instead of played').toBe('hidden');
    await eventually(lateVisibility, 'the delayed build never played', (visibility) => visibility === 'visible');
  } finally {
    for (const page of connections) page.close();
    await stopBrowser(browser?.process ?? null);
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

it('takes the laser off the presentation when Speaker View closes while pointing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'export-speaker-laser-'));
  const output = join(dir, 'show');
  const url = pathToFileURL(join(output, 'index.html')).href;
  const connections: Cdp[] = [];
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    await mkdir(join(dir, 'deck'));
    const deck = parseDeck({ version: 1, title: 'Laser on close', slides: [{ id: 'only' }] });
    await exportDeck(join(dir, 'deck'), deck, output, undefined, { dropSkipped: true, speakerView: true });
    browser = await launchBrowser(url, join(dir, 'profile'));
    const { debugPort, log } = browser;
    const connect = async (filter: (targetUrl: string) => boolean): Promise<Cdp> => {
      const target = await findTarget(debugPort, ({ url: targetUrl }) => filter(targetUrl), log);
      const page = await Cdp.connect(target.webSocketDebuggerUrl!);
      connections.push(page);
      return page;
    };
    const audience = await connect((targetUrl) => targetUrl === url);
    await eventually(() => audience.evaluate<boolean>('Boolean(window.__SLIDE_PLAYER__)'), 'the player starts');
    await audience.key('s', 83);
    const speaker = await connect((targetUrl) => targetUrl.startsWith(`${url}#speaker=`));
    await eventually(() => speaker.evaluate<boolean>(`Boolean(document.querySelector('.speaker-current .stage'))`),
      'Speaker View pairs with the presentation');
    const dotShown = () => audience.evaluate<boolean>(
      `(() => { const dot = document.querySelector('.laser-pointer'); return Boolean(dot && !dot.hidden); })()`,
    );
    await speaker.hoverWithin('.speaker-current .stage', 0.5, 0.5, 'the current slide');
    await speaker.key('l', 76);
    await eventually(dotShown, 'the laser did not reach the presentation');

    // Escape closes Speaker View with the pointer still on the slide. Key-down
    // alone: the window is gone before a key-up could reach it.
    await speaker.call('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
    }).catch(() => undefined);
    await eventually(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Array<{ url: string }>;
      return targets.every((target) => !target.url.startsWith(`${url}#speaker=`));
    }, 'Escape did not close Speaker View');
    await eventually(async () => !(await dotShown()), 'closing Speaker View left the laser on the presentation');
  } finally {
    for (const page of connections) page.close();
    await stopBrowser(browser?.process ?? null);
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

const ffmpeg = (() => {
  try {
    return createRequire(import.meta.url)('ffmpeg-static') as string;
  } catch {
    return '';
  }
})();

it.skipIf(!ffmpeg)('plays the current slide\'s clip in Speaker View, in step, and a click on it in either window plays or pauses it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'export-speaker-video-'));
  const deckDir = join(dir, 'deck');
  const output = join(dir, 'show');
  const url = pathToFileURL(join(output, 'index.html')).href;
  const connections: Cdp[] = [];
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await promisify(execFile)(ffmpeg, [
      '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24',
      '-t', '20', '-an', '-pix_fmt', 'yuv420p', '-c:v', 'libx264',
      join(deckDir, 'assets', 'clip.mp4'),
    ]);
    const deck = parseDeck({ version: 1, title: 'Speaker video', slides: [
      { id: 'clip', elements: [
        { id: 'video', type: 'video', src: 'assets/clip.mp4', x: 160, y: 90, w: 1600, h: 900, autoplay: true, loop: true, muted: true },
      ] },
      { id: 'after' },
    ] });
    await exportDeck(deckDir, deck, output, undefined, { speakerView: true });
    browser = await launchBrowser(url, join(dir, 'profile'));
    const { debugPort, log } = browser;
    const connect = async (filter: (targetUrl: string) => boolean): Promise<Cdp> => {
      const target = await findTarget(debugPort, ({ url: targetUrl }) => filter(targetUrl), log);
      const page = await Cdp.connect(target.webSocketDebuggerUrl!);
      connections.push(page);
      return page;
    };
    const audience = await connect((targetUrl) => targetUrl === url);
    await eventually(() => audience.evaluate<boolean>('Boolean(window.__SLIDE_PLAYER__)'), 'the player starts');
    await audience.key('s', 83);
    const speaker = await connect((targetUrl) => targetUrl.startsWith(`${url}#speaker=`));

    const clip = (page: Cdp, selector: string) => page.evaluate<{ time: number; paused: boolean } | null>(`(() => {
      const video = document.querySelector(${JSON.stringify(selector)});
      return video && video.readyState >= 2 ? { time: video.currentTime, paused: video.paused } : null;
    })()`);
    const shown = () => clip(audience, '#root > .stage [data-element-id="video"] video');
    const copy = () => clip(speaker, '.speaker-current video[data-speaker-live]');
    /** How far apart the two are, read back to back. */
    const apart = async (): Promise<number> => {
      const [a, b] = [await shown(), await copy()];
      return a && b ? Math.abs(a.time - b.time) : Number.POSITIVE_INFINITY;
    };

    await eventually(copy, 'Speaker View plays the current slide\'s clip', (state) => state !== null && !state.paused && state.time > 1);
    await eventually(apart, 'and keeps it where the presentation\'s is', (gap) => gap < 0.5);
    expect(await speaker.evaluate<boolean>('document.querySelector(".speaker-current video[data-speaker-live]").muted')).toBe(true);
    expect(await speaker.evaluate<string>('document.querySelector(".speaker-current .speaker-video-time").textContent'))
      .toMatch(/^\d:\d\d \/ 0:20$/);
    // The next slide's preview stays a picture.
    expect(await speaker.evaluate<number>('document.querySelectorAll(".speaker-next video[data-speaker-live]").length')).toBe(0);

    await speaker.click('.speaker-current [data-speaker-clip]', 'the clip in Speaker View');
    await eventually(shown, 'the click pauses the presentation\'s clip', (state) => state?.paused === true);
    await eventually(copy, 'and Speaker View\'s with it', (state) => state?.paused === true);
    await eventually(apart, 'both on the same frame', (gap) => gap < 0.1);
    expect(await speaker.evaluate<boolean>(
      'document.querySelector(".speaker-current [data-speaker-clip]").hasAttribute("data-speaker-paused")',
    )).toBe(true);
    // Paused means paused: the presentation's clip does not creep on.
    const held = (await shown())!.time;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await shown())!.time).toBeCloseTo(held, 1);

    await speaker.click('.speaker-current [data-speaker-clip]', 'the clip again');
    await eventually(shown, 'a second click plays it again', (state) => state?.paused === false && state.time > held);
    await eventually(copy, 'in Speaker View too', (state) => state?.paused === false);

    // On the presentation itself, a click on the clip plays or pauses it rather than advancing...
    const slide = () => audience.evaluate<number>('window.__SLIDE_PLAYER__.getCursor().slide');
    const at = (expression: string) => audience.evaluate<{ x: number; y: number }>(`(() => {
      const box = ${expression}.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    const onClip = await at('document.querySelector(\'#root > .stage [data-element-id="video"]\')');
    await audience.clickAt(onClip.x, onClip.y);
    await eventually(shown, 'a click on the presentation\'s clip pauses it', (state) => state?.paused === true);
    await eventually(copy, 'and Speaker View follows', (state) => state?.paused === true);
    await audience.clickAt(onClip.x, onClip.y);
    await eventually(shown, 'a second click plays it again', (state) => state?.paused === false);
    expect(await slide(), 'a click on the clip advanced the show').toBe(0);
    // ...and a click off it still advances.
    const offClip = await audience.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector('#root > .stage').getBoundingClientRect();
      return { x: box.x + 20, y: box.y + 20 };
    })()`);
    await audience.clickAt(offClip.x, offClip.y);
    await eventually(slide, 'a click beside the clip advances', (index) => index === 1);
  } finally {
    for (const page of connections) page.close();
    await stopBrowser(browser?.process ?? null);
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
