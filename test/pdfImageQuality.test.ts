import { describe, expect, it } from 'vitest';
import {
  PDF_IMAGE_PROFILES,
  isPdfImageQuality,
  paintedLongEdge,
  pdfImageTargetEdge,
} from '../src/shared/pdfImageQuality.js';
import { pixFmtHasAlpha } from '../src/main/pdfImages.js';

describe('PDF picture sizes', () => {
  const photo = { w: 3024, h: 4032 };

  it('measures the size a picture is painted at, per object-fit', () => {
    // A portrait photo in a 600×800 box fits exactly: 800 px tall.
    expect(paintedLongEdge({ w: 600, h: 800 }, photo, 'contain')).toBeCloseTo(800);
    // In a wide box, contain fits the height and cover the width.
    expect(paintedLongEdge({ w: 1200, h: 400 }, photo, 'contain')).toBeCloseTo(400);
    expect(paintedLongEdge({ w: 1200, h: 400 }, photo, 'cover')).toBeCloseTo(1600);
    // fill stretches: the tighter axis decides, like cover.
    expect(paintedLongEdge({ w: 1200, h: 400 }, photo, 'fill')).toBeCloseTo(1600);
    expect(paintedLongEdge({ w: 1200, h: 400 }, photo, 'none')).toBe(4032);
    expect(paintedLongEdge({ w: 1200, h: 400 }, photo, 'scale-down')).toBeCloseTo(400);
    expect(paintedLongEdge({ w: 0, h: 400 }, photo, 'contain')).toBe(0);
    expect(paintedLongEdge({ w: 100, h: 100 }, { w: 0, h: 0 }, 'contain')).toBe(0);
  });

  it('keeps a multiple of the painted size, capped, never more than the picture has', () => {
    const { balanced, compact } = PDF_IMAGE_PROFILES;
    expect(pdfImageTargetEdge(balanced, 800, 4032)).toBe(1600);
    expect(pdfImageTargetEdge(compact, 800, 4032)).toBe(1000);
    // A full-bleed picture is capped.
    expect(pdfImageTargetEdge(balanced, 1920, 4032)).toBe(2560);
    expect(pdfImageTargetEdge(compact, 1920, 4032)).toBe(1600);
    // A small picture shown large stays its own size.
    expect(pdfImageTargetEdge(balanced, 1500, 900)).toBe(900);
    // Tiny on the page still keeps a readable floor.
    expect(pdfImageTargetEdge(balanced, 10, 4032)).toBe(64);
    expect(pdfImageTargetEdge(balanced, 0, 4032)).toBeNull();
    expect(pdfImageTargetEdge(balanced, Number.NaN, 4032)).toBeNull();
  });

  it('knows the qualities and which pixel formats carry transparency', () => {
    expect(['original', 'balanced', 'compact'].every(isPdfImageQuality)).toBe(true);
    expect(isPdfImageQuality('lossless')).toBe(false);
    expect(isPdfImageQuality(undefined)).toBe(false);
    for (const alpha of ['rgba', 'bgra', 'argb', 'ya8', 'yuva420p', 'gbrap', 'rgba64be', 'pal8']) {
      expect(pixFmtHasAlpha(alpha), alpha).toBe(true);
    }
    for (const opaque of ['rgb24', 'yuvj420p', 'yuv444p', 'gray', 'gray16be', 'bgr24', 'monob', null]) {
      expect(pixFmtHasAlpha(opaque), String(opaque)).toBe(false);
    }
  });
});
