import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyDeck, type Deck } from '../src/shared/deck.js';
import { jpegExifOrientation, orientationSwapsAxes } from '../src/shared/exifOrientation.js';
import { createDeck } from '../src/main/deckStore.js';
import { exportDeck, webExportUnavailableReason } from '../src/main/exportDeck.js';
import { getFfmpegPath, probeImage, probeMedia, run } from '../src/main/ffmpeg.js';

/**
 * A phone photo taken upright is stored on its side with an EXIF tag saying
 * which way to turn it (an iPhone writes 4032×3024 pixels and orientation 6).
 * Chromium and ffmpeg both draw it turned; ffprobe reports the stored size.
 * Measured as landscape, such a photo got a landscape box when dropped,
 * stretched as soon as it was cropped, and was squashed by the web export.
 *
 * The photos here are synthetic: ffmpeg draws the stored pixels, and the EXIF
 * block is written into the file by hand, as a camera would.
 */

/** An APP1 segment holding only IFD0 with an Orientation tag, in either byte order. */
function exifSegment(orientation: number, order: 'II' | 'MM' = 'II'): Uint8Array {
  const little = order === 'II';
  const tiff = new DataView(new ArrayBuffer(26));
  tiff.setUint16(0, little ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, little);
  tiff.setUint32(4, 8, little); // IFD0 straight after the header
  tiff.setUint16(8, 1, little); // one entry
  tiff.setUint16(10, 0x0112, little); // Orientation
  tiff.setUint16(12, 3, little); // SHORT
  tiff.setUint32(14, 1, little); // one value
  tiff.setUint16(18, orientation, little);
  tiff.setUint32(22, 0, little); // no IFD1
  const header = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"
  const length = 2 + header.length + tiff.byteLength;
  return Uint8Array.from([
    0xff, 0xe1, length >> 8, length & 0xff, ...header, ...new Uint8Array(tiff.buffer),
  ]);
}

/** `jpeg` with `segment` placed straight after its start-of-image marker. */
function withSegment(jpeg: Uint8Array, segment: Uint8Array): Uint8Array {
  const out = new Uint8Array(jpeg.length + segment.length);
  out.set(jpeg.subarray(0, 2));
  out.set(segment, 2);
  out.set(jpeg.subarray(2), 2 + segment.length);
  return out;
}

/** A stored 800×400 JPEG, white on its left half and black on its right. */
async function synthSidewaysJpeg(path: string, orientation: number | null): Promise<void> {
  const plain = `${path}.plain.jpg`;
  await run(getFfmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=white:s=800x400:r=1',
    '-vf', 'drawbox=x=400:y=0:w=400:h=400:color=black:t=fill,noise=alls=30:allf=t',
    '-frames:v', '1', '-q:v', '1', plain,
  ]);
  const bytes = new Uint8Array(await readFile(plain));
  await rm(plain, { force: true });
  await writeFile(path, orientation === null ? bytes : withSegment(bytes, exifSegment(orientation)));
}

describe('reading the EXIF orientation of a JPEG', () => {
  const soi = Uint8Array.from([0xff, 0xd8]);
  const app0 = Uint8Array.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sos = Uint8Array.from([0xff, 0xda, 0x00, 0x02]);
  const jpeg = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));

  it('reads the tag in either byte order, after other segments', () => {
    for (const order of ['II', 'MM'] as const) {
      for (let orientation = 1; orientation <= 8; orientation++) {
        expect(jpegExifOrientation(jpeg(soi, app0, exifSegment(orientation, order), sos)), `${order} ${orientation}`)
          .toBe(orientation);
      }
    }
  });

  it('gives null for anything without a usable tag', () => {
    expect(jpegExifOrientation(jpeg(soi, app0, sos))).toBeNull();
    // The block comes after the image data starts: too late to count.
    expect(jpegExifOrientation(jpeg(soi, sos, exifSegment(6)))).toBeNull();
    expect(jpegExifOrientation(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBeNull();
    expect(jpegExifOrientation(jpeg(soi, exifSegment(0)))).toBeNull();
    expect(jpegExifOrientation(jpeg(soi, exifSegment(9)))).toBeNull();
    // Cut off inside the block.
    expect(jpegExifOrientation(jpeg(soi, exifSegment(6)).subarray(0, 20))).toBeNull();
    expect(jpegExifOrientation(new Uint8Array(0))).toBeNull();
  });

  it('swaps width and height for the quarter turns only', () => {
    expect([null, 1, 2, 3, 4, 5, 6, 7, 8].map(orientationSwapsAxes))
      .toEqual([false, false, false, false, false, true, true, true, true]);
  });
});

