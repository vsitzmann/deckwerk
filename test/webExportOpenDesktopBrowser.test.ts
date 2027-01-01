import { type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDeck, loadDeck, saveDeck } from '../src/main/deckStore.js';
import { exportDeck } from '../src/main/exportDeck.js';
import { emptyDeck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

/**
 * Open on a web export folder: the folder has no deck.json, so instead of
 * failing, Open asks where to save it as an editable presentation and opens
 * that. Driven through the welcome screen's Open card and the real IPC handler, with
 * the two native panels answered by DECKWERK_TEST_DIALOGS.
 */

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

describe.skipIf(!electronBinary)('Open on a web export folder', () => {
  it('asks where to save it and opens the resulting deck', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-web-export-open-'));

    // A real export of a real deck, made with a stub player: what is under
    // test is the folder's shape, not the player.
    const player = join(workDir, 'player');
    await mkdir(player, { recursive: true });
    await writeFile(join(player, 'player.js'), '// not loaded\n');
    const savedPlayer = process.env.DECKWERK_EXPORT_PLAYER_DIR;
    process.env.DECKWERK_EXPORT_PLAYER_DIR = player;
    const source = join(workDir, 'Talk');
    const exported = join(workDir, 'Talk-web');
    try {
      await createDeck(source, 'Talk');
      const deck = emptyDeck('Exported talk');
      deck.slides.push({ ...structuredClone(deck.slides[0]), id: 'second-slide', name: 'Slide 2' });
      await saveDeck(source, deck);
      await exportDeck(source, await loadDeck(source), exported);
    } finally {
      if (savedPlayer === undefined) delete process.env.DECKWERK_EXPORT_PLAYER_DIR;
      else process.env.DECKWERK_EXPORT_PLAYER_DIR = savedPlayer;
    }
    expect(existsSync(join(exported, 'deck.json'))).toBe(false);

    const restored = join(workDir, 'Restored talk');
    const dialogQueue = join(workDir, 'dialogs.json');
    await writeFile(dialogQueue, JSON.stringify([{ filePaths: [exported] }, { filePath: restored }]), 'utf8');

    const profileDir = join(workDir, 'electron-profile');
    await mkdir(profileDir, { recursive: true });
    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-web-export-open-test');
    const app = await launchDesktopApp(appDir, [], { profileDir, env: { DECKWERK_TEST_DIALOGS: dialogQueue } });
    appProcess = app.process;
    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);

    const openCard = '.welcome-action[data-action="open"]';
    await eventually(
      async () => editor!.evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(openCard)})?.getClientRects().length)`),
      `the welcome screen never showed\n${app.log()}`,
    );
    await editor.click(openCard, 'welcome Open presentation');
    await eventually(
      async () => editor!.evaluate<boolean>(`window.api.getDeck().then(
        (session) => session?.dir === ${JSON.stringify(restored)} && session.deck.slides.length === 2
      )`),
      `Open did not turn the web export into a deck\n${app.log()}`,
    );

    const opened = await loadDeck(restored);
    expect(opened.title).toBe('Exported talk');
    expect(opened.slides.map((slide) => slide.id)).toContain('second-slide');
    // The export itself is left as it was.
    expect(existsSync(join(exported, 'deck.json'))).toBe(false);
  }, 180_000);
});
