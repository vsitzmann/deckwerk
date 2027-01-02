import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PDF_IMAGE_PROFILES, type PdfImageQuality } from '@shared/pdfImageQuality.js';
import { encodePdfImage, probeImage } from './ffmpeg.js';

/**
 * Pictures re-encoded for an exported PDF (see shared/pdfImageQuality.ts).
 *
 * The print window measures how large each picture is on its pages and asks
 * for a copy fit for that; this answers the copy's file name inside `dir`, or
 * null when the original should go in as it is. The copies live with the
 * print stills in the app's cache folder, never in the deck, keyed by the
 * file's identity and the requested size, so a second export of the same deck
 * encodes nothing.
 */

export interface PdfImageCacheOptions {
  /** Where copies live; read on every call so tests can redirect it. */
  dir: () => string;
  /** How many encodes run at once. */
  concurrency?: number;
}

export type PdfImageCache = (
  absolutePath: string,
  quality: Exclude<PdfImageQuality, 'original'>,
  longEdge: number,
) => Promise<string | null>;

/** A pixel format that carries transparency: those stay PNG. */
export function pixFmtHasAlpha(pixFmt: string | null): boolean {
  if (!pixFmt) return false;
  // pal8 may hold a transparent palette entry; assume it does.
  return pixFmt === 'pal8' || /(^|[^a-z])(rgba|bgra|argb|abgr|ya|yuva|gbrap)/.test(pixFmt);
}

export function createPdfImageCache(options: PdfImageCacheOptions): PdfImageCache {
  const { dir, concurrency = 3 } = options;
  let running = 0;
  const queue: Array<() => void> = [];
  const inFlight = new Map<string, Promise<string | null>>();
  /** Keys whose copy came out no smaller: the original wins, now and next time. */
  const keepOriginal = new Set<string>();

  const acquire = (): Promise<void> => {
    if (running < concurrency) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => queue.push(() => {
      running += 1;
      resolve();
    }));
  };
  const release = (): void => {
    running -= 1;
    queue.shift()?.();
  };

  return async (absolutePath, quality, longEdge) => {
    const profile = PDF_IMAGE_PROFILES[quality];
    let info;
    try {
      info = await stat(absolutePath);
    } catch {
      return null;
    }
    if (!info.isFile() || info.size < profile.minBytes) return null;
    const edge = Math.max(1, Math.round(longEdge));
    const key = createHash('sha256')
      .update(`pdf-image|${quality}|${absolutePath}|${info.size}|${Math.round(info.mtimeMs)}|${edge}`)
      .digest('hex')
      .slice(0, 32);
    if (keepOriginal.has(key)) return null;
    for (const ext of ['.jpg', '.png']) {
      if (existsSync(join(dir(), `${key}${ext}`))) return `${key}${ext}`;
    }
    const pending = inFlight.get(key);
    if (pending) return pending;

    const job = (async () => {
      await acquire();
      let partial = '';
      try {
        const probe = await probeImage(absolutePath);
        // An animated GIF, WebP or APNG would freeze on one frame; unknown
        // formats (SVG has no pixels) go in as they are.
        if (!probe.width || !probe.height || (probe.frames !== null && probe.frames > 1)) return null;
        const png = pixFmtHasAlpha(probe.pixFmt);
        const name = `${key}${png ? '.png' : '.jpg'}`;
        const output = join(dir(), name);
        await mkdir(dir(), { recursive: true });
        // Encode beside the final name and move it in whole: the existence
        // check above must never hand out a file ffmpeg is still writing.
        partial = join(dir(), `${key}.partial-${process.pid}${png ? '.png' : '.jpg'}`);
        await encodePdfImage(absolutePath, partial, {
          longEdge: Math.max(probe.width, probe.height) > edge ? edge : undefined,
          png,
          qscale: profile.jpegQscale,
        });
        const bytes = (await stat(partial)).size;
        if (bytes <= 0 || bytes >= info.size) {
          keepOriginal.add(key);
          return null;
        }
        await rename(partial, output);
        return name;
      } catch (error) {
        console.error(`Could not prepare ${absolutePath} for the PDF:`, error);
        return null;
      } finally {
        if (partial) await rm(partial, { force: true }).catch(() => {});
        release();
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, job);
    return job;
  };
}
