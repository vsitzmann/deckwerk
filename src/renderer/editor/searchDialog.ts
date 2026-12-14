import { searchDeck, type SlideSearchResult } from '@shared/slideSearch.js';
import { releasePreviewVideos } from '../player/previewPoster.js';
import { previewSurface } from './slideRail.js';
import type { EditorStore } from './store.js';

const SEARCH_DIALOG_ID = 'deckwerk-search';
/** A preview's width in CSS pixels; its height follows the deck's aspect. */
const THUMB_W = 176;
/** Previews drawn at most: each is a whole slide's DOM. */
const MAX_THUMBS = 60;

/** Kept between openings: search again where you left off. */
let lastQuery = '';
let previewsOpen = true;

/**
 * Search… from the DeckWerk menu: a text field over the deck's words (text,
 * tables, code, notes; case and accents ignored), the matching slides as a
 * list of snippets, and below it a collapsible grid of the matching slides'
 * previews. Clicking a match or a preview opens that slide; Return opens the
 * first one; Escape or a click on the backdrop closes.
 */
export function showSearchDialog(store: EditorStore): void {
  const existing = document.getElementById(SEARCH_DIALOG_ID);
  if (existing) {
    existing.querySelector<HTMLInputElement>('input')?.select();
    return;
  }
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const overlay = document.createElement('div');
  overlay.id = SEARCH_DIALOG_ID;
  overlay.className = 'workflow-overlay search-overlay';
  const dialog = document.createElement('section');
  dialog.className = 'workflow-dialog search-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'deckwerk-search-title');

  const title = document.createElement('h2');
  title.id = 'deckwerk-search-title';
  title.textContent = 'Search';

  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'search-dialog-input';
  input.placeholder = 'Find text on slides and in speaker notes';
  input.setAttribute('aria-label', 'Search text');
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = lastQuery;

  const summary = document.createElement('p');
  summary.className = 'search-dialog-summary';
  summary.setAttribute('aria-live', 'polite');

  const list = document.createElement('ol');
  list.className = 'search-dialog-list';

  const previewSection = document.createElement('div');
  previewSection.className = 'search-dialog-previews';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'search-dialog-toggle';
  const grid = document.createElement('div');
  grid.className = 'search-dialog-grid';
  previewSection.append(toggle, grid);

  const actions = document.createElement('div');
  actions.className = 'workflow-actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  actions.append(close);

  dialog.append(title, input, summary, list, previewSection, actions);
  overlay.append(dialog);

  let results: SlideSearchResult[] = [];
  let drawnDeck = store.get().deck;
  let finished = false;

  const open = (slideIndex: number): void => {
    dismiss();
    store.selectSlide(slideIndex);
  };

  const drawToggle = (): void => {
    const n = results.length;
    toggle.setAttribute('aria-expanded', String(previewsOpen));
    toggle.innerHTML = '<svg class="search-dialog-chevron" viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">'
      + '<path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" '
      + 'stroke-linecap="round" stroke-linejoin="round"/></svg>';
    toggle.append(`${previewsOpen ? 'Hide' : 'Show'} slide previews${n ? ` (${n})` : ''}`);
    previewSection.classList.toggle('collapsed', !previewsOpen);
    previewSection.hidden = n === 0;
  };

  const drawPreviews = (): void => {
    releasePreviewVideos(grid);
    if (!previewsOpen || results.length === 0) {
      grid.replaceChildren();
      return;
    }
    const { deck, slideIndex: current } = store.get();
    const scale = THUMB_W / deck.canvas.w;
    const cards = results.slice(0, MAX_THUMBS).map((result) => {
      const slide = deck.slides[result.slideIndex];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'light-table-card search-dialog-card';
      card.classList.toggle('active', result.slideIndex === current);
      card.classList.toggle('skipped', slide.skipped === true);
      card.title = `Open slide ${result.slideIndex + 1}`;
      const frame = document.createElement('span');
      frame.className = 'light-table-thumb';
      frame.style.width = `${THUMB_W}px`;
      frame.style.height = `${Math.round(deck.canvas.h * scale)}px`;
      const surface = previewSurface(slide, deck.canvas);
      surface.style.transform = `scale(${scale})`;
      surface.style.transformOrigin = '0 0';
      frame.append(surface);
      const label = document.createElement('span');
      label.className = 'light-table-label';
      label.textContent = slide.skipped ? `${result.slideIndex + 1} · hidden` : String(result.slideIndex + 1);
      card.append(frame, label);
      card.addEventListener('click', () => open(result.slideIndex));
      return card;
    });
    grid.replaceChildren(...cards);
    if (results.length > MAX_THUMBS) {
      const more = document.createElement('p');
      more.className = 'insp-hint search-dialog-more';
      more.textContent = `Showing the first ${MAX_THUMBS} of ${results.length} slides.`;
      grid.append(more);
    }
  };

  const drawList = (): void => {
    list.replaceChildren(...results.map((result) => {
      const item = document.createElement('li');
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'search-dialog-row';
      const number = document.createElement('span');
      number.className = 'search-dialog-number';
      number.textContent = String(result.slideIndex + 1);
      const text = document.createElement('span');
      text.className = 'search-dialog-snippet';
      const mark = document.createElement('mark');
      mark.textContent = result.snippet.match;
      text.append(result.snippet.before, mark, result.snippet.after);
      row.append(number, text);
      const meta: string[] = [];
      if (result.source === 'notes') meta.push('notes');
      if (result.count > 1) meta.push(`${result.count}×`);
      if (meta.length) {
        const where = document.createElement('span');
        where.className = 'search-dialog-meta';
        where.textContent = meta.join(' · ');
        row.append(where);
      }
      row.addEventListener('click', () => open(result.slideIndex));
      item.append(row);
      return item;
    }));
  };

  const run = (): void => {
    lastQuery = input.value;
    drawnDeck = store.get().deck;
    results = searchDeck(drawnDeck, input.value);
    const query = input.value.trim();
    if (!query) summary.textContent = 'Type to search every slide and its speaker notes.';
    else if (results.length === 0) summary.textContent = `No slide contains “${query}”.`;
    else {
      const total = results.reduce((sum, result) => sum + result.count, 0);
      summary.textContent = `${total} match${total === 1 ? '' : 'es'} on ${results.length} slide${results.length === 1 ? '' : 's'}`;
    }
    drawList();
    drawToggle();
    drawPreviews();
  };

  let pending = 0;
  input.addEventListener('input', () => {
    window.clearTimeout(pending);
    pending = window.setTimeout(run, 120);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    window.clearTimeout(pending);
    run();
    if (results[0]) open(results[0].slideIndex);
  });
  toggle.addEventListener('click', () => {
    previewsOpen = !previewsOpen;
    drawToggle();
    drawPreviews();
  });
  // Someone else's edit, or an agent's, while the dialog is open.
  const unsubscribe = store.subscribe(() => {
    if (store.get().deck !== drawnDeck) run();
  });

  function dismiss(): void {
    if (finished) return;
    finished = true;
    window.clearTimeout(pending);
    unsubscribe();
    releasePreviewVideos(grid);
    overlay.remove();
    previousFocus?.focus();
  }
  close.addEventListener('click', dismiss);
  overlay.addEventListener('pointerdown', (event) => {
    if (event.target === overlay) dismiss();
  });
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  });

  document.body.append(overlay);
  run();
  input.focus();
  input.select();
}
