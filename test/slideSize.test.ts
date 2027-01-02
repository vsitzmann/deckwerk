// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CssEditor } from '../src/renderer/editor/cssEditor.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { applySlideLayout } from '../src/renderer/editor/slideLayouts.js';
import { createThemePanel } from '../src/renderer/editor/themePanel.js';
import { emptyDeck, type Deck, type SlideElement } from '../src/shared/deck.js';
import { diffDecks } from '../src/shared/deckDiff.js';
import { defaultLayoutMasters } from '../src/shared/layoutMasters.js';
import {
  SLIDE_EDGE_MAX,
  SLIDE_EDGE_MIN,
  SLIDE_SIZES,
  clampSlideEdge,
  describeSlideSize,
  resizeDeck,
  scaleLayoutMasters,
  slideSizeOf,
} from '../src/shared/slideSize.js';

const placed = (elements: SlideElement[]) => elements.map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
const inside = (element: SlideElement, canvas: { w: number; h: number }) => (
  element.x >= 0 && element.y >= 0 && element.x + element.w <= canvas.w && element.y + element.h <= canvas.h
);

/** A deck with one hand-placed slide, as a deck made at 16:9 looks. */
function deckWithContent(): Deck {
  const deck = emptyDeck('Slide size');
  deck.slides[0].elements = [{
    id: 'kept', type: 'text', x: 1500, y: 900, w: 400, h: 120, rot: 0, z: 1, opacity: 1,
    class: ['role-body'], style: {}, html: 'Placed by hand', align: 'left', valign: 'top',
  } as SlideElement];
  return deck;
}

describe('slide sizes', () => {
  it('offers the common shapes with the long edge at 1920 px, each once', () => {
    expect(SLIDE_SIZES[0]).toMatchObject({ id: 'wide', w: 1920, h: 1080 });
    for (const size of SLIDE_SIZES) expect(Math.max(size.w, size.h)).toBe(1920);
    expect(new Set(SLIDE_SIZES.map((size) => `${size.w}x${size.h}`)).size).toBe(SLIDE_SIZES.length);
    // Paper keeps its proportion to the pixel: A4 is 1 : √2, Letter 8.5 : 11.
    const a4 = slideSizeOf({ w: 1358, h: 1920 })!;
    expect(a4.id).toBe('a4-portrait');
    expect(Math.abs(a4.h / a4.w - Math.SQRT2)).toBeLessThan(0.001);
    const letter = slideSizeOf({ w: 1920, h: 1484 })!;
    expect(Math.abs(letter.w / letter.h - 11 / 8.5)).toBeLessThan(0.001);
  });

  it('names a canvas, and keeps a custom edge whole and in range', () => {
    expect(slideSizeOf({ w: 1920, h: 1080 })?.id).toBe('wide');
    expect(slideSizeOf({ w: 1000, h: 1000 })).toBeNull();
    expect(describeSlideSize({ w: 1358, h: 1920 })).toBe('A4 portrait');
    expect(describeSlideSize({ w: 1000, h: 1000 })).toBe('1000 × 1000');
    expect(clampSlideEdge(1234.6)).toBe(1235);
    expect(clampSlideEdge(5)).toBe(SLIDE_EDGE_MIN);
    expect(clampSlideEdge(1e6)).toBe(SLIDE_EDGE_MAX);
    expect(clampSlideEdge(Number.NaN)).toBe(SLIDE_EDGE_MIN);
  });

  it('carries layout masters to a new shape in proportion, and back', () => {
    const masters = defaultLayoutMasters();
    const from = { w: 1920, h: 1080 };
    const to = { w: 1358, h: 1920 };
    const scaled = scaleLayoutMasters(masters, from, to);
    const title = scaled.standard.elements.find((element) => element.id.endsWith('title'))!;
    const original = masters.standard.elements.find((element) => element.id === title.id)!;
    expect(title.x).toBe(Math.round(original.x * to.w / from.w));
    expect(title.w).toBe(Math.round(original.w * to.w / from.w));
    expect(title.y).toBe(Math.round(original.y * to.h / from.h));
    expect(title.h).toBe(Math.round(original.h * to.h / from.h));
    for (const layout of ['freeform', 'standard', 'title'] as const) {
      for (const element of scaled[layout].elements) expect(inside(element, to)).toBe(true);
    }
    // Everything else a master says about its objects is left alone.
    expect(title.class).toEqual(original.class);
    expect(title.style).toEqual(original.style);
    expect(title.type === 'text' && original.type === 'text' && title.layoutPlaceholder)
      .toBe(original.type === 'text' && original.layoutPlaceholder);
    // The input is not touched, and a round trip lands within rounding.
    expect(masters).toEqual(defaultLayoutMasters());
    const back = scaleLayoutMasters(scaled, to, from);
    for (const layout of ['freeform', 'standard', 'title'] as const) {
      back[layout].elements.forEach((element, index) => {
        const was = masters[layout].elements[index];
        for (const key of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(element[key] - was[key])).toBeLessThanOrEqual(2);
      });
    }
  });

  it('resizes the deck and its masters, and leaves every existing slide exactly as it was', () => {
    const deck = deckWithContent();
    const slidesBefore = structuredClone(deck.slides);
    resizeDeck(deck, { w: 1358, h: 1920 });
    expect(deck.canvas).toEqual({ w: 1358, h: 1920 });
    expect(deck.slides).toEqual(slidesBefore);
    // A deck on the built-in masters gets its own, carried from 1920×1080.
    expect(deck.layoutMasters).toEqual(scaleLayoutMasters(defaultLayoutMasters(), { w: 1920, h: 1080 }, deck.canvas));

    // A slide made afterwards on a layout fills the new shape.
    const added = structuredClone(emptyDeck('New').slides[0]);
    applySlideLayout(added, 'standard', deck.layoutMasters);
    expect(added.elements.length).toBeGreaterThan(0);
    for (const element of added.elements) expect(inside(element, deck.canvas)).toBe(true);

    // A deck already on masters of its own carries those from its canvas.
    resizeDeck(deck, { w: 1920, h: 1358 });
    expect(deck.slides).toEqual(slidesBefore);
    for (const element of deck.layoutMasters!.standard.elements) expect(inside(element, deck.canvas)).toBe(true);
  });

  it('travels to agents and collaborators as one deck update', () => {
    const before = deckWithContent();
    const after = structuredClone(before);
    resizeDeck(after, { w: 1920, h: 1440 });
    const operations = diffDecks(before, after);
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ op: 'updateDeck', canvas: { w: 1920, h: 1440 } });
    expect(operations[0]).toHaveProperty('layoutMasters');
  });
});

