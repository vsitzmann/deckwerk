import type { Deck } from './deck.js';

/**
 * The deck's slide size: the canvas every slide is laid out on.
 *
 * The canvas has always been a deck field (`deck.canvas`) that the editor, the
 * player, both exports and the print page read; only the default 1920×1080 was
 * ever offered. These are the common shapes, each with its long edge at 1920 px
 * so type sizes, theme scales and media sharpness stay what they are at 16:9.
 * A paper size names a proportion here, not a physical size: the PDF page is
 * still measured in CSS pixels (see print/pages.ts).
 */
export interface SlideSize {
  id: string;
  label: string;
  w: number;
  h: number;
}

export const SLIDE_SIZES: readonly SlideSize[] = [
  { id: 'wide', label: 'Widescreen 16:9', w: 1920, h: 1080 },
  { id: 'wide-16-10', label: 'Widescreen 16:10', w: 1920, h: 1200 },
  { id: 'standard-4-3', label: 'Standard 4:3', w: 1920, h: 1440 },
  { id: 'a4-landscape', label: 'A4 landscape', w: 1920, h: 1358 },
  { id: 'a4-portrait', label: 'A4 portrait', w: 1358, h: 1920 },
  { id: 'letter-landscape', label: 'US Letter landscape', w: 1920, h: 1484 },
  { id: 'letter-portrait', label: 'US Letter portrait', w: 1484, h: 1920 },
];

/** The smallest and largest edge a custom size may have, in canvas pixels. */
export const SLIDE_EDGE_MIN = 240;
export const SLIDE_EDGE_MAX = 7680;

/** The named size a canvas is, or null for a custom one. */
export function slideSizeOf(canvas: { w: number; h: number }): SlideSize | null {
  return SLIDE_SIZES.find((size) => size.w === canvas.w && size.h === canvas.h) ?? null;
}

/** A custom edge brought into range and onto whole pixels. */
export function clampSlideEdge(value: number): number {
  if (!Number.isFinite(value)) return SLIDE_EDGE_MIN;
  return Math.min(SLIDE_EDGE_MAX, Math.max(SLIDE_EDGE_MIN, Math.round(value)));
}

/** How a canvas reads in a status line or a history entry. */
export function describeSlideSize(canvas: { w: number; h: number }): string {
  const named = slideSizeOf(canvas);
  return named ? named.label : `${canvas.w} × ${canvas.h}`;
}

// Slide size is a deck setting. Leave all authored geometry, including custom layouts, intact.
export function resizeDeck(deck: Deck, to: { w: number; h: number }): void {
  deck.canvas = { w: to.w, h: to.h };
}
