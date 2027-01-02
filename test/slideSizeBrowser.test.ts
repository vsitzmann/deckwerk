import { afterEach, describe, expect, it } from 'vitest';
import { emptyDeck, parseDeck, type Deck, type SlideElement } from '../src/shared/deck.js';
import { electronBinary, eventually } from './support/browserSession.js';
import { launchWebEditor, type WebEditorSession } from './support/webEditorSession.js';

/**
 * Choosing a slide size in the Design tab, in the production browser client
 * served by the real collaboration server.
 *
 * The size is picked from the menu by keyboard type-ahead (the one route a
 * native `<select>` really takes from a keyboard), a new slide is inserted with
 * Return in the slide picker, and the size is undone with the shortcut. What
 * counts is read from the server's copy of the deck -- what every peer,
 * Present, and both exports see -- and from the laid-out canvas and picker.
 *
 * The promise under test: the canvas takes the new shape, new slides on a
 * layout are made for it, and nothing already on a slide moves.
 */

const SIZE_MENU = '#themePanel [data-control="slide-size"]';
const DESIGN_TAB = '#side-tabs button[data-panel="themePanel"]';
const CANVAS_SLIDE = '#canvas .slide-layer > .slide';
const SLOW = 40_000;
const A4_PORTRAIT = { w: 1358, h: 1920 };
const A4_LANDSCAPE = { w: 1920, h: 1358 };

let session: WebEditorSession | null = null;

afterEach(async () => {
  await session?.close();
  session = null;
});

const sameCanvas = (deck: Deck, size: { w: number; h: number }) => deck.canvas.w === size.w && deck.canvas.h === size.h;
const inside = (element: SlideElement, canvas: { w: number; h: number }) => (
  element.x >= 0 && element.y >= 0 && element.x + element.w <= canvas.w && element.y + element.h <= canvas.h
);

