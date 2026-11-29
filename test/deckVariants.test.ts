import { describe, expect, it } from 'vitest';
import { EditorStore } from '../src/renderer/editor/store.js';
import { applyAgentOperations, validateDeckIntegrity } from '../src/shared/agent.js';
import { applyOpsLenient } from '../src/shared/collabApply.js';
import { emptyDeck, parseDeck, SlideSchema } from '../src/shared/deck.js';
import { diffDecks } from '../src/shared/deckDiff.js';
import { planMerge, resolveMerge } from '../src/shared/deckMerge.js';
import { BASE_VARIANT, slidesForVariant } from '../src/shared/deckVariants.js';
import { deckReferencedAssets } from '../src/shared/mediaIndex.js';

function fixture() {
  return parseDeck({
    ...emptyDeck('Talk'),
    slides: [
      { id: 'intro', notes: 'Introduction', background: { color: null, image: 'assets/intro.png' } },
      { id: 'details', notes: 'Details' },
    ],
    variants: [{ id: 'variant-recap', name: 'Recap', slideIds: ['details', 'intro'] }],
  });
}

const RECAP = 'variant-recap';

describe('presentation variants', () => {
  it('switches locally and edits a shared slide once through either order', () => {
    const original = fixture();
    const store = new EditorStore(original);
    store.switchVariant(RECAP);
    expect(store.slide?.id).toBe('intro');
    expect(store.get().slideIndex).toBe(1);
    expect(store.document).toBe(original);
    expect(store.get().dirty).toBe(false);
    store.commit((deck) => { deck.slides[1].notes = 'Same introduction'; });
    const intro = store.slide;
    store.switchVariant(BASE_VARIANT);
    expect(store.slide).toBe(intro);
    expect(store.slide?.notes).toBe('Same introduction');
    store.undo();
    expect(store.slide?.notes).toBe('Introduction');
  });

  it('detaches and edits an independent slide while keeping the same asset', () => {
    const store = new EditorStore(fixture());
    store.switchVariant(RECAP);
    expect(store.detachVariantSlides()).toBe(1);
    const copy = store.slide!;
    expect(copy.id).not.toBe('intro');
    expect(copy.background.image).toBe('assets/intro.png');
    store.commit((deck) => { deck.slides[1].notes = 'Short introduction'; });
    expect(store.document.slides[0].notes).toBe('Introduction');
    expect(store.document.variantSlides).toHaveLength(1);
    expect(store.slide?.notes).toBe('Short introduction');
    store.undo();
    store.undo();
    expect(slidesForVariant(store.document, RECAP).map(({ id }) => id)).toEqual(['details', 'intro']);
    expect(store.document.variantSlides).toBeUndefined();
    store.redo();
    expect(store.document.variantSlides?.[0].id).toBe(copy.id);
  });

  it('retains shared content during Base deletion and promotes it again when linked back', () => {
    const before = fixture();
    const store = new EditorStore(before);
    store.commit((deck) => { deck.slides.shift(); });
    const removed = store.document;
    expect(removed.slides.map(({ id }) => id)).toEqual(['details']);
    expect(removed.variantSlides).toEqual([before.slides[0]]);
    expect(deckReferencedAssets(removed)).toEqual(new Set(['assets/intro.png', 'theme.css']));
    expect(applyOpsLenient(before, diffDecks(before, removed)).deck).toEqual(removed);
    expect(applyAgentOperations(before, diffDecks(before, removed))).toEqual(removed);
    store.switchVariant(RECAP);
    store.selectSlide(1);
    expect(store.sendSlidesToVariant(BASE_VARIANT, false)).toBe(1);
    expect(store.document.slides.at(-1)?.id).toBe('intro');
    expect(store.document.variantSlides).toBeUndefined();
    expect(applyAgentOperations(removed, diffDecks(removed, store.document))).toEqual(store.document);
  });

  it('preserves both peers’ insertions into the same variant', () => {
    const before = fixture();
    const expected = ['first', 'second'];
    const peers = expected.map((id) => {
      const store = new EditorStore(before);
      store.switchVariant(RECAP);
      store.commit((deck) => { deck.slides.push(SlideSchema.parse({ id })); });
      return diffDecks(before, store.document);
    });
    const state = applyOpsLenient(applyOpsLenient(before, peers[0]).deck, peers[1]).deck;
    expect(new Set(slidesForVariant(state, RECAP).map(({ id }) => id))).toEqual(new Set(['intro', 'details', ...expected]));
    expect(state.variantSlides?.map(({ id }) => id)).toEqual(expected);
    expect(validateDeckIntegrity(state)).toEqual([]);
  });

  it('undoes deletion of a variant and restores the copies that only it used', () => {
    const store = new EditorStore(fixture());
    store.renameVariant(BASE_VARIANT, 'Deutsch');
    store.createVariant('English');
    const variantId = store.activeVariantId;
    store.switchVariant(BASE_VARIANT);
    expect(store.sendSlidesToVariant(variantId, true)).toBe(1);
    const copy = store.document.variantSlides![0];
    expect(copy.background.image).toBe('assets/intro.png');
    expect(copy.id).not.toBe('intro');
    store.removeVariant(variantId);
    expect(store.document.variants?.map(({ id }) => id)).toEqual([RECAP]);
    expect(store.document.variantSlides).toBeUndefined();
    store.undo();
    expect(slidesForVariant(store.document, variantId).at(-1)).toEqual(copy);
    expect(store.document.baseVariantName).toBe('Deutsch');
  });

  it('merges offline edits to variant-only slides and shared slides independently', () => {
    const store = new EditorStore(fixture());
    store.switchVariant(RECAP);
    store.detachVariantSlides();
    const base = store.document;
    const local = structuredClone(base);
    const remote = structuredClone(base);
    local.variantSlides![0].notes = 'Recap correction';
    remote.slides[0].notes = 'Full introduction';
    const plan = planMerge({ base, local, remote });
    expect(plan.conflicts).toBe(0);
    const { deck } = resolveMerge(plan);
    expect(deck.variantSlides?.[0].notes).toBe('Recap correction');
    expect(deck.slides[0].notes).toBe('Full introduction');
    expect(deck.variants).toEqual(base.variants);
  });
});
