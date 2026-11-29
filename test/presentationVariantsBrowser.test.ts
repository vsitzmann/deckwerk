import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { loadDeck, saveDeck } from '../src/main/deckStore.js';
import { exportPlayerDir } from '../src/main/exportPlayer.js';
import { emptyDeck, parseDeck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, launchBrowser, stopBrowser, type RunningBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp, type RunningApp } from './support/desktopApp.js';

it.skipIf(!electronBinary)('creates and presents a variant, exporting selected variants to web and PDF', async () => {
  const root = await mkdtemp(join(tmpdir(), 'presentation-variants-'));
  const appDir = join(root, 'app');
  const deckDir = join(root, 'Talk');
  const webDir = join(root, 'web');
  const pdfDir = join(root, 'pdfs');
  const dialogs = join(root, 'dialogs.json');
  let app: RunningApp | null = null;
  let browser: RunningBrowser | null = null;
  let editor: Cdp | null = null;
  let audience: Cdp | null = null;
  let web: Cdp | null = null;
  try {
    await Promise.all([appDir, deckDir, pdfDir].map((path) => mkdir(path)));
    await saveDeck(deckDir, parseDeck({
      ...emptyDeck('Variants test'),
      slides: ['Introduction', 'Details'].map((text, index) => ({
        id: `slide-${index}`,
        elements: [{
          id: `text-${index}`, type: 'text', x: 200, y: 200, w: 900, h: 180, html: text,
        }],
      })),
    }));
    await writeFile(dialogs, JSON.stringify([{ filePath: webDir }, { filePaths: [pdfDir] }]));
    const [, playerDir] = await Promise.all([
      materializeDesktopApp(appDir, 'deckwerk-variants-test'),
      exportPlayerDir(),
    ]);
    app = await launchDesktopApp(appDir, [deckDir], {
      profileDir: join(root, 'editor-profile'),
      env: { DECKWERK_TEST_DIALOGS: dialogs, DECKWERK_EXPORT_PLAYER_DIR: playerDir },
    });
    const editorTarget = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(editorTarget.webSocketDebuggerUrl!);
    const slideIds = () => editor!.evaluate<string[]>(
      "[...document.querySelectorAll('.rail-item[data-slide-id]')].map((row) => row.dataset.slideId)",
    );
    await eventually(slideIds, 'editor did not open the deck', (ids) => ids.length === 2);
    await editor.click('.variant-picker button');
    await editor.clickByText('.shape-menu-item', 'New variant…');
    await editor.typeInto('.confirm-dialog input', 'Recap');
    await eventually(
      () => editor!.evaluate<string>("document.querySelector('.variant-picker button').getAttribute('aria-label')"),
      'the new variant did not become active',
      (label) => label === 'Variants · Recap',
    );

    await editor.click('.rail-item[data-slide-id="slide-0"]');
    await editor.key('Delete', 46);
    await eventually(slideIds, 'the shared slide did not leave the Recap order',
      (ids) => JSON.stringify(ids) === '["slide-1"]');

    await editor.clickByText('button', 'Present');
    const target = await findTarget(app.debugPort, (item) => item.url.includes('/present/index.html'), app.log);
    audience = await Cdp.connect(target.webSocketDebuggerUrl!);
    await eventually(
      () => audience!.evaluate<boolean>(`!!document.querySelector('#root [data-element-id="text-1"]')`),
      'the audience did not open on the Recap variant',
      Boolean,
    );

    async function openExport(label: string): Promise<void> {
      if (await editor!.evaluate<boolean>(`!!document.querySelector('.toolbar-expanded-file-actions .shape-menu-trigger')?.offsetWidth`)) {
        await editor!.clickByText('.toolbar-expanded-file-actions button', 'Save As…');
        await editor!.clickByText('.shape-menu-item', `${label}…`);
      } else {
        await editor!.click('.toolbar-compact-file-action .shape-menu-trigger');
        await editor!.clickByText('.shape-menu-item', `Export ${label}…`);
      }
    }

    await openExport('Web');
    await editor.click('.web-export-dialog input[value="base"]');
    await editor.clickByText('.web-export-dialog button', 'Export');
    const webPage = join(webDir, 'index.html');
    await eventually(() => readFile(webPage, 'utf8').catch(() => ''), 'web export did not write its variant list',
      (html) => html.includes('__DECK_VARIANTS__'));

    browser = await launchBrowser(pathToFileURL(webPage).href, join(root, 'web-profile'));
    const webTarget = await findTarget(browser.debugPort, (item) => item.url.startsWith('file:'), browser.log);
    web = await Cdp.connect(webTarget.webSocketDebuggerUrl!);
    const selector = '.export-variant-control select';
    await eventually(
      () => web!.evaluate<boolean>(`!!document.querySelector('#root [data-element-id="text-1"]')`),
      'the export did not start in the selected Recap variant',
      Boolean,
    );
    await web.choose(selector, 'base');
    await web.evaluate('document.activeElement.blur()');
    await web.key('Home', 36);
    await eventually(
      () => web!.evaluate<boolean>(`!!document.querySelector('#root [data-element-id="text-0"]')`),
      'switching to Base did not expose its introduction',
      Boolean,
    );

    await openExport('PDF');
    await editor.click('.pdf-export-dialog input[value="base"]');
    await editor.clickByText('.pdf-export-dialog button', 'Export');
    for (const filename of ['1-Recap.pdf', '2-Base.pdf']) {
      await eventually(
        () => readFile(join(pdfDir, filename), 'utf8').catch(() => ''),
        `${filename} was not written`,
        (contents) => contents.startsWith('%PDF'),
      );
    }
    const deck = await loadDeck(deckDir);
    expect(deck.slides.map((slide) => slide.id)).toEqual(['slide-0', 'slide-1']);
    expect(deck.variants).toEqual([{ id: expect.any(String), name: 'Recap', slideIds: ['slide-1'] }]);
  } finally {
    web?.close();
    audience?.close();
    editor?.close();
    await stopBrowser(browser?.process ?? null);
    await stopBrowser(app?.process ?? null);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 150_000);