describe.skipIf(!electronBinary)('slide size from the Design tab (web client)', () => {
  it('reshapes the canvas and new slides, leaves existing slides, and undoes', {
    retry: 2,
    timeout: 120_000,
  }, async () => {
    // A 16:9 deck with an object placed by hand near the bottom-right corner:
    // it ends up beyond the right edge of a portrait page, and must stay put.
    const base = emptyDeck('Slide size');
    const deck: Deck = parseDeck({
      ...base,
      slides: [
        {
          ...base.slides[0],
          id: 's1',
          name: 'First',
          elements: [{
            id: 'placed', type: 'text', x: 1500, y: 900, w: 400, h: 120, rot: 0, z: 1,
            opacity: 1, class: ['role-body'], style: {}, html: 'Placed by hand',
            align: 'left', valign: 'top',
          }],
        },
        { ...base.slides[0], id: 's2', name: 'Second' },
      ],
    });

    session = await launchWebEditor([{ id: 'slide-size', deck }], {
      tmpPrefix: 'deckwerk-web-slide-size-',
      readyWhen: `document.querySelector(${JSON.stringify(CANVAS_SLIDE)})
        && document.querySelector('#rail .rail-item[data-slide-id="s2"]')?.getBoundingClientRect().width > 0`,
    });
    const { cdp, fetchDeck } = session;
    const original = await fetchDeck();
    expect(original.canvas).toEqual({ w: 1920, h: 1080 });
    expect(original.layoutMasters).toBeNull();

    // 1. Open the Design tab; the menu shows the deck's 16:9.
    await cdp.click(DESIGN_TAB, 'Design tab');
    await eventually(
      () => cdp.evaluate<string>(`document.querySelector(${JSON.stringify(SIZE_MENU)})?.value ?? ''`),
      'the Design tab did not show the slide size',
      (value) => value === 'wide',
    );

    // 2. Type-ahead "a" walks A4 landscape, then A4 portrait: two real
    //    changes, two undo steps.
    const walk = await cdp.chooseByKeys(SIZE_MENU, 'a4-portrait', 'Slide size menu');
    expect(walk).toEqual(['a4-landscape', 'a4-portrait']);
    const portrait = await eventually(
      () => fetchDeck(),
      'A4 portrait did not reach the server deck',
      (saved) => sameCanvas(saved, A4_PORTRAIT),
      SLOW,
    );
    // Only the canvas changed. Existing slides and saved layouts stay put.
    expect(portrait.slides).toEqual(original.slides);
    expect(portrait.layoutMasters).toBeNull();
    // The canvas and the picker draw the new shape.
    const drawn = await eventually(
      () => cdp.evaluate<{ w: number; h: number; aspect: string }>(`(() => {
        const slide = document.querySelector(${JSON.stringify(CANVAS_SLIDE)});
        const thumb = document.querySelector('#rail .rail-item[data-slide-id="s1"] [style*="--rail-thumb-aspect"]')
          ?? document.querySelector('#rail [style*="--rail-thumb-aspect"]');
        return {
          w: slide.offsetWidth,
          h: slide.offsetHeight,
          aspect: thumb ? thumb.style.getPropertyValue('--rail-thumb-aspect').trim() : '',
        };
      })()`),
      'the canvas did not take the A4 portrait shape',
      (size) => size.w === A4_PORTRAIT.w && size.h === A4_PORTRAIT.h,
    );
    expect(drawn.aspect).toBe(`${A4_PORTRAIT.w} / ${A4_PORTRAIT.h}`);

    // 3. A slide inserted with Return is laid out for the portrait page.
    await cdp.click('#rail .rail-item[data-slide-id="s1"]', 'first slide in the picker');
    await eventually(
      () => cdp.evaluate<boolean>(`(() => {
        const row = document.querySelector('#rail .rail-item[data-slide-id="s1"]');
        return Boolean(row && row.classList.contains('active')
          && document.getElementById('rail').contains(document.activeElement));
      })()`),
      'clicking a slide did not select it and hand the rail focus',
    );
    await cdp.key('Enter', 13);
    const withNew = await eventually(
      () => fetchDeck(),
      'Return did not insert a slide after the selected one',
      (saved) => saved.slides.length === 3 && saved.slides[0].id === 's1' && saved.slides[2].id === 's2',
      SLOW,
    );
    const added = withNew.slides[1];
    const title = added.elements.find((element) => element.type === 'text' && element.class.includes('role-title'));
    const body = added.elements.find((element) => element.type === 'text' && element.class.includes('role-body'));
    expect(title, 'the standard layout gives the new slide a title').toBeTruthy();
    expect(body, 'the standard layout gives the new slide a body').toBeTruthy();
    for (const element of added.elements) expect(inside(element, A4_PORTRAIT), element.id).toBe(true);
    // Narrower than the 16:9 master's 1680, taller than its 700.
    expect(title!.w).toBeLessThan(1680);
    expect(body!.h).toBeGreaterThan(700);
    expect(withNew.slides[0]).toEqual(original.slides[0]);

    // 4. Undo, one step at a time: the new slide, then A4 portrait, then A4
    //    landscape, back to the deck as it was.
    const undo = () => cdp.chord('z', 'KeyZ', 90, process.platform === 'darwin' ? 4 : 2);
    await undo();
    await eventually(() => fetchDeck(), 'undo did not remove the new slide',
      (saved) => saved.slides.length === 2, SLOW);
    await undo();
    await eventually(() => fetchDeck(), 'undo did not return to A4 landscape',
      (saved) => sameCanvas(saved, A4_LANDSCAPE), SLOW);
    await undo();
    const restored = await eventually(() => fetchDeck(), 'undo did not return to 16:9',
      (saved) => sameCanvas(saved, { w: 1920, h: 1080 }), SLOW);
    expect(restored.layoutMasters).toBeNull();
    expect(restored.slides).toEqual(original.slides);
    await eventually(
      () => cdp.evaluate<string>(`document.querySelector(${JSON.stringify(SIZE_MENU)})?.value ?? ''`),
      'the menu did not follow the undo',
      (value) => value === 'wide',
    );

    // 5. A custom size only lands on Apply, with both dimensions in one undo step.
    await cdp.choose(SIZE_MENU, 'custom');
    await cdp.typeInto('[data-control="slide-width"] input', '1080', 'Custom width');
    await cdp.typeInto('[data-control="slide-height"] input', '1920', 'Custom height');
    expect((await fetchDeck()).canvas).toEqual(original.canvas);
    await cdp.click('[data-control="slide-size-apply"]');
    const custom = await eventually(() => fetchDeck(), 'custom size did not reach the server',
      (saved) => sameCanvas(saved, { w: 1080, h: 1920 }), SLOW);
    expect(custom.slides).toEqual(original.slides);
    expect(custom.layoutMasters).toEqual(original.layoutMasters);
    await undo();
    await eventually(() => fetchDeck(), 'undo did not restore both dimensions',
      (saved) => sameCanvas(saved, original.canvas), SLOW);
  });
});
