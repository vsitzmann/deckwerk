import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { saveDeck } from '../src/main/deckStore.js';
import { emptyDeck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

it.skipIf(!electronBinary)('pastes BibTeX into a deck and preserves an external edit on a save conflict', {
  timeout: 120_000,
}, async () => {
  const work = await mkdtemp(join(tmpdir(), 'deckwerk-desktop-bibliography-'));
  const appDir = join(work, 'app');
  const deckDir = join(work, 'deck');
  const profileDir = join(work, 'profile');
  const bibliography = join(deckDir, 'references.bib');
  let app: Awaited<ReturnType<typeof launchDesktopApp>> | null = null;
  let cdp: Cdp | null = null;
  try {
    await mkdir(appDir);
    await mkdir(profileDir);
    await materializeDesktopApp(appDir, 'deckwerk-bibliography-test');
    await saveDeck(deckDir, emptyDeck('Bibliography'));
    app = await launchDesktopApp(appDir, [deckDir], { profileDir });
    const target = await findTarget(app.debugPort, isEditorTarget, app.log, 20_000);
    const editor = cdp = await Cdp.connect(target.webSocketDebuggerUrl!);
    await eventually(() => editor.evaluate<boolean>(`window.api.getDeck().then(
      (session) => session?.dir === ${JSON.stringify(deckDir)}
        && Boolean(document.querySelector('#canvas .slide'))
        && !document.body.classList.contains('welcome-mode')
    )`), 'desktop opens the fixture');
    const lookupError = await editor.evaluate<string>(`window.api.lookupBibliography('not an identifier')
      .then(() => '', error => error.message)`);
    expect(lookupError).toContain('Enter a DOI');
    await editor.call('Page.bringToFront');
    await editor.click('.text-insert-trigger');
    await editor.clickByText('.shape-menu-item', 'Citation…');
    await eventually(() => editor.evaluate<boolean>(
      '[...document.querySelectorAll(".citation-tabs button")].some(b => b.textContent === "BibTeX" && !b.disabled)'),
    'bibliography loads before editing');
    await editor.clickByText('.citation-tabs button', 'BibTeX');
    const entry = '@article{paper, title={A paper from the clipboard}}';
    await editor.click('.bibliography-code');
    await editor.call('Input.insertText', { text: entry });
    await editor.clickByText('.bibliography-raw button', 'Save BibTeX');
    await eventually(async () => (await readFile(bibliography, 'utf8').catch(() => '')) === entry,
      'the editor creates references.bib beside deck.json');
    await eventually(() => editor.evaluate<boolean>(
      'document.querySelector(".bibliography-raw button")?.disabled === false'), 'first save finishes');

    const external = `${entry}\n@book{other, title={Another source}}`;
    await writeFile(bibliography, external, 'utf8');
    await editor.click('.bibliography-code');
    await editor.call('Input.insertText', { text: '\n@book{draft, title={Unsaved draft}}' });
    await editor.clickByText('.bibliography-raw button', 'Save BibTeX');
    await eventually(() => editor.evaluate<boolean>(
      'document.querySelector(".citation-library-status")?.textContent.includes("changed on disk") ?? false'),
    'the editor reports the file conflict');
    expect(await readFile(bibliography, 'utf8')).toBe(external);
    expect(await editor.evaluate('document.querySelector(".bibliography-code")?.value')).toContain('@book{draft');
  } finally {
    cdp?.close();
    await stopBrowser(app?.process ?? null);
    await rm(work, { recursive: true, force: true });
  }
});