describe('probing a sideways phone photo', () => {
  const cleanup: string[] = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  async function photo(orientation: number | null): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'exif-probe-'));
    cleanup.push(dir);
    const path = join(dir, 'photo.jpeg');
    await synthSidewaysJpeg(path, orientation);
    return path;
  }

  it('reports the size it is shown at, not the size it is stored at', async () => {
    const turned = await photo(6);
    expect(await probeMedia(turned)).toMatchObject({ width: 400, height: 800 });
    expect(await probeImage(turned)).toMatchObject({ width: 400, height: 800 });
  });

  it('leaves photos that are stored upright, or only mirrored or flipped, as they are', async () => {
    for (const orientation of [null, 1, 3]) {
      const path = await photo(orientation);
      expect(await probeMedia(path), `orientation ${orientation}`).toMatchObject({ width: 800, height: 400 });
      expect(await probeImage(path), `orientation ${orientation}`).toMatchObject({ width: 800, height: 400 });
    }
  });
});

describe.skipIf(webExportUnavailableReason() !== null)('exporting a sideways phone photo', () => {
  const cleanup: string[] = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  it('keeps it upright and in its own proportions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'exif-export-'));
    cleanup.push(root);
    const dir = join(root, 'Deck');
    await createDeck(dir, 'Deck');
    await mkdir(join(dir, 'assets'), { recursive: true });
    await synthSidewaysJpeg(join(dir, 'assets', 'photo.jpeg'), 6);
    const deck = emptyDeck();
    deck.slides[0].elements.push({
      id: 'photo', type: 'image', src: 'assets/photo.jpeg', x: 0, y: 0, w: 150, h: 300,
      rot: 0, z: 0, opacity: 1, class: [], style: {}, fit: 'contain', alt: '', sourceBox: null,
    } as Deck['slides'][number]['elements'][number]);
    await writeFile(join(dir, 'deck.json'), JSON.stringify(deck), 'utf8');
    const out = join(root, 'out');
    await exportDeck(dir, deck, out, () => {}, { quality: 'balanced', dropSkipped: true });

    expect(await readdir(join(out, 'assets'))).toEqual(['photo.webp']);
    const webp = join(out, 'assets', 'photo.webp');
    // Shown in a 150×300 box, it is exported at twice that: portrait, not
    // the stored landscape size with the turned picture squeezed into it.
    const probe = await run(getFfmpegPath(), ['-hide_banner', '-i', webp]).catch((e: Error) => ({ stderr: e.message }));
    expect(probe.stderr).toMatch(/300x600/);
    // Orientation 6 turns the stored picture clockwise: its white left half is on top.
    const halves = await new Promise<Buffer>((resolve, reject) => {
      execFile(getFfmpegPath(), [
        '-hide_banner', '-loglevel', 'error', '-i', webp,
        '-vf', 'scale=1:2:flags=area,format=gray', '-f', 'rawvideo', '-',
      ], { encoding: 'buffer' }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    });
    expect(halves.length).toBe(2);
    expect(halves[0]).toBeGreaterThan(200);
    expect(halves[1]).toBeLessThan(55);
  }, 30_000);
});
