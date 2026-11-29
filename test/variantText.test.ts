import { expect, it } from 'vitest';
import { EditorStore } from '../src/renderer/editor/store.js';
import { applyOpsLenient } from '../src/shared/collabApply.js';
import { parseDeck } from '../src/shared/deck.js';
import { diffDecks } from '../src/shared/deckDiff.js';
import { planMerge, resolveMerge } from '../src/shared/deckMerge.js';
import { BASE_VARIANT, slidesForVariant } from '../src/shared/deckVariants.js';

const ENGLISH = 'variant-en';

function fixture() {
  return parseDeck({
    version: 1,
    slides: [{
      id: 'start',
      elements: ['title', 'subtitle'].map((id) =>
        ({ id, type: 'text', x: 20, y: 20, h: 30, w: 100, html: id, autoSize: true })),
    }, { id: 'end' }],
    variants: [{ id: ENGLISH, name: 'English', slideIds: ['start', 'end'] }],
  });
}

function editText(store: EditorStore, html: string, at = 0, fittedWidth?: number): void {
  store.commit((deck) => {
    const target = deck.slides[0].elements[at];
    if (target.type !== 'text') throw new Error('expected text');
    target.html = html;
    if (fittedWidth !== undefined) target.w = fittedWidth;
  });
}

it('keeps translation text and its fit local while common layout and text continue to update', () => {
  const store = new EditorStore(fixture());
  store.switchVariant(ENGLISH);
  editText(store, 'Translation', 0, 140);
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation', w: 140 });
  expect(store.document.slides[0].elements[0]).toMatchObject({ html: 'title', w: 100 });
  store.switchVariant(BASE_VARIANT);
  editText(store, 'New common text', 0, 110);
  store.commit((deck) => { deck.slides[0].elements[0].x += 12; });
  store.switchVariant(ENGLISH);
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation', w: 150, x: 32 });
  store.setSharedTextEditing(true);
  expect(store.slide?.elements[0]).toMatchObject({ html: 'New common text', w: 110 });
  editText(store, 'Shared revision');
  store.selectSlide(1);
  store.selectSlide(0);
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation' });
  store.resetVariantText(['title']);
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Shared revision', x: 32 });
  store.undo();
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation' });
  store.detachVariantSlides();
  expect(store.document.variants?.[0].textOverrides).toBeUndefined();
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation' });
});

it('carries local text when starting a variant from another variant', () => {
  const store = new EditorStore(fixture());
  store.switchVariant(ENGLISH);
  editText(store, 'Translation');
  store.createVariant('English recap');
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation' });
  editText(store, 'Short translation');
  expect(slidesForVariant(store.document, ENGLISH)[0].elements[0]).toMatchObject({ html: 'Translation' });
});

it('merges independent local text edits during live and offline collaboration', () => {
  const base = fixture();
  const [local, remote] = [0, 1].map((index) => {
    const store = new EditorStore(base);
    store.switchVariant(ENGLISH);
    editText(store, `Translation ${index}`, index);
    return store.document;
  });
  const live = applyOpsLenient(applyOpsLenient(base, diffDecks(base, local)).deck, diffDecks(base, remote)).deck;
  const offline = resolveMerge(planMerge({ base, local, remote })).deck;
  for (const deck of [live, offline]) {
    expect(slidesForVariant(deck, ENGLISH)[0].elements).toMatchObject([{ html: 'Translation 0' }, { html: 'Translation 1' }]);
    expect(deck.slides[0].elements).toMatchObject([{ html: 'title' }, { html: 'subtitle' }]);
  }
});

it('shares the common slide when linking a translated alternate-only slide back to Base', () => {
  const store = new EditorStore(fixture());
  store.switchVariant(ENGLISH);
  editText(store, 'Translation');
  store.switchVariant(BASE_VARIANT);
  store.commit((deck) => { deck.slides.shift(); });
  store.switchVariant(ENGLISH);
  store.selectSlide(0);
  expect(store.sendSlidesToVariant(BASE_VARIANT, false)).toBe(1);
  expect(store.document.slides.at(-1)?.elements[0]).toMatchObject({ html: 'title' });
  expect(store.slide?.elements[0]).toMatchObject({ html: 'Translation' });
});
