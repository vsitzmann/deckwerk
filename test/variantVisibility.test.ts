import { expect, it } from 'vitest';
import { EditorStore } from '../src/renderer/editor/store.js';
import { applyOpsLenient } from '../src/shared/collabApply.js';
import { parseDeck } from '../src/shared/deck.js';
import { diffDecks } from '../src/shared/deckDiff.js';
import { BASE_VARIANT, slidesForVariant } from '../src/shared/deckVariants.js';
import { compareVariantSlides, variantComparisonLabel } from '../src/shared/variantComparison.js';

const RECAP = 'variant-recap';
const FIRST = new Set(['intro']);

function fixture() {
  return parseDeck({
    version: 1,
    slides: [{ id: 'intro', notes: 'Welcome' }, { id: 'appendix' }],
    variants: [{ id: RECAP, name: 'Recap', slideIds: ['intro', 'appendix'] }],
  });
}

it('hides a linked slide in just the alternate order, keeps it editable, and undoes the hide', () => {
  const store = new EditorStore(fixture());
  store.switchVariant(RECAP);
  store.changeSlideVisibility(FIRST, true);
  expect(store.slide?.skipped).toBe(true);
  store.commit((deck) => { deck.slides[0].notes = 'Updated'; });
  const base = slidesForVariant(store.document, BASE_VARIANT);
  const recap = slidesForVariant(store.document, RECAP);
  expect(recap.map(({ id }) => id)).toEqual(['intro', 'appendix']);
  expect(base[0]).toMatchObject({ notes: 'Updated' });
  expect(base[0].skipped).toBeUndefined();
  expect(variantComparisonLabel(compareVariantSlides(base, recap)[0])).toBe('Hidden on right');
  store.undo();
  store.undo();
  expect(store.slide?.skipped).toBeUndefined();
});

it('hides only Base and carries the visibility when starting another variant from Recap', () => {
  const store = new EditorStore(fixture());
  store.changeSlideVisibility(FIRST, true);
  expect(store.slide?.skipped).toBe(true);
  store.switchVariant(RECAP);
  expect(store.slide?.skipped).toBeUndefined();
  store.commit((deck) => { deck.slides[0].notes = 'Still hidden in Base'; });
  expect(store.document.slides[0].skipped).toBe(true);
  store.changeSlideVisibility(new Set(['appendix']), true);
  store.createVariant('Recap copy');
  expect(store.get().deck.slides.map(({ skipped }) => Boolean(skipped))).toEqual([false, true]);
});

it('keeps a peer’s explicit hide when a concurrent Base edit preserves inherited visibility', () => {
  const initial = fixture();
  const base = new EditorStore(initial);
  base.changeSlideVisibility(FIRST, true);
  const recap = new EditorStore(initial);
  recap.switchVariant(RECAP);
  recap.changeSlideVisibility(FIRST, true);

  const baseOps = diffDecks(initial, base.document);
  const recapOps = diffDecks(initial, recap.document);
  for (const [first, second] of [[baseOps, recapOps], [recapOps, baseOps]]) {
    const result = applyOpsLenient(applyOpsLenient(initial, first).deck, second).deck;
    expect(slidesForVariant(result, BASE_VARIANT)[0].skipped).toBe(true);
    expect(slidesForVariant(result, RECAP)[0].skipped).toBe(true);
  }
});