describe('Design tab: Slide size', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    } });
  });

  function mount(deck: Deck) {
    const store = new EditorStore(deck, '/tmp/slide-size');
    const save = vi.fn();
    const setStatusMessage = vi.fn();
    const panel = createThemePanel({
      store, cssEditor: { getValue: () => '', setValue: vi.fn() } as unknown as CssEditor,
      save, saveThemeCss: vi.fn(), setStatusMessage,
    });
    document.body.appendChild(panel.element);
    const select = panel.element.querySelector<HTMLSelectElement>('[data-control="slide-size"]')!;
    const custom = panel.element.querySelector<HTMLElement>('.slide-size-custom')!;
    const field = (control: string) => panel.element.querySelector<HTMLInputElement>(`[data-control="${control}"] input`)!;
    return { store, save, setStatusMessage, panel, select, custom, field };
  }

  it('sits between Apply theme and Layouts, showing the deck\'s size', () => {
    const { panel, select, custom } = mount(deckWithContent());
    const headings = [...panel.element.querySelectorAll('.insp-subtitle')].map((heading) => heading.textContent);
    expect(headings.indexOf('Slide size')).toBe(headings.indexOf('Layouts') - 1);
    expect(select.value).toBe('wide');
    expect(custom.hidden).toBe(true);
  });

  it('changes the size as one undoable step that leaves existing slides and moves nothing', () => {
    const { store, save, setStatusMessage, select, panel } = mount(deckWithContent());
    const before = structuredClone(store.get().deck);
    select.value = 'a4-portrait';
    select.dispatchEvent(new Event('change'));

    const after = store.get().deck;
    expect(after.canvas).toEqual({ w: 1358, h: 1920 });
    expect(placed(after.slides[0].elements)).toEqual(placed(before.slides[0].elements));
    expect(after.slides).toEqual(before.slides);
    expect(after.layoutMasters).not.toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    expect(setStatusMessage).toHaveBeenCalledWith(expect.stringContaining('A4 portrait'));
    // The master tiles take the new shape.
    const tile = panel.element.querySelector<HTMLElement>('.design-masters .design-preview-frame')!;
    expect(tile.style.getPropertyValue('--design-preview-aspect')).toBe('1358 / 1920');
    expect(tile.style.getPropertyValue('--design-canvas-w')).toBe('1358');

    store.undo();
    expect(store.get().deck).toEqual(before);
    expect(select.value).toBe('wide');
    store.redo();
    expect(store.get().deck.canvas).toEqual({ w: 1358, h: 1920 });
    expect(select.value).toBe('a4-portrait');
  });

  it('applies a custom width and height together, clamped, as one step', () => {
    const { store, select, custom, field, panel } = mount(deckWithContent());
    select.value = 'custom';
    select.dispatchEvent(new Event('change'));
    expect(custom.hidden).toBe(false);
    expect(store.get().deck.canvas).toEqual({ w: 1920, h: 1080 });
    field('slide-width').value = '1000';
    field('slide-height').value = '99999';
    panel.element.querySelector<HTMLButtonElement>('[data-control="slide-size-apply"]')!.click();
    expect(store.get().deck.canvas).toEqual({ w: 1000, h: SLIDE_EDGE_MAX });
    expect(select.value).toBe('custom');
    expect(select.selectedOptions[0].textContent).toContain(`1000 × ${SLIDE_EDGE_MAX}`);
    store.undo();
    expect(store.get().deck.canvas).toEqual({ w: 1920, h: 1080 });
  });

  it('follows a size set elsewhere (an agent, a collaborator, a deck opened)', () => {
    const { store, select, custom, field, panel } = mount(deckWithContent());
    store.commit((deck) => resizeDeck(deck, { w: 1920, h: 1440 }), { label: 'Agent' });
    expect(select.value).toBe('standard-4-3');
    store.commit((deck) => resizeDeck(deck, { w: 800, h: 600 }), { label: 'Agent' });
    expect(select.value).toBe('custom');
    expect(custom.hidden).toBe(false);
    expect(field('slide-width').value).toBe('800');
    store.undo();
    store.undo();
    expect(select.value).toBe('wide');
    expect(custom.hidden).toBe(true);
    expect(panel.element.querySelector('[data-control="slide-size"]')).toBe(select);
  });
});
