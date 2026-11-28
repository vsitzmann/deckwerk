import type { Deck, Slide } from '@shared/deck.js';
import { getLayoutMaster, syncSlideWithLayoutMaster } from '@shared/layoutMasters.js';

export type SlideLayout = string;

/** Apply layout geometry without consulting or mutating the installed theme. */
export function applySlideLayout(
  slide: Slide,
  layout: SlideLayout,
  masters: Deck['layoutMasters'] = null,
): void {
  const master = getLayoutMaster(masters, layout);
  if (!master) return;
  syncSlideWithLayoutMaster(slide, layout, master, {
    forceBackground: Boolean(masters),
    replaceStyle: true,
  });
}
