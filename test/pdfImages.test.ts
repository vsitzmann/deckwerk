import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getFfmpegPath, probeImage } from '../src/main/ffmpeg.js';
import { createPdfImageCache } from '../src/main/pdfImages.js';
import { writeTurnedPhoto } from './support/exifPhoto.js';

/**
 * Pictures shrunk for a PDF, with the real ffmpeg: turned upright, sized to
 * the page, transparency kept, and the deck's own file left alone.
 */
describe('pictures shrunk for a PDF', () => {
  let dir = '';
  let cacheDir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pdf-images-'));
    cacheDir = join(dir, 'cache');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const ffmpeg = (...args: string[]) => execFileSync(getFfmpegPath(), ['-v', 'error', '-y', ...args]);

  it('turns a phone photo upright, sizes it to the page, and caches the copy', async () => {
    const photo = join(dir, 'photo.jpg');
    writeTurnedPhoto(photo);
    const before = await readFile(photo);
    const cache = createPdfImageCache({ dir: () => cacheDir });

    const name = await cache(photo, 'balanced', 1600);
    expect(name).toMatch(/^[0-9a-f]{32}\.jpg$/);
    const copy = join(cacheDir, name!);
    // Stored 4032×3024 with "turn 90°": the copy is portrait, its long edge 1600.
    const probed = await probeImage(copy);
    expect([probed.width, probed.height]).toEqual([1200, 1600]);
    expect((await stat(copy)).size).toBeLessThan(before.length / 4);
    // The deck's file is untouched.
    expect((await readFile(photo)).equals(before)).toBe(true);

    // Asked again, nothing is encoded: the same file answers.
    const mtime = (await stat(copy)).mtimeMs;
    expect(await cache(photo, 'balanced', 1600)).toBe(name);
    expect((await stat(copy)).mtimeMs).toBe(mtime);
    // Another size or quality is another copy.
    expect(await cache(photo, 'compact', 1000)).not.toBe(name);
    expect((await readdir(cacheDir)).filter((file) => !file.includes('partial'))).toHaveLength(2);
  });

  it('keeps transparency as PNG', async () => {
    const logo = join(dir, 'logo.png');
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=2400x1600:rate=1', '-vf', 'noise=alls=40:allf=t,format=rgba,colorchannelmixer=aa=0.5',
      '-frames:v', '1', logo);
    const name = await createPdfImageCache({ dir: () => cacheDir })(logo, 'compact', 800);
    expect(name).toMatch(/\.png$/);
    const probed = await probeImage(join(cacheDir, name!));
    expect(probed.pixFmt).toMatch(/a/);
    expect(Math.max(probed.width!, probed.height!)).toBe(800);
  });

  it('leaves small, animated, unreadable and already-lean files to go in as they are', async () => {
    const cache = createPdfImageCache({ dir: () => cacheDir });
    const small = join(dir, 'small.jpg');
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=1', '-frames:v', '1', small);
    expect(await cache(small, 'balanced', 100)).toBeNull();

    const animated = join(dir, 'spin.gif');
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=1600x1200:rate=5', '-vf', 'noise=alls=60:allf=t', '-t', '2', animated);
    expect((await stat(animated)).size).toBeGreaterThan(120_000);
    expect(await cache(animated, 'balanced', 400)).toBeNull();

    const broken = join(dir, 'broken.jpg');
    await writeFile(broken, Buffer.alloc(200_000, 7));
    expect(await cache(broken, 'balanced', 400)).toBeNull();
    expect(await cache(join(dir, 'missing.jpg'), 'balanced', 400)).toBeNull();

    // Already a lean JPEG at the wanted size: the copy would not be smaller.
    const lean = join(dir, 'lean.jpg');
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=1600x1200:rate=1', '-vf', 'noise=alls=30:allf=t',
      '-frames:v', '1', '-q:v', '12', lean);
    expect((await stat(lean)).size).toBeGreaterThan(120_000);
    expect(await cache(lean, 'balanced', 1600)).toBeNull();
    expect((await readdir(cacheDir).catch(() => [])).filter((file) => file.includes('partial'))).toEqual([]);
  });
});
