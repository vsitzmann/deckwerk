import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deck } from '../src/shared/deck.js';
import { expect, it } from 'vitest';
import { Cdp, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

it('exports repeated video stills from the hidden desktop print window', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deckwerk-pdf-'));
  const deck = join(dir, 'deck');
  const pdf = join(dir, 'slides.pdf');
  const dialogs = join(dir, 'dialogs.json');
  const appDir = join(dir, 'app');
  try {
    await cp('decks/demo-deck', deck, { recursive: true });
    const source = join(deck, 'deck.json');
    const demo: Deck = JSON.parse(await readFile(source, 'utf8'));
    const slide = demo.slides[1];
    const video = slide.elements.find((e) => e.type === 'video')!;
    demo.slides = Array.from({ length: 5 }, (_, i) => ({
      ...slide, id: 'slide-' + i, timeline: [], elements: [{ ...video, id: 'video-' + i }],
    }));
    await writeFile(source, JSON.stringify(demo));
    await writeFile(dialogs, JSON.stringify([{ filePath: pdf }]));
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
      await eventually(() => editor!.evaluate<boolean>(`window.api.getDeck().then(s => s?.dir === ${JSON.stringify(deck)})`),
        'desktop editor did not open the demo deck');
      const compact = await editor.evaluate<boolean>(`[...document.querySelectorAll('.shape-menu-trigger')]
        .some(t => t.textContent.trim() === 'File' && t.getClientRects().length)`);
      await editor.clickByText('.shape-menu-trigger', compact ? 'File' : 'Save As…');
      await editor.clickByText('.shape-menu-item', compact ? 'Export PDF…' : 'PDF…');
      await editor.click('.pdf-export-dialog .primary');
      const status = await eventually(() => editor!.evaluate<string>("document.querySelector('#status').textContent"),
        'PDF export did not finish', (text) => /PDF (saved|export failed)/.test(text), 55_000);
      expect(status).toContain('PDF saved to ' + pdf);
      const bytes = await readFile(pdf);
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(5);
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
}, 90_000);
