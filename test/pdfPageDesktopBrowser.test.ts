import { type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDeck, saveDeck } from '../src/main/deckStore.js';
import { emptyDeck, parseDeck } from '../src/shared/deck.js';
import {
  Cdp,
  electronBinary,
  eventually,
  findTarget,
  stopBrowser,
} from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';
import { minimalPdf, multiPagePdf, writeMediaFixtures } from './support/mediaFixtures.js';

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

  /**
   * The page picker, in the desktop app, from a real drag of a file. The
   * editor's CSP allows no fetch of blob: URLs, so a picker that read the
   * dropped file through one opened nothing there and placed page 1 without
   * asking; the browser client, with no such rule, never showed it.
   */
  it('asks which page of a dropped multi-page PDF to place, and draws that page', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-pdf-picker-'));
    const deckDir = join(workDir, 'deck');
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(profileDir, { recursive: true });
    await saveDeck(deckDir, parseDeck(emptyDeck('PDF page picker')));
    const dropped = join(workDir, 'paper.pdf');
    await writeFile(dropped, multiPagePdf([
      { w: 400, h: 300, rgb: [1, 0, 0] },
      { w: 300, h: 500, rgb: [0, 0, 1] },
      { w: 300, h: 300, rgb: [0, 1, 0] },
    ]));

    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-pdf-picker-test');
    const app = await launchDesktopApp(appDir, [deckDir], { profileDir });
    appProcess = app.process;
    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    // Where to drop: the slide's centre, once the window has laid out. Measured
    // straight after the slide appears, the slide was still moving into place
    // and the point fell on the toolbar, which takes no drop.
    const box = (await eventually(async () => editor!.evaluate<{ x: number; y: number } | null>(`(() => {
      const slide = document.querySelector('#canvas .slide');
      if (!slide) return null;
      const b = slide.getBoundingClientRect();
      const point = { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      return document.getElementById('canvas').contains(document.elementFromPoint(point.x, point.y)) ? point : null;
    })()`), 'the slide never settled on the canvas', (point) => point !== null))!;
    const data = { items: [], files: [dropped], dragOperationsMask: 1 };
    // Drop only once the editor has taken the drag (its dragover marks the
    // canvas), so the drop is not discarded.
    await editor.call('Input.dispatchDragEvent', { type: 'dragEnter', ...box, data });
    await eventually(async () => {
      await editor!.call('Input.dispatchDragEvent', { type: 'dragOver', ...box, data });
      return editor!.evaluate<boolean>(`document.getElementById('canvas').classList.contains('drop-active')`);
    }, 'the editor never took the drag', (active) => active);
    await editor.call('Input.dispatchDragEvent', { type: 'drop', ...box, data });

    await eventually(async () => editor!.evaluate<{ thumbs: number; picker: boolean; failed: number; elements: number }>(`({
      thumbs: document.querySelectorAll('.pdf-page-picker .pdf-page-thumb img').length,
      picker: Boolean(document.querySelector('.pdf-page-picker')),
      failed: document.querySelectorAll('.pdf-page-picker .pdf-page-thumb.failed').length,
      elements: document.querySelectorAll('#canvas [data-element-id]').length,
    })`), 'the page picker did not show the pages', (state) => state.thumbs === 3, 20_000);
    await editor.evaluate(`(() => {
      document.querySelector('.pdf-page-picker .pdf-page-tile[data-page="2"]').click();
      document.querySelector('.pdf-page-picker .workflow-actions button.primary').click();
    })()`);

    // The desktop editor keeps no store on window: read what it saved.
    const [placed] = (await eventually(
      async () => (await loadDeck(deckDir)).slides[0].elements.flatMap((el) => (el.type === 'image'
        ? [{ id: el.id, src: el.src, w: el.w, h: el.h, pdfPage: el.pdfPage }] : [])),
      'the chosen page never landed as an imported asset',
      (els) => els.length === 1 && els[0].src.startsWith('assets/'),
      30_000,
    ))!;
    expect(placed.pdfPage).toBe(2);
    expect(placed.h / placed.w).toBeCloseTo(500 / 300, 1);

    const centre = await eventually(async () => editor!.evaluate<number[] | null>(`(() => {
      const img = document.querySelector('#canvas [data-element-id="${placed.id}"] img[data-pdf-page="2"]');
      if (!img || !img.src.startsWith('blob:') || !img.complete || !img.naturalWidth) return null;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(img, 0, 0);
      return [...context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data];
    })()`), 'page 2 was not drawn on the canvas', (pixel) => pixel !== null, 20_000);
    expect(centre!.slice(0, 3)).toEqual([0, 0, 255]);

    // Later: the inspector says which page, and "Change page…" picks another.
    // The dropped picture is still selected.
    const label = await eventually(async () => editor!.evaluate<string | null>(
      `document.querySelector('.pdf-page-options .pdf-page-label')?.textContent ?? null`),
    'the inspector did not show the PDF page', (text) => text === 'Page 2 of 3', 20_000);
    expect(label).toBe('Page 2 of 3');
    await editor.evaluate(`[...document.querySelectorAll('.pdf-page-options button')]
      .find((b) => b.textContent === 'Change page…').click()`);
    await eventually(async () => editor!.evaluate<string | null>(`
      document.querySelector('.pdf-page-picker .pdf-page-tile.selected')?.dataset.page ?? null`),
    'the picker did not open on the current page', (page) => page === '2', 20_000);
    expect(await editor.evaluate<string>(
      `document.querySelector('.pdf-page-picker .workflow-actions button.primary').textContent`)).toBe('Show page 2');
    await editor.evaluate(`(() => {
      document.querySelector('.pdf-page-picker .pdf-page-tile[data-page="3"]').click();
      document.querySelector('.pdf-page-picker .workflow-actions button.primary').click();
    })()`);

    const [changed] = (await eventually(
      async () => (await loadDeck(deckDir)).slides[0].elements.flatMap((el) => (el.type === 'image'
        ? [{ id: el.id, x: el.x, y: el.y, w: el.w, h: el.h, pdfPage: el.pdfPage }] : [])),
      'the new page was not saved',
      (els) => els.length === 1 && els[0].pdfPage === 3,
      20_000,
    ))!;
    // Same box: the PDF stays where it was, at the same size.
    expect({ w: changed.w, h: changed.h }).toEqual({ w: placed.w, h: placed.h });
    const green = await eventually(async () => editor!.evaluate<number[] | null>(`(() => {
      const img = document.querySelector('#canvas [data-element-id="${placed.id}"] img[data-pdf-page="3"]');
      if (!img || !img.src.startsWith('blob:') || !img.complete || !img.naturalWidth) return null;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(img, 0, 0);
      return [...context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data];
    })()`), 'page 3 was not drawn on the canvas', (pixel) => pixel !== null, 20_000);
    expect(green!.slice(0, 3)).toEqual([0, 255, 0]);
    await eventually(async () => editor!.evaluate<string | null>(
      `document.querySelector('.pdf-page-options .pdf-page-label')?.textContent ?? null`),
    'the inspector did not follow the new page', (text) => text === 'Page 3 of 3');
  }, 120_000);
});
