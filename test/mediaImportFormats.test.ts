import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDeck, importAsset, originalAssetPath } from '../src/main/deckStore.js';
import { getFfprobePath, probeMedia, run, videoCodec } from '../src/main/ffmpeg.js';
import { AUDIO_WAVE_LEVELS, AUDIO_WAVE_SLICES } from '../src/shared/audio.js';
import { classifyMediaName, originalDownloadName } from '../src/shared/media.js';
import { MEDIA_FIXTURES, writeMediaFixtures } from './support/mediaFixtures.js';

/**
 * The format matrix behind drag-and-drop and paste, at the one place both
 * funnel through.
 *
 * Every insertion path ends in `importAsset`: the Electron drop hands it a
 * filesystem path, the browser collab client POSTs the bytes to /api/upload
 * which writes a temp file and calls it, and pasting or importing from a URL
 * does the same. So the per-format contract — accepted or refused, kept or
 * re-encoded, sized or left to the client probe — is asserted here once for
 * real encodes of every format that matters, and the browser suite covers the
 * event plumbing on a representative few.
 *
 * `test/support/mediaFixtures.ts` carries the matrix itself, with a line on
 * each format explaining why it is in it.
 */

let root = '';
let files = new Map<string, string>();

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'media-formats-'));
  files = await writeMediaFixtures(join(root, 'sources'));
}, 120_000);

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe('media import formats', () => {
  for (const entry of MEDIA_FIXTURES) {
    it(`${entry.kind === null ? 'refuses' : 'imports'} ${entry.name} — ${entry.why}`, async () => {
      const deckDir = join(root, `deck-${entry.name.replace(/\W+/g, '-')}`);
      await createDeck(deckDir);
      const source = files.get(entry.name)!;

      expect(classifyMediaName(entry.name)).toBe(entry.kind);

      if (entry.src === null) {
        await expect(importAsset(deckDir, source)).rejects.toThrow(/Unsupported media type/);
        return;
      }

      const asset = await importAsset(deckDir, source);
      expect(asset.kind).toBe(entry.kind);
      expect(asset.src).toMatch(entry.src);

      // The src has to point at a file that is actually there, and is not
      // empty: a conversion that wrote nothing still produces a plausible src.
      const bytes = await readFile(join(deckDir, asset.src));
      expect(bytes.byteLength).toBeGreaterThan(0);

      // A re-encode leaves the original beside the result, so the deck keeps
      // the source the author dropped; a pass-through has nothing else to
      // leave. Either way the asset folder holds no third file.
      expect(await readdir(join(deckDir, 'assets'))).toHaveLength(entry.converted ? 2 : 1);

      // "Download original" reads that naming back: whatever the slide shows,
      // it hands over the dropped bytes under the dropped name.
      const original = originalAssetPath(deckDir, asset.src);
      expect(Buffer.compare(await readFile(original), await readFile(source))).toBe(0);
      expect(originalDownloadName(original)).toBe(entry.name);

      if (entry.sized) {
        expect(asset.width).toBe(64);
        expect(asset.height).toBe(48);
      }
    }, 60_000);
  }

  it('re-encodes HEIC to a PNG the toolchain can actually read', async () => {
    const deckDir = join(root, 'deck-heic-pixels');
    await createDeck(deckDir);

    const asset = await importAsset(deckDir, files.get('photo.heic')!);

    // The source is unreadable to ffprobe (ffmpeg 6 cannot demux HEIF), which
    // is the whole reason the conversion exists — so probing the *result* is
    // what proves real pixels came out rather than a copied file.
    expect(await probeMedia(files.get('photo.heic')!)).toEqual({
      width: null, height: null, duration: null,
    });
    const probed = await probeMedia(join(deckDir, asset.src));
    expect([probed.width, probed.height]).toEqual([64, 48]);
    expect(asset.src.endsWith('.png')).toBe(true);
  }, 60_000);

  it('transcodes HEVC but leaves an already-playable codec alone', async () => {
    const deckDir = join(root, 'deck-codecs');
    await createDeck(deckDir);

    const hevc = await importAsset(deckDir, files.get('screen.mov')!);
    const h264 = await importAsset(deckDir, files.get('clip.mp4')!);

    expect(await videoCodec(join(deckDir, hevc.src))).toBe('h264');
    expect(await videoCodec(files.get('screen.mov')!)).toBe('hevc');
    // The playable one is untouched, not re-encoded on the way past.
    expect(h264.src).toMatch(/\.mp4$/);
    expect(h264.src).not.toContain('.h264.');
  }, 60_000);

  it('measures a sound\'s length and waveform, and re-encodes what Safari cannot play', async () => {
    const deckDir = join(root, 'deck-sound');
    await createDeck(deckDir);

    const mp3 = await importAsset(deckDir, files.get('voice.mp3')!);
    expect(mp3).toMatchObject({ kind: 'audio', width: null, height: null });
    expect(mp3.duration).toBeGreaterThan(0.4);
    expect(mp3.duration).toBeLessThan(0.7);
    // The tone swells from silence, so the waveform rises to its loudest at
    // the end, with a quieter RMS core inside a band that reaches both ways.
    const wave = mp3.waveform!;
    expect(wave.max).toHaveLength(AUDIO_WAVE_SLICES);
    expect(Math.max(...wave.max, ...wave.min)).toBe(AUDIO_WAVE_LEVELS);
    // A slice of this short clip holds less than one cycle of the tone, so it
    // may sit wholly above or below the line: compare stretches, not slices.
    const swing = (from: number) => wave.max.slice(from, from + 50).reduce((sum, level, i) => sum + level + wave.min[from + i], 0);
    const loudness = (from: number) => wave.rms.slice(from, from + 50).reduce((sum, level) => sum + level, 0);
    expect(swing(50)).toBeLessThan(swing(AUDIO_WAVE_SLICES - 100));
    expect(loudness(50)).toBeLessThan(loudness(AUDIO_WAVE_SLICES - 100));
    expect(loudness(AUDIO_WAVE_SLICES - 100)).toBeLessThan(swing(AUDIO_WAVE_SLICES - 100));

    const aiff = await importAsset(deckDir, files.get('mix.aiff')!);
    expect(aiff.src).toMatch(/\.aac\.m4a$/);
    expect(aiff.waveform?.rms).toHaveLength(AUDIO_WAVE_SLICES);
    const codec = await run(getFfprobePath(), [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0',
      join(deckDir, aiff.src),
    ]);
    expect(codec.stdout.trim()).toBe('aac');
  }, 60_000);

  it('sizes a PDF from its page, which ffprobe cannot open', async () => {
    const deckDir = join(root, 'deck-pdf');
    await createDeck(deckDir);

    const asset = await importAsset(deckDir, files.get('paper.pdf')!);

    expect(asset.kind).toBe('image');
    // The fixture's MediaBox is 140x105 pt, at 96 px per 72 pt.
    expect([asset.width, asset.height]).toEqual([187, 140]);
  }, 60_000);

  it('content-addresses every format, so a re-drop copies nothing', async () => {
    const deckDir = join(root, 'deck-dedupe');
    await createDeck(deckDir);
    const names = ['swatch.png', 'photo.heic', 'clip.webm', 'screen.mov', 'diagram.svg'];

    const first = await Promise.all(names.map((n) => importAsset(deckDir, files.get(n)!)));
    const again = await Promise.all(names.map((n) => importAsset(deckDir, files.get(n)!)));

    expect(again.map((a) => a.src)).toEqual(first.map((a) => a.src));
    // Two of the five leave an original beside a conversion; nothing doubles.
    expect(await readdir(join(deckDir, 'assets'))).toHaveLength(names.length + 2);
  }, 120_000);

  it('shortens an overlong name, keeping its start, its extension and its original', async () => {
    // BUG: a name as long as a URL (the Keynote importer met a 248-character
    // one) was kept whole; with the hash and `.h264.mp4` added it passed the
    // 255-byte limit on a file name and the import failed with ENAMETOOLONG.
    const deckDir = join(root, 'deck-long-name');
    await createDeck(deckDir);
    const long = '68747470733a2f2f'.repeat(15);
    const sources = join(root, 'long-name');
    await mkdir(sources, { recursive: true });
    const source = join(sources, `${long}.mov`);
    await copyFile(files.get('screen.mov')!, source);

    const asset = await importAsset(deckDir, source);

    const name = asset.src.slice('assets/'.length);
    expect(name.startsWith(long.slice(0, 60))).toBe(true);
    expect(name).toMatch(/\.h264\.mp4$/);
    for (const file of await readdir(join(deckDir, 'assets'))) expect(file.length).toBeLessThanOrEqual(120);
    // "Download original" still finds the dropped file beside the conversion.
    const original = originalAssetPath(deckDir, asset.src);
    expect(Buffer.compare(await readFile(original), await readFile(source))).toBe(0);
  }, 60_000);

  it('reports a duration for video and none for stills', async () => {
    const deckDir = join(root, 'deck-duration');
    await createDeck(deckDir);

    const video = await importAsset(deckDir, files.get('clip.mp4')!);
    const image = await importAsset(deckDir, files.get('swatch.png')!);

    expect(video.duration).toBeGreaterThan(0);
    expect(image.duration).toBeNull();
  }, 60_000);
});
