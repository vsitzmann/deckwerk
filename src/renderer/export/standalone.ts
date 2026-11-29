import '../player/player.css';
import './standalone.css';
import { parseDeckForPlayback, type DeckVariant } from '@shared/deck.js';
import { bindPresentKeys } from '../player/keys.js';
import { Player } from '../player/player.js';
import { eventOnInteractiveWeb, slideLinkFromEvent } from '../player/links.js';

/**
 * Entry point for the exported standalone bundle.
 *
 * This is built separately as a self-contained IIFE so an exported deck is a
 * plain folder that opens in any browser with no app, no server and no build
 * step — which is also the safest way to present on a machine you don't control.
 *
 * The deck itself is injected as `window.__DECK__` by the generated index.html,
 * so the page needs no fetch and works straight off `file://`.
 */

declare global {
  interface Window {
    __DECK__?: unknown;
    __DECK_VARIANTS__?: DeckVariant[];
    /** Test/diagnostic handle for rendering an exact slide build state. */
    __SLIDE_PLAYER__?: Player;
  }
}

function boot(): void {
  const root = document.getElementById('root');
  if (!root) throw new Error('missing #root');
  if (!window.__DECK__) {
    root.textContent = 'No deck data found in this export.';
    return;
  }

  // What this player cannot read is left out, named in the console; a deck
  // it cannot read at all says so on screen instead of going black.
  let parsed: ReturnType<typeof parseDeckForPlayback>;
  try {
    parsed = parseDeckForPlayback(window.__DECK__);
  } catch (error) {
    root.textContent = `This deck cannot be shown: ${error instanceof Error ? error.message : String(error)}`;
    root.style.cssText += ';color:#eee;font:16px/1.5 system-ui,sans-serif;padding:24px;white-space:pre-wrap';
    throw error;
  }
  const { deck, dropped } = parsed;
  const variants = window.__DECK_VARIANTS__ ?? [];
  const slidesById = new Map(deck.slides.map((slide) => [slide.id, slide]));
  const variantDeck = (variant: DeckVariant) => ({
    ...deck,
    slides: variant.slideIds.flatMap((id) => slidesById.get(id) ?? []),
  });
  let currentDeck = variants.length > 1 ? variantDeck(variants[0]) : deck;
  for (const what of dropped) console.warn(`Left out what this player cannot read: ${what}`);
  const player = new Player({
    deck: currentDeck,
    container: root,
    // Assets sit next to index.html, so their deck-relative paths already work.
    resolveSrc: (src) => src,
  });
  window.__SLIDE_PLAYER__ = player;

  bindPresentKeys(window, player);

  if (variants.length > 1) {
    const field = document.createElement('label');
    field.className = 'export-variant-control';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Presentation variant');
    for (const variant of variants) {
      const option = document.createElement('option');
      option.value = variant.id;
      option.textContent = variant.name;
      select.append(option);
    }
    select.addEventListener('change', () => {
      const variant = variants.find(({ id }) => id === select.value);
      if (!variant) return;
      const cursor = player.getCursor();
      const currentId = currentDeck.slides[cursor.slide]?.id;
      currentDeck = variantDeck(variant);
      const match = currentDeck.slides.findIndex((slide) => slide.id === currentId);
      player.setDeck(currentDeck, match < 0 ? { slide: cursor.slide, step: 0 } : { ...cursor, slide: match });
    });
    field.append(select);
    document.body.append(field);
  }

  // Deep-linking for humans and agents alike: index.html#7 opens slide 7.
  // With this, "render slide N" is one headless-chromium screenshot away —
  // no app, no server. A link is a jump, never a transition: a capture that
  // walks #6, #7, #8 in one page otherwise photographed slide 7's Morph from
  // slide 6 in flight, with slide 6's objects still on it.
  const jumpToHash = () => {
    const n = Number.parseInt(location.hash.replace('#', ''), 10);
    if (Number.isFinite(n) && n >= 1) player.goTo({ slide: n - 1, step: 0 }, { morph: false });
  };
  window.addEventListener('hashchange', jumpToHash);
  jumpToHash();

  window.addEventListener('mousedown', (e) => {
    if (e.target instanceof Element && e.target.closest('.export-variant-control')) return;
    if (slideLinkFromEvent(e) || eventOnInteractiveWeb(e)) return;
    if (e.button === 0) player.next();
    else if (e.button === 2) player.prev();
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
