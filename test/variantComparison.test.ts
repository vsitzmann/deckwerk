import { expect, it } from 'vitest';
import { EditorStore } from '../src/renderer/editor/store.js';
import { parseDeck } from '../src/shared/deck.js';
import { slidesForVariant } from '../src/shared/deckVariants.js';
import { compareVariantSlides } from '../src/shared/variantComparison.js';

it('matches detached copies through changes and copies an object with its build without modifying the original', () => {
  const deck = parseDeck({
    version: 1,
    slides: [{
      id: 'intro',
      elements: [{ id: 'title', type: 'text', x: 10, y: 10, w: 100, h: 50, html: 'Introduction' }],
      timeline: [{ id: 'build', trigger: { on: 'click' }, action: { type: 'appear', target: 'title' } }],
    }, { id: 'details' }],
    variants: [{ id: 'variant-recap', name: 'Recap', slideIds: ['details', 'intro'] }],
  });
  const store = new EditorStore(deck);
  store.switchVariant('variant-recap');
  store.detachVariantSlides();
  const copyId = store.slide!.id;
  const rows = () => compareVariantSlides(store.document.slides, slidesForVariant(store.document, 'variant-recap'));
  expect(rows()[0]).toMatchObject({ changed: false, moved: true, right: { slide: { id: copyId } } });

  expect(store.copyVariantObject('intro', 'title', copyId)).toBe(true);
  expect(rows()[0].changed).toBe(true);
  expect(store.slide?.elements).toHaveLength(2);
  expect(store.slide?.timeline[1].action.target).toBe(store.slide?.elements[1].id);
  expect(store.document.slides[0].elements).toHaveLength(1);
  store.undo();
  expect(rows()[0].changed).toBe(false);
});
