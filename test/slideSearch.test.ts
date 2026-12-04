// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { emptyDeck, parseDeck, type Deck } from '../src/shared/deck.js';
import { searchDeck, searchableText } from '../src/shared/slideSearch.js';
import { createDeckWerkButton } from '../src/renderer/editor/aboutDialog.js';
import { showSearchDialog } from '../src/renderer/editor/searchDialog.js';
import { EditorStore } from '../src/renderer/editor/store.js';

function deckWith(slides: Array<{ texts?: string[]; code?: string; notes?: string; skipped?: boolean }>): Deck {
  const base = emptyDeck('Search');
  return parseDeck({
    ...base,
    slides: slides.map((spec, index) => ({
      id: `s${index}`,
      name: '',
      background: { color: null, image: null },
      notes: spec.notes ?? '',
      skipped: spec.skipped,
      timeline: [],
      elements: [
        ...(spec.texts ?? []).map((html, i) => ({
          id: `s${index}-t${i}`, type: 'text', x: 100, y: 100 + i * 200, w: 800, h: 100,
          rot: 0, z: i, opacity: 1, class: ['role-body'], style: {}, html,
        })),
        ...(spec.code ? [{
          id: `s${index}-code`, type: 'code', x: 100, y: 900, w: 800, h: 100,
          rot: 0, z: 9, opacity: 1, code: spec.code, language: 'python',
        }] : []),
      ],
    })),
  });
}

describe('searchDeck', () => {
  const deck = deckWith([
    { texts: ['<h1>Neural Fields</h1>', 'Rendering &amp; reconstruction'] },
    { texts: ['<table><tr><td>Résumé</td><td>pixelSplat</td></tr></table>'] },
    { code: 'def render(field):\n    return field', notes: 'Mention the render loop' },
    { texts: ['Nothing to see'] },
  ]);

  it('finds text in boxes, tables, code and notes, ignoring case and accents', () => {
    expect(searchDeck(deck, 'neural').map((r) => r.slideIndex)).toEqual([0]);
    expect(searchDeck(deck, 'resume').map((r) => r.slideIndex)).toEqual([1]);
    expect(searchDeck(deck, 'résumé pixelsplat').map((r) => r.slideIndex)).toEqual([1]);
    const render = searchDeck(deck, 'RENDER');
    expect(render.map((r) => [r.slideIndex, r.count])).toEqual([[0, 1], [2, 2]]);
    expect(searchDeck(deck, 'loop')[0]).toMatchObject({ slideIndex: 2, source: 'notes' });
  });

  it('returns a snippet around the first match in the original spelling', () => {
    const [hit] = searchDeck(deck, 'resume');
    expect(hit.snippet).toEqual({ before: '', match: 'Résumé', after: ' pixelSplat' });
    expect(searchDeck(deck, '&')[0].snippet.match).toBe('&');
  });

  it('finds nothing for a blank query', () => {
    expect(searchDeck(deck, '   ')).toEqual([]);
  });

  it('keeps block boundaries as spaces', () => {
    expect(searchableText('<p>one</p><p>two</p><br>three&#39;s&nbsp;x')).toBe("one two three's x");
  });
});

describe('search dialog', () => {
  function setup() {
    (window as unknown as { api: unknown }).api = { assetUrl: (src: string) => src };
    document.body.replaceChildren();
    const store = new EditorStore(deckWith([
      { texts: ['Intro'] },
      { texts: ['Gaussian splats'] },
      { texts: ['More about splats'], skipped: true },
    ]), '/tmp/deck');
    return store;
  }

  async function type(input: HTMLInputElement, text: string): Promise<void> {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  it('is in the DeckWerk menu', () => {
    const store = setup();
    const menu = createDeckWerkButton({ onSearch: () => showSearchDialog(store) });
    document.body.append(menu);
    menu.querySelector<HTMLButtonElement>('button')!.click();
    const entry = [...document.querySelectorAll<HTMLElement>('.shape-menu-item')]
      .find((item) => item.textContent?.trim() === 'Search…');
    expect(entry).toBeDefined();
    entry!.click();
    expect(document.querySelector('.search-dialog input')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('.search-dialog .workflow-actions button')!.click();
  });

  it('lists matching slides with previews that collapse, and opens a slide', async () => {
    const store = setup();
    showSearchDialog(store);
    const input = document.querySelector<HTMLInputElement>('.search-dialog input')!;
    expect(document.activeElement).toBe(input);
    await type(input, 'splats');

    const rows = [...document.querySelectorAll('.search-dialog-row')];
    expect(rows.map((row) => row.querySelector('.search-dialog-number')!.textContent)).toEqual(['2', '3']);
    expect(rows[0].querySelector('mark')!.textContent).toBe('splats');
    expect(document.querySelector('.search-dialog-summary')!.textContent).toBe('2 matches on 2 slides');
    const cards = document.querySelectorAll('.search-dialog-card');
    expect(cards).toHaveLength(2);
    expect(cards[1].classList.contains('skipped')).toBe(true);

    const toggle = document.querySelector<HTMLButtonElement>('.search-dialog-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelectorAll('.search-dialog-card')).toHaveLength(0);
    // Still listed while the previews are folded away.
    expect(document.querySelectorAll('.search-dialog-row')).toHaveLength(2);
    toggle.click();
    expect(document.querySelectorAll('.search-dialog-card')).toHaveLength(2);

    (document.querySelectorAll<HTMLButtonElement>('.search-dialog-card')[1]).click();
    expect(store.get().slideIndex).toBe(2);
    expect(document.querySelector('.search-dialog')).toBeNull();
  });

  it('opens the first match on Return and remembers the query', async () => {
    const store = setup();
    showSearchDialog(store);
    const input = document.querySelector<HTMLInputElement>('.search-dialog input')!;
    input.value = 'gaussian';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(store.get().slideIndex).toBe(1);
    expect(document.querySelector('.search-dialog')).toBeNull();

    showSearchDialog(store);
    expect(document.querySelector<HTMLInputElement>('.search-dialog input')!.value).toBe('gaussian');
    document.querySelector('.search-dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('.search-dialog')).toBeNull();
  });

  it('says so when nothing matches', async () => {
    const store = setup();
    showSearchDialog(store);
    const input = document.querySelector<HTMLInputElement>('.search-dialog input')!;
    await type(input, 'zebra');
    expect(document.querySelector('.search-dialog-summary')!.textContent).toBe('No slide contains “zebra”.');
    expect(document.querySelectorAll('.search-dialog-row')).toHaveLength(0);
    expect((document.querySelector('.search-dialog-previews') as HTMLElement).hidden).toBe(true);
  });
});
