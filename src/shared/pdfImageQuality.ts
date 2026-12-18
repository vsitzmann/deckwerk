/**
 * How large the pictures in an exported PDF are.
 *
 * Chromium's PDF writer copies a JPEG into the document byte for byte when it
 * can, but a picture it has to transform first -- a phone photo turned upright
 * by its EXIF orientation, or any PNG or WebP -- goes in as a lossless bitmap
 * of every source pixel. One 12-megapixel phone photo became an 18 MB page.
 * Below `original`, each picture is replaced for the export by a JPEG (a PNG
 * where it has transparency) sized to what the page actually shows, the
 * orientation already applied. The deck's own files are never touched.
 *
 * The scales are multiples of the size on the page in CSS pixels: a 1920 px
 * wide slide printed on A4 landscape puts about 165 CSS px on an inch, so 2x
 * is roughly 300 dpi on paper and 1.25x is plenty for a screen.
 */

export type PdfImageQuality = 'original' | 'balanced' | 'compact';

export const PDF_IMAGE_QUALITIES: readonly PdfImageQuality[] = ['original', 'balanced', 'compact'];

export interface PdfImageProfile {
  /** Multiple of the picture's size on the page that is kept for sharpness. */
  renderedScale: number;
  /** Hard ceiling on the long edge, however large the picture is shown. */
  maxLongEdge: number;
  /** ffmpeg's JPEG `-q:v`: 2 is the finest, 31 the coarsest. */
  jpegQscale: number;
  /** Files smaller than this go in as they are; re-encoding buys nothing. */
  minBytes: number;
}

export const PDF_IMAGE_PROFILES: Record<Exclude<PdfImageQuality, 'original'>, PdfImageProfile> = {
  balanced: { renderedScale: 2, maxLongEdge: 2560, jpegQscale: 3, minBytes: 120_000 },
  compact: { renderedScale: 1.25, maxLongEdge: 1600, jpegQscale: 6, minBytes: 40_000 },
};

export function isPdfImageQuality(value: unknown): value is PdfImageQuality {
  return typeof value === 'string' && (PDF_IMAGE_QUALITIES as readonly string[]).includes(value);
}

/**
 * The long edge, in the picture's own pixels' terms, that a picture of
 * `natural` size occupies when laid into a `box` of CSS pixels with the given
 * `object-fit`. Zero when nothing is known.
 */
export function paintedLongEdge(
  box: { w: number; h: number },
  natural: { w: number; h: number },
  fit: string,
): number {
  if (!(box.w > 0 && box.h > 0 && natural.w > 0 && natural.h > 0)) return 0;
  const sx = box.w / natural.w;
  const sy = box.h / natural.h;
  let scale: number;
  switch (fit) {
    case 'contain': scale = Math.min(sx, sy); break;
    case 'none': scale = 1; break;
    case 'scale-down': scale = Math.min(1, Math.min(sx, sy)); break;
    // `cover` crops, `fill` stretches: either way every displayed CSS pixel
    // along the tighter axis needs a source pixel.
    default: scale = Math.max(sx, sy); break;
  }
  return Math.max(natural.w, natural.h) * scale;
}

/**
 * The long edge to encode a picture shown at `paintedEdge` CSS px at: what
 * the profile keeps, never more than the picture has. A picture already
 * smaller is still re-encoded at its own size, since a PNG or a turned photo
 * is costly in the PDF at any size; the encoder keeps the original when the
 * new file comes out no smaller. Null when the size on the page is unknown.
 */
export function pdfImageTargetEdge(
  profile: PdfImageProfile,
  paintedEdge: number,
  naturalLongEdge: number,
): number | null {
  if (!(paintedEdge > 0)) return null;
  const target = Math.round(Math.min(profile.maxLongEdge, Math.max(64, paintedEdge * profile.renderedScale)));
  return Math.min(target, Math.round(naturalLongEdge));
}
