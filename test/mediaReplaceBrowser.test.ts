import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { importAsset, loadDeck, saveDeck } from '../src/main/deckStore.js';
import { getFfmpegPath } from '../src/main/ffmpeg.js';
import { startCollabServer, type RunningCollabServer } from '../src/server/collabServer.js';
import { DECK_VERSION, parseDeck, type Deck } from '../src/shared/deck.js';
import {
  Cdp,
  electronBinary,
  eventually,
  findTarget,
  launchBrowser,
  stopBrowser,
  type RunningBrowser,
} from './support/browserSession.js';
import { collabClientDir } from './support/collabClient.js';

/**
 * Replacing media in the browser collab client, the way a person does it:
 * right-click "Replace…" on one picture, the Media panel's "Replace…" for
 * every use (and one Undo putting it all back), "Find…" on a file that has
 * gone missing, and a file of the wrong kind refused before it uploads. A
 * second person in the same deck sees each swap.
 *
 * The file chooser is the platform's; the test hands its input a file over
 * CDP (`DOM.setFileInputFiles`), exactly what the chooser would do.
 */

const execFileAsync = promisify(execFile);
const DECK_ID = 'replace';
const MP4 = join(process.cwd(), 'decks', 'demo-deck', 'assets', 'testclip.mp4');
const MOD = process.platform === 'darwin' ? 4 : 2;

interface Snapshot {
  status: string;
  slides: Array<{ background: string | null; elements: Array<Record<string, unknown>> }>;
}

let workDir = '';
let deckDir = '';
let files: { old: string; same: string; square: string } = { old: '', same: '', square: '' };
let oldSrc = '';
let server: RunningCollabServer | null = null;
let browser: RunningBrowser | null = null;
let editor: Cdp | null = null;
let second: Cdp | null = null;
let secondBrowser: RunningBrowser | null = null;

afterEach(async () => {
  second?.close();
  second = null;
  await stopBrowser(secondBrowser?.process ?? null);
  secondBrowser = null;
  editor?.close();
  editor = null;
  await stopBrowser(browser?.process ?? null);
  browser = null;
  await server?.close();
  server = null;
  if (workDir) await rm(workDir, { recursive: true, force: true });
  workDir = '';
});

async function solidPng(path: string, color: string, w: number, h: number): Promise<string> {
  await execFileAsync(getFfmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}`,
    '-frames:v', '1', path,
  ]);
  return path;
}

const BOX = { rot: 0, z: 1, w: 640, h: 360 };

/**
 * A deck using one red 16:9 picture three ways: two objects on slide 1
 * (`a` cropped, `b` plain) and as slide 2's background. `extra` adds objects
 * to slide 1.
 */
async function openDeck(extra: unknown[] = []): Promise<void> {
  workDir = await mkdtemp(join(tmpdir(), 'media-replace-'));
  const decksRoot = join(workDir, 'decks');
  deckDir = join(decksRoot, DECK_ID);
  const sources = join(workDir, 'sources');
  await mkdir(deckDir, { recursive: true });
  await mkdir(sources, { recursive: true });
  files = {
    old: await solidPng(join(sources, 'chart.png'), 'red', 320, 180),
    same: await solidPng(join(sources, 'chart-v2.png'), 'blue', 320, 180),
    square: await solidPng(join(sources, 'logo.png'), 'green', 200, 200),
  };
  oldSrc = (await importAsset(deckDir, files.old)).src;
  const deck: Deck = parseDeck({
    version: DECK_VERSION,
    title: 'Replace',
    canvas: { w: 1920, h: 1080 },
    theme: 'theme.css',
    slides: [
      {
        id: 'slide-1',
        name: 'One',
        elements: [
          { id: 'a', type: 'image', x: 100, y: 100, ...BOX, src: oldSrc, alt: 'chart.png', sourceBox: { x: -40, y: -20, w: 720, h: 405 } },
          { id: 'b', type: 'image', x: 900, y: 100, ...BOX, src: oldSrc, alt: 'Quarterly results' },
          ...extra,
        ],
      },
      { id: 'slide-2', name: 'Two', background: { color: null, image: oldSrc } },
    ],
  });
  await saveDeck(deckDir, deck);
  await writeFile(join(deckDir, 'theme.css'), '.slide { background: #ffffff; }\n', 'utf8');

  server = await startCollabServer({ rootDir: decksRoot, clientDir: await collabClientDir(), host: '127.0.0.1', port: 0 });
  const profileDir = join(workDir, 'profile');
  await mkdir(profileDir, { recursive: true });
  browser = await launchBrowser(`http://127.0.0.1:${server.port}/?deck=${DECK_ID}&name=Replacer`, profileDir);
  const target = await findTarget(
    browser.debugPort,
    (t) => t.url.includes(`deck=${DECK_ID}`) && !t.url.includes('present.html'),
    browser.log,
  );
  editor = await Cdp.connect(target.webSocketDebuggerUrl!);
  // No real file chooser: one left open blocks pop-ups; the tests hand the input its file.
  await editor.call('Page.enable');
  await editor.call('Page.setInterceptFileChooserDialog', { enabled: true });
  await eventually(async () => editor!.evaluate<boolean>(`(() => (
    document.getElementById('status')?.textContent?.includes('connected as Replacer') === true
    && Boolean(document.querySelector('#canvas .slide [data-element-id="a"]'))
  ))()`), 'the editor did not finish connecting');
}

