import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deck } from '../src/shared/deck.js';
import { expect, it } from 'vitest';
import { Cdp, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

// Poppler emits one raw RGB image per page. Render the saved file independently
// of Electron so an empty frame or a missing build cannot pass on page count.
function checkPages(pdf: string, every: boolean): void {
  const result = spawnSync('pdftoppm', ['-scale-to', '192', pdf], {
    maxBuffer: 4 * 1024 * 1024, timeout: 15_000,
  });
  // Developers without Poppler still exercise the desktop export. CI installs
  // poppler-utils and must always check the pixels.
  if (!process.env.CI && result.error && 'code' in result.error && result.error.code === 'ENOENT') return;
  if (result.error) throw result.error;
  expect(result.status, result.stderr.toString()).toBe(0);
  const header = Buffer.from('P6\n192 108\n255\n');
  const stride = header.length + 192 * 108 * 3;
  expect(result.stdout.length).toBe((every ? 32 : 27) * stride);
  let page = 0;
  function checkPage(hasVideo: boolean): void {
    const offset = page++ * stride;
    const label = pdf + ' page ' + page;
    expect(result.stdout.subarray(offset, offset + header.length), label).toEqual(header);
    function pixel(x: number, y: number, rgb: number[]) {
      const start = offset + header.length + (192 * y + x) * 3;
      const actual = [...result.stdout.subarray(start, start + 3)];
      expect(Math.max(...actual.map((v, i) => Math.abs(v - rgb[i]))),
        label + ' at ' + x + ',' + y + ' got ' + actual).toBeLessThan(35);
    }
    pixel(24, 18, [59, 130, 246]); // blue swatch on every page
    // Interior of the demo clip's magenta and yellow bars, white before reveal.
    pixel(104, 36, hasVideo ? [255, 0, 255] : [255, 255, 255]);
    pixel(136, 36, hasVideo ? [255, 255, 0] : [255, 255, 255]);
  }
  for (let slide = 1; slide <= 27; slide++) {
    const video = slide >= 4 && slide <= 8;
    if (every && video) checkPage(false);
    checkPage(video);
  }
}

it('exports repeated video stills from the hidden desktop print window', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deckwerk-pdf-'));
  const deck = join(dir, 'deck');
  const files = [join(dir, 'slides.pdf'), join(dir, 'builds.pdf')];
  const dialogs = join(dir, 'dialogs.json');
  const appDir = join(dir, 'app');
  try {
    await cp('decks/demo-deck', deck, { recursive: true });
    const source = join(deck, 'deck.json');
    const demo: Deck = JSON.parse(await readFile(source, 'utf8'));
    const slide = demo.slides[1];
    const video = slide.elements.find((e) => e.type === 'video')!;
    const image = demo.slides[2].elements.find((e) => e.type === 'image')!;
    // Five slides reuse the same frame, enough to fill the four still workers
    // and require a second batch. Each clip appears only on click.
    demo.slides = Array.from({ length: 27 }, (_, i) => {
      const id = 'video-' + i;
      const show = i >= 3 && i < 8;
      return {
        ...slide, id: 'slide-' + i,
        elements: [
          { ...image, id: 'image-' + i, x: 0, y: 0, w: 480, h: 360 },
          ...(show ? [{ ...video, id, x: 640, y: 0 }] : []),
        ],
        timeline: show ? [{
          ...slide.timeline[0], id: 'build-' + i,
          action: { ...slide.timeline[0].action, target: id },
        }] : [],
      };
    });
    await writeFile(source, JSON.stringify(demo));
    await writeFile(dialogs, JSON.stringify(files.map(filePath => ({ filePath }))));
    await materializeDesktopApp(appDir, 'deckwerk-pdf-test');
    // Hide only the editor. DECKWERK_HEADLESS_TEST disables throttling and
    // turns on offscreen rendering, masking stalls in the real print window.
    const manifest = join(appDir, 'package.json');
    const pkg = JSON.parse(await readFile(manifest, 'utf8'));
    await writeFile(join(appDir, 'hidden.mjs'), `
      import { app } from 'electron';
      app.once('browser-window-created', (_, editor) => { editor.show = () => {}; });
      app.on('browser-window-created', (_, win) => {
        const contents = win.webContents;
        contents.once('did-start-navigation', ({ url }) => {
          if (url.includes('/print/')) {
            console.log('PDF window: offscreen=' + contents.isOffscreen()
              + ', throttled=' + contents.getBackgroundThrottling());
          }
        });
      });
      await import('./out/main/index.js');
    `);
    await writeFile(manifest, JSON.stringify({ ...pkg, main: 'hidden.mjs' }));
    const app = await launchDesktopApp(appDir, [deck], {
      visible: true,
      profileDir: join(dir, 'profile'),
      env: { DECKWERK_TEST_DIALOGS: dialogs },
    });
    let editor: Cdp | undefined;
    try {
      const target = await findTarget(app.debugPort, isEditorTarget, app.log);
      editor = await Cdp.connect(target.webSocketDebuggerUrl!);
      await eventually(() => editor!.evaluate<boolean>(`window.api.getDeck().then(s => s?.dir === ${JSON.stringify(deck)} && Boolean(document.querySelector('#canvas [data-element-id="image-0"]')))`),
        'desktop editor did not open the demo deck');
      for (const [index, pdf] of files.entries()) {
        const every = index === 1;
        const compact = await editor.evaluate<boolean>(`[...document.querySelectorAll('.shape-menu-trigger')]
          .some(t => t.textContent.trim() === 'File' && t.getClientRects().length)`);
        await editor.clickByText('.shape-menu-trigger', compact ? 'File' : 'Save As…');
        await editor.clickByText('.shape-menu-item', compact ? 'Export PDF…' : 'PDF…');
        if (every) await editor.click('.pdf-export-dialog input');
        await editor.click('.pdf-export-dialog .primary');
        const status = await eventually(() => editor!.evaluate<string>("document.querySelector('#status').textContent"),
          'PDF export did not finish', (text) => text.includes(pdf) || text.includes('PDF export failed'), 55_000);
        expect(status).toContain('PDF saved to ' + pdf);
        const bytes = await readFile(pdf);
        expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
        expect(bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(every ? 32 : 27);
        checkPages(pdf, every);
      }
      // Small demo frames can decode even without a compositor. Check the
      // production window itself so the regression fails on fast machines too.
      expect(app.log().split('\n').find(line => line.startsWith('PDF window:')))
        .toBe('PDF window: offscreen=true, throttled=false');
    } finally {
      editor?.close();
      await stopBrowser(app.process);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}, 150_000);
