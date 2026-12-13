import { type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveDeck } from '../src/main/deckStore.js';
import { emptyDeck, parseDeck } from '../src/shared/deck.js';
import {
  Cdp,
  electronBinary,
  eventually,
  findTarget,
  stopBrowser,
} from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';
import { minimalPdf, writeMediaFixtures } from './support/mediaFixtures.js';

/**
 * A PDF on a slide, in the desktop app.
 *
 * The player draws a PDF's first page with pdf.js into an ordinary picture
 * (src/renderer/player/pdfPages.ts). It used to embed Chromium's PDF viewer,
 * which first showed nothing at all (the window's CSP refused deck: for
 * <embed>), and once allowed, went black on every PDF of the slide after
 * a file was dropped beside them, and never printed at all.
 * `test/rendererCsp.test.ts` pins the policy text; this is the app itself.
 */

/** Chromium's built-in PDF viewer, which no slide should start any more. */
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

/** Every PDF picture on the canvas, and whether pdf.js has drawn it. */
const READ_PDF_PICTURES = `[...document.querySelectorAll('#canvas img[data-pdf-src]')].map((img) => ({
  src: img.dataset.pdfSrc, drawn: img.src.startsWith('blob:') && img.complete && img.naturalWidth > 0,
  width: img.naturalWidth, height: img.naturalHeight,
}))`;

interface PdfPicture { src: string; drawn: boolean; width: number; height: number }

let workDir = '';
let appProcess: ChildProcess | null = null;
let editor: Cdp | null = null;

afterEach(async () => {
  editor?.close();
  editor = null;
  await stopBrowser(appProcess);
  appProcess = null;
  if (workDir) await rm(workDir, { recursive: true, force: true });
  workDir = '';
});

describe.skipIf(!electronBinary)('a PDF on a slide in the desktop app', () => {
  it('draws the first page as a picture, keeps it when a file is dropped beside it, and prints it', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-pdf-page-'));
    const deckDir = join(workDir, 'deck');
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(profileDir, { recursive: true });
    await saveDeck(deckDir, parseDeck({
      ...emptyDeck('PDF on a slide'),
      slides: [{
        id: 's1', name: 'One',
        elements: [{
          id: 'paper', type: 'image', x: 200, y: 150, w: 840, h: 630, rot: 0, z: 1, opacity: 1,
          src: 'assets/paper.pdf', fit: 'contain',
        }],
      }],
    }));
    const fixtures = await writeMediaFixtures(join(workDir, 'fixtures'), ['swatch.png']);
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    // Past pdf.js's first 256 KB read, with the page tree after the padding:
    // drawing it takes further range requests, as any real PDF does.
    await writeFile(join(deckDir, 'assets', 'paper.pdf'), minimalPdf(400 * 1024));
    const printed = join(workDir, 'printed.pdf');
    const dialogs = join(workDir, 'dialogs.json');
    await writeFile(dialogs, JSON.stringify([{ filePath: printed }]));

    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-pdf-page-test');
    const app = await launchDesktopApp(appDir, [deckDir], { profileDir, env: { DECKWERK_TEST_DIALOGS: dialogs } });
    appProcess = app.process;
    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);

    const [first] = (await eventually(
      async () => editor!.evaluate<PdfPicture[]>(READ_PDF_PICTURES),
      'pdf.js never drew the PDF on the canvas',
      (pictures) => pictures.length === 1 && pictures[0].drawn,
    ))!;
    // The premise: the page comes from the deck's file, through deck:.
    expect(first.src).toMatch(/^deck:.*\/assets\/paper\.pdf$/);
    // The fixture's page is 140x105 pt: drawn in its own shape, not a box's.
    expect(first.width / first.height).toBeCloseTo(140 / 105, 2);

    // A real drag of a file onto the slide, carrying its path as the OS does.
    const box = await editor.evaluate<{ x: number; y: number }>(`(() => {
      const b = document.querySelector('#canvas .slide').getBoundingClientRect();
      return { x: Math.round(b.left + b.width * 0.8), y: Math.round(b.top + b.height * 0.5) };
    })()`);
    const data = { items: [], files: [fixtures.get('swatch.png')!], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await editor.call('Input.dispatchDragEvent', { type, ...box, data });
    }
    await eventually(
      async () => editor!.evaluate<number>(`document.querySelectorAll('#canvas [data-element-id] img:not([data-pdf-src])').length`),
      'the dropped picture never landed',
      (count) => count === 1,
    );
    const after = (await eventually(
      async () => editor!.evaluate<PdfPicture[]>(READ_PDF_PICTURES),
      'the PDF was not drawn after the drop',
      (pictures) => pictures.length === 1 && pictures[0].drawn,
    ))!;
    expect(after[0].src).toBe(first.src);

    // No slide starts Chromium's viewer any more.
    const targets = await (await fetch(`http://127.0.0.1:${app.debugPort}/json/list`)).json() as Array<{ url: string }>;
    expect(targets.filter((candidate) => candidate.url.startsWith(PDF_VIEWER))).toEqual([]);

    // Export PDF: the page is in the printed file, as an image. The viewer it
    // replaced printed an empty box, with no image at all.
    const exported = await editor.evaluate<string | null>('window.api.exportPdf({ mode: "final" })');
    expect(exported).toBe(printed);
    const images = [...(await readFile(printed)).toString('latin1')
      .matchAll(/<<[^<>]*\/Subtype\s*\/Image[^<>]*>>/g)]
      .map(([dictionary]) => Number(/\/Width\s+(\d+)/.exec(dictionary)?.[1]) / Number(/\/Height\s+(\d+)/.exec(dictionary)?.[1]));
    // One of them is the drawn page, in its 140x105 pt shape.
    expect(images.some((aspect) => Math.abs(aspect - 140 / 105) < 0.01), `image aspects: ${images}`).toBe(true);
  }, 120_000);
});