/** A second person in the same deck, in their own browser. */
async function openSecond(): Promise<Cdp> {
  const profileDir = join(workDir, 'profile-second');
  await mkdir(profileDir, { recursive: true });
  secondBrowser = await launchBrowser(`http://127.0.0.1:${server!.port}/?deck=${DECK_ID}&name=Watcher`, profileDir);
  const target = await findTarget(
    secondBrowser.debugPort,
    (t) => t.url.includes(`deck=${DECK_ID}`) && !t.url.includes('present.html'),
    secondBrowser.log,
  );
  second = await Cdp.connect(target.webSocketDebuggerUrl!);
  await eventually(async () => second!.evaluate<boolean>(
    `document.getElementById('status')?.textContent?.includes('connected as Watcher') === true`),
  'the second person did not connect');
  return second;
}

async function snapshot(cdp: Cdp = editor!): Promise<Snapshot> {
  return cdp.evaluate<Snapshot>(`(() => ({
    status: document.getElementById('status')?.textContent ?? '',
    slides: window.store.get().deck.slides.map((slide) => ({
      background: slide.background.image,
      elements: slide.elements.map((el) => ({ ...el })),
    })),
  }))()`);
}

function el(state: Snapshot, id: string): Record<string, unknown> {
  const found = state.slides.flatMap((slide) => slide.elements).find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no element ${id}`);
  return found;
}

/** Give the open file chooser a file, as picking it would. */
async function chooseFile(path: string): Promise<void> {
  const nodeId = await eventually(async () => {
    const document = await editor!.call('DOM.getDocument');
    const found = await editor!.call('DOM.querySelector', {
      nodeId: document.root.nodeId,
      selector: 'input[data-media-replace-input]',
    });
    return found.nodeId as number;
  }, 'no file chooser opened', (id) => id > 0);
  await editor!.call('DOM.setFileInputFiles', { nodeId, files: [path] });
}

/** Answer the question right-click Replace… asks when the file is used elsewhere too. */
async function answer(label: 'Only this one' | 'Everywhere'): Promise<string> {
  const text = await eventually(async () => editor!.evaluate<string>(
    `document.querySelector('.confirm-dialog')?.textContent ?? ''`), 'Replace… did not ask', (t) => t.length > 0);
  await editor!.clickByText('.confirm-dialog button', label);
  return text;
}

async function openMediaPanel(): Promise<void> {
  await editor!.evaluate(`[...document.querySelectorAll('button')]
    .find((b) => b.title === "The deck's images, videos and web pages").click()`);
  await eventually(async () => editor!.evaluate<boolean>(
    `Boolean(document.querySelector('.media-item .media-replace'))`), 'the Media panel did not open');
}

/** Click a Media panel row's Replace…/Find… button for a file. */
async function clickRowAction(srcPart: string, label: 'Replace…' | 'Find…'): Promise<void> {
  const clicked = await eventually(async () => editor!.evaluate<boolean>(`(() => {
    const row = [...document.querySelectorAll('.media-item')].find((r) => r.dataset.mediaSrc.includes(${JSON.stringify(srcPart)}));
    const button = row?.querySelector('.media-replace');
    if (!button || button.textContent !== ${JSON.stringify(label)} || button.disabled) return false;
    button.click();
    return true;
  })()`), `no ${label} on the ${srcPart} row`, (done) => done);
  expect(clicked).toBe(true);
}

async function serverDeck(): Promise<Deck> {
  return loadDeck(deckDir);
}

describe.skipIf(!electronBinary)('replacing media in the browser', () => {
  it('right-click Replace… changes only that picture, and its box stays put', async () => {
    await openDeck();
    const watcher = await openSecond();
    const before = await snapshot();

    await editor!.rightClick('#canvas [data-element-id="b"]', 'picture b');
    await editor!.clickByText('#ctx-menu button', 'Replace…');
    await chooseFile(files.square);
    // The file is used three times, so it asks first.
    expect(await answer('Only this one')).toContain('also used 2 more times (3 uses on 2 slides)');

    const after = await eventually(async () => snapshot(), 'the picture was not replaced',
      (state) => String(el(state, 'b').src).includes('logo'));
    const b = el(after, 'b');
    expect([b.x, b.y, b.w, b.h]).toEqual([900, 100, 640, 360]);
    // Its own description stays; the other uses of the old file stay.
    expect(b.alt).toBe('Quarterly results');
    expect(el(after, 'a').src).toBe(oldSrc);
    expect(after.slides[1].background).toBe(oldSrc);
    expect(after.status).toContain('Replaced chart.png with logo.png');
    expect(el(before, 'a')).toEqual(el(after, 'a'));

    // The other person, and the server's copy, see the swap.
    await eventually(async () => String(el(await snapshot(watcher), 'b').src), 'the second person never saw it',
      (src) => src.includes('logo'));
    await eventually(async () => {
      const deck = await serverDeck();
      return deck.slides[0].elements.find((candidate) => candidate.id === 'b') as { src: string } | undefined;
    }, 'the server did not save it', (saved) => Boolean(saved?.src.includes('logo')));
  }, 120_000);

  it('someone presenting sees the replaced picture without reloading', async () => {
    await openDeck();
    const profileDir = join(workDir, 'profile-audience');
    await mkdir(profileDir, { recursive: true });
    secondBrowser = await launchBrowser(`http://127.0.0.1:${server!.port}/present.html?deck=${DECK_ID}&slide=1`, profileDir);
    const target = await findTarget(secondBrowser.debugPort, (t) => t.url.includes('present.html'), secondBrowser.log);
    second = await Cdp.connect(target.webSocketDebuggerUrl!);
    const shown = () => second!.evaluate<string>(
      `document.querySelector('#stage [data-element-id="b"] img')?.getAttribute('src') ?? ''`);
    await eventually(shown, 'the audience never saw the slide', (src) => src.length > 0);
    const first = await shown();
    // Marks this page, so a reload would show.
    await second.evaluate(`window.__sameAudiencePage = true`);

    await editor!.rightClick('#canvas [data-element-id="b"]', 'picture b');
    await editor!.clickByText('#ctx-menu button', 'Replace…');
    await chooseFile(files.square);
    // The file is used three times, so it asks first.
    expect(await answer('Only this one')).toContain('also used 2 more times (3 uses on 2 slides)');

    const now = await eventually(shown, 'the presentation kept the old picture', (src) => src.length > 0 && src !== first);
    expect(now).not.toBe(first);
    expect(await second.evaluate<boolean>(`window.__sameAudiencePage === true`)).toBe(true);
  }, 120_000);

  it('Media panel Replace… changes every use after confirming, and one Undo puts it all back', async () => {
    await openDeck();
    await openMediaPanel();
    await clickRowAction('chart', 'Replace…');
    await chooseFile(files.same);

    const confirm = await eventually(async () => editor!.evaluate<string>(
      `document.querySelector('.confirm-dialog')?.textContent ?? ''`), 'no confirmation', (text) => text.length > 0);
    expect(confirm).toContain('Replace chart.png?');
    expect(confirm).toContain('3 uses on 2 slides');
    await editor!.clickByText('.confirm-dialog button', 'Replace');

    const after = await eventually(async () => snapshot(), 'not every use was replaced',
      (state) => String(el(state, 'a').src).includes('chart-v2') && String(el(state, 'b').src).includes('chart-v2')
        && String(state.slides[1].background).includes('chart-v2'));
    const a = el(after, 'a');
    // Same shape, so the crop stays; boxes never move.
    expect(a.sourceBox).toEqual({ x: -40, y: -20, w: 720, h: 405 });
    expect([a.x, a.y, a.w, a.h]).toEqual([100, 100, 640, 360]);
    // A description that was the old file name follows the new one.
    expect(a.alt).toBe('chart-v2.png');
    expect(after.status).toContain('Replaced chart.png with chart-v2.png on 2 slides');

    await editor!.chord('z', 'KeyZ', 90, MOD);
    const undone = await eventually(async () => snapshot(), 'one Undo did not restore every use',
      (state) => el(state, 'a').src === oldSrc && el(state, 'b').src === oldSrc && state.slides[1].background === oldSrc);
    expect(el(undone, 'a').alt).toBe('chart.png');
  }, 120_000);

  it('right-click Replace… → Everywhere changes every use', async () => {
    await openDeck();
    await editor!.rightClick('#canvas [data-element-id="a"]', 'picture a');
    await editor!.clickByText('#ctx-menu button', 'Replace…');
    await chooseFile(files.same);
    await answer('Everywhere');
    const after = await eventually(async () => snapshot(), 'not every use was replaced',
      (state) => String(el(state, 'a').src).includes('chart-v2') && String(el(state, 'b').src).includes('chart-v2')
        && String(state.slides[1].background).includes('chart-v2'));
    expect(after.status).toContain('Replaced chart.png with chart-v2.png on 2 slides');
  }, 120_000);

  it('refuses a video for a picture before anything uploads', async () => {
    await openDeck();
    await editor!.rightClick('#canvas [data-element-id="a"]', 'picture a');
    await editor!.clickByText('#ctx-menu button', 'Replace…');
    await chooseFile(MP4);
    const state = await eventually(async () => snapshot(), 'no refusal was shown',
      (s) => s.status.includes('can only be replaced'));
    expect(state.status).toContain('A picture can only be replaced with another picture, not a video.');
    expect(el(state, 'a').src).toBe(oldSrc);
    const assets = (await serverDeck()).slides[0].elements.map((candidate) => (candidate as { src?: string }).src);
    expect(assets).toEqual([oldSrc, oldSrc]);
  }, 120_000);

  it('marks a file gone from assets/ as Missing, and Find… repairs every use', async () => {
    await openDeck();
    await unlink(join(deckDir, oldSrc));
    await openMediaPanel();
    await eventually(async () => editor!.evaluate<boolean>(`(() => {
      const row = [...document.querySelectorAll('.media-item')].find((r) => r.dataset.mediaSrc.includes('chart'));
      return row?.dataset.mediaMissing === 'true' && row.querySelector('.media-missing-tag')?.textContent === 'Missing';
    })()`), 'the missing file was not marked', (marked) => marked);

    // Finding the very same file brings it back under its old name.
    await clickRowAction('chart', 'Find…');
    await chooseFile(files.old);
    const state = await eventually(async () => snapshot(), 'Find… did not report',
      (s) => s.status.includes('Found it'));
    expect(state.status).toContain('Found it: chart.png is back on 2 slides');
    expect(el(state, 'a').src).toBe(oldSrc);
    await readFile(join(deckDir, oldSrc));
    await eventually(async () => editor!.evaluate<boolean>(
      `Boolean(document.querySelector('.media-item[data-media-missing]'))`), 'the Missing tag stayed', (shown) => !shown);
  }, 120_000);

  it('Find… with a different file repairs every use with it', async () => {
    await openDeck();
    await unlink(join(deckDir, oldSrc));
    await openMediaPanel();
    await clickRowAction('chart', 'Find…');
    await chooseFile(files.same);
    const state = await eventually(async () => snapshot(), 'Find… did not repair',
      (s) => String(el(s, 'b').src).includes('chart-v2') && String(s.slides[1].background).includes('chart-v2'));
    expect(state.status).toContain('Found chart.png: chart-v2.png now shows on 2 slides');
  }, 120_000);

  it('does not mark a just-added file as Missing', async () => {
    await openDeck();
    await openMediaPanel();
    // Undo history aside, nothing is missing in a fresh deck at any point.
    const flashes = await editor!.evaluate<number>(`new Promise((resolve) => {
      let seen = 0;
      const observer = new MutationObserver(() => {
        if (document.querySelector('.media-item[data-media-missing]')) seen += 1;
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true });
      setTimeout(() => { observer.disconnect(); resolve(seen); }, 2500);
    })`);
    expect(flashes).toBe(0);
  }, 120_000);
});
