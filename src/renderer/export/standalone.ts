import '../player/player.css';
import './standalone.css';
import { parseDeckForPlayback } from '@shared/deck.js';
import { cursorForVariant, type ExportedVariant } from '@shared/deckVariants.js';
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
    __DECK_VARIANTS__?: ExportedVariant[];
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
  const variantDeck = (variant: ExportedVariant) => ({
    ...deck,
    slides: variant.slideIndexes.flatMap((index) => deck.slides[index] ?? []),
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
    const control = document.createElement('div');
    control.className = 'export-variant-control';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'export-variant-trigger';
    trigger.textContent = '⋯';
    trigger.title = 'Presentation variants (V)';
    trigger.setAttribute('aria-label', 'Presentation variants');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', 'V');
    const select = document.createElement('select');
    select.hidden = true;
    select.setAttribute('aria-label', 'Presentation variant');
    for (const variant of variants) select.append(new Option(variant.name, variant.id));
    let active = variants[0].id;

    const toggle = (open: boolean, returnFocus = false): void => {
      select.hidden = !open;
      trigger.setAttribute('aria-expanded', String(open));
      if (open) select.focus();
      else if (returnFocus) trigger.focus();
      else if (control.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    };
    trigger.addEventListener('click', () => toggle(select.hidden));
    select.addEventListener('change', () => {
      const variant = variants.find(({ id }) => id === select.value);
      if (variant && variant.id !== active) {
        const nextDeck = variantDeck(variant);
        const cursor = cursorForVariant(currentDeck.slides, nextDeck.slides, player.getCursor());
        currentDeck = nextDeck;
        active = variant.id;
        player.setDeck(currentDeck, cursor, { morph: false });
      }
      toggle(false);
    });
    control.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !select.hidden) {
        event.stopImmediatePropagation();
        toggle(false, true);
      } else if (select.hidden && event.key.toLowerCase() === 'v' && !event.repeat
        && !event.altKey && !event.ctrlKey && !event.metaKey
        && !(event.target instanceof HTMLElement && event.target.isContentEditable)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        toggle(true);
      }
    }, true);
    window.addEventListener('pointerdown', (event) => {
      if (!select.hidden && event.target instanceof Node && !control.contains(event.target)) {
        event.preventDefault();
        toggle(false);
      }
    });
    control.addEventListener('focusout', (event) => {
      if (event.relatedTarget instanceof Node && !control.contains(event.relatedTarget)) toggle(false);
    });
    control.append(trigger, select);
    document.body.append(control);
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
