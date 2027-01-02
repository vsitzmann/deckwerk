import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { saveDeck } from '../src/main/deckStore.js';
import { emptyDeck, parseDeck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';
import { writeTurnedPhoto } from './support/exifPhoto.js';

/**
 * Image quality in the PDF export, in the desktop app, from the File menu.
 *
 * A phone photo carries its orientation as an EXIF note, so Chromium's PDF
 * writer cannot copy the JPEG through: it put every pixel in as a lossless
 * bitmap, and one photo made an 18 MB page. "Balanced" swaps it for a JPEG
 * sized to the page with the turn applied. Real clicks and keys open the
 * dialog and pick the quality; the saved files are read back.
 */

interface PdfImage { width: number; height: number; filter: string; bytes: number }

function pdfImages(pdf: Buffer): PdfImage[] {
  const text = pdf.toString('latin1');
  return [...text.matchAll(/<<([^<>]*\/Subtype\s*\/Image[^<>]*)>>/g)].map(([, dictionary]) => ({
    width: Number(/\/Width\s+(\d+)/.exec(dictionary)?.[1]),
    height: Number(/\/Height\s+(\d+)/.exec(dictionary)?.[1]),
    filter: /\/Filter\s*\/(\w+)/.exec(dictionary)?.[1] ?? '',
    bytes: Number(/\/Length\s+(\d+)/.exec(dictionary)?.[1]),
  }));
}

let workDir = '';
let appProcess: ChildProcess | null = null;
let editor: Cdp | null = null;

afterEach(async () => {
  editor?.close();
  editor = null;
  await stopBrowser(appProcess);
  appProcess = null;
  if (workDir) await rm(workDir, { recursive: true, force: true, maxRetries: 5 });
  workDir = '';
});

describe.skipIf(!electronBinary)('PDF export image quality (desktop app)', () => {
  it('puts a phone photo in at its full size by default, and shrunk and upright on Balanced', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-pdf-quality-'));
    const deckDir = join(workDir, 'deck');
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await mkdir(profileDir, { recursive: true });
    const photo = join(deckDir, 'assets', 'photo.jpg');
    writeTurnedPhoto(photo);
    const photoBytes = await readFile(photo);
    // Shown portrait, 600×800: exactly its upright shape.
    await saveDeck(deckDir, parseDeck({
      ...emptyDeck('PDF image quality'),
      slides: [{
        id: 's1', name: 'Photo',
        elements: [{
          id: 'photo', type: 'image', x: 100, y: 100, w: 600, h: 800, rot: 0, z: 1, opacity: 1,
          src: 'assets/photo.jpg', fit: 'contain',
        }],
      }],
    }));
    const original = join(workDir, 'original.pdf');
    const balanced = join(workDir, 'balanced.pdf');
    const dialogs = join(workDir, 'dialogs.json');
    await writeFile(dialogs, JSON.stringify([{ filePath: original }, { filePath: balanced }]));

    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-pdf-quality-test');
    const app = await launchDesktopApp(appDir, [deckDir], { profileDir, env: { DECKWERK_TEST_DIALOGS: dialogs } });
    appProcess = app.process;
    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    const cdp = editor;
    await eventually(
      () => cdp.evaluate<boolean>(`Boolean(document.querySelector('#canvas [data-element-id="photo"] img')?.naturalWidth)`),
      'the editor did not show the photo',
    );

    // Only the print window of an active export may request a conversion.
    expect(await cdp.evaluate(`window.api.pdfImages({
      jobId: 'unknown', quality: 'balanced',
      images: [{ src: 'assets/photo.jpg', paintedEdge: 400, naturalEdge: 3000 }],
    })`)).toEqual({ urls: {} });

    const exportWith = async (quality: 'original' | 'balanced', file: string): Promise<void> => {
      const compact = await cdp.evaluate<boolean>(`[...document.querySelectorAll('.shape-menu-trigger')]
        .some((t) => t.textContent.trim() === 'File' && t.getClientRects().length)`);
      await cdp.clickByText('.shape-menu-trigger', compact ? 'File' : 'Save As…');
      await cdp.clickByText('.shape-menu-item', compact ? 'Export PDF…' : 'PDF…');
      const select = '.pdf-export-dialog .pdf-export-quality select';
      await eventually(() => cdp.evaluate<string>(`document.querySelector(${JSON.stringify(select)})?.value ?? ''`),
        'the PDF dialog offered no image quality', (value) => value !== '');
      if (await cdp.evaluate<string>(`document.querySelector(${JSON.stringify(select)}).value`) !== quality) {
        await cdp.chooseByKeys(select, quality, 'Image quality');
      }
      await cdp.click('.pdf-export-dialog .primary', 'Export');
      const status = await eventually(() => cdp.evaluate<string>("document.querySelector('#status').textContent"),
        'PDF export did not finish', (text) => text.includes(file) || text.includes('PDF export failed'), 60_000);
      expect(status).toContain(`PDF saved to ${file}`);
    };

    // 1. The default is Original: exactly what the export always did.
    await exportWith('original', original);
    const [full] = pdfImages(await readFile(original));
    expect(full.filter).toBe('FlateDecode');
    expect(Math.max(full.width, full.height)).toBe(4032);

    // 2. Balanced: a JPEG at twice the 800 px it is shown at, upright.
    await exportWith('balanced', balanced);
    const [shrunk] = pdfImages(await readFile(balanced));
    expect(shrunk.filter).toBe('DCTDecode');
    expect([shrunk.width, shrunk.height]).toEqual([1200, 1600]);
    const [originalSize, balancedSize] = [(await stat(original)).size, (await stat(balanced)).size];
    expect(balancedSize * 10, `original ${originalSize} B, balanced ${balancedSize} B`).toBeLessThan(originalSize);

    // The choice is remembered for the next export; the deck is untouched.
    expect(await cdp.evaluate<string>("localStorage.getItem('deckwerk.pdfExport.imageQuality')")).toBe('balanced');
    expect((await readFile(photo)).equals(photoBytes)).toBe(true);
  }, 150_000);
});
