import { afterEach, describe, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDeck, type SlideElement } from '../src/shared/deck.js';
import { audioPlayBuild } from '../src/shared/audio.js';
import { saveDeck } from '../src/main/deckStore.js';
import { startCollabServer, type RunningCollabServer } from '../src/server/collabServer.js';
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
 * A sound on a presented slide, through the real Present control and real
 * clicks: its build starts it, its own play button and waveform play, pause
 * and seek it without advancing the talk, leaving the slide stops it, and
 * stepping back onto the slide never makes a sound.
 *
 * Playback is read from `currentTime` moving, as presentPlaysDeck reads video.
 */

const DECK_ID = 'audio-present';

let workDir = '';
let server: RunningCollabServer | null = null;
let browser: RunningBrowser | null = null;
let editor: Cdp | null = null;

afterEach(async () => {
  editor?.close();
  editor = null;
  await stopBrowser(browser?.process ?? null);
  browser = null;
  await server?.close();
  server = null;
  if (workDir) await rm(workDir, { recursive: true, force: true });
  workDir = '';
});

function sound(id: string, over: Record<string, unknown>): SlideElement {
  return {
    id, type: 'audio', x: 600, y: 420, w: 720, h: 160, rot: 0, z: 2, opacity: 1,
    class: [], style: {}, src: 'assets/tone.mp3', display: 'waveform',
    controls: true, autoplay: false, loop: false, start: 0, end: null,
    ...over,
  } as SlideElement;
}

const PRESENT_DOC = `(() => {
  const frame = document.querySelector('iframe[src*="present.html"]');
  return frame && frame.contentDocument ? frame : null;
})()`;

/** Where a node of the presented slide is, in the editor tab's own coordinates. */
const centreOf = (selector: string, fx = 0.5) => `(() => {
  const frame = ${PRESENT_DOC};
  const node = frame?.contentDocument?.querySelector(${JSON.stringify(selector)});
  if (!node) return null;
  const outer = frame.getBoundingClientRect();
  const inner = node.getBoundingClientRect();
  return { x: outer.left + inner.left + inner.width * ${fx}, y: outer.top + inner.top + inner.height / 2 };
})()`;

/** What the audience's slide shows and what the clip is doing. */
const STATE = `(() => {
  const frame = ${PRESENT_DOC};
  const doc = frame?.contentDocument;
  const audio = doc?.querySelector('[data-element-id="voice"] audio');
  const hidden = doc?.querySelector('[data-element-id="quiet"] .audio-body');
  return {
    slide: doc?.querySelector('[data-element-id="second-title"]') ? 2 : doc?.querySelector('[data-element-id="voice"]') ? 1 : 0,
    paused: audio ? audio.paused : null,
    time: audio ? audio.currentTime : null,
    quietVisibility: hidden ? frame.contentWindow.getComputedStyle(hidden).visibility : null,
  };
})()`;

interface PresentState { slide: number; paused: boolean | null; time: number | null; quietVisibility: string | null }

describe.skipIf(!electronBinary)('a sound while presenting', () => {
  it('plays from its build and its own controls, and stops with its slide', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'audio-present-'));
    const decksRoot = join(workDir, 'decks');
    const deckDir = join(decksRoot, DECK_ID);
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await mkdir(profileDir, { recursive: true });
    await copyFile(join(process.cwd(), 'test/fixtures/media/tone.mp3'), join(deckDir, 'assets', 'tone.mp3'));

    const deck = emptyDeck('Sound');
    deck.slides[0].elements.push(
      sound('voice', {}),
      // An icon without controls is not there while presenting.
      sound('quiet', { display: 'icon', controls: false, x: 100, y: 100, w: 120, h: 120 }),
    );
    deck.slides[0].timeline.push(audioPlayBuild('voice'));
    deck.slides.push({
      ...structuredClone(deck.slides[0]),
      id: 'second',
      elements: [{
        id: 'second-title', type: 'text', x: 160, y: 120, w: 1600, h: 160, rot: 0, z: 1, opacity: 1,
        class: ['role-title'], style: {}, html: 'Next', align: 'center', valign: 'middle',
      } as SlideElement],
      timeline: [],
    });
    await saveDeck(deckDir, deck);
    await writeFile(join(deckDir, 'theme.css'), '.slide { background: #ffffff; color: #101010; }\n', 'utf8');

    server = await startCollabServer({ rootDir: decksRoot, clientDir: await collabClientDir(), host: '127.0.0.1', port: 0 });
    browser = await launchBrowser(`http://127.0.0.1:${server.port}/?deck=${DECK_ID}&name=Sound`, profileDir);
    const target = await findTarget(
      browser.debugPort,
      (t) => t.url.includes(`deck=${DECK_ID}`) && !t.url.includes('present.html'),
      browser.log,
    );
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    await eventually(async () => editor!.evaluate<number>('window.store?.get().deck.slides.length ?? 0'),
      'the editor never loaded the deck', (count) => count === 2);

    await editor.clickByText('#toolbar button', 'Present', 'Present');
    const read = () => editor!.evaluate<PresentState>(STATE);
    const arrived = await eventually(read, 'the presentation never showed the sound', (state) => state.slide === 1 && state.paused !== null);
    // Arriving at the slide plays nothing: the sound waits for its build.
    expect(arrived).toMatchObject({ slide: 1, paused: true, time: 0, quietVisibility: 'hidden' });

    const at = async (selector: string, fx?: number) => {
      const point = await editor!.evaluate<{ x: number; y: number } | null>(centreOf(selector, fx));
      if (!point) throw new Error(`nothing at ${selector}`);
      return point;
    };
    const clickSlide = async () => {
      const corner = await editor!.evaluate<{ x: number; y: number }>(`(() => {
        const frame = ${PRESENT_DOC};
        const box = frame.contentDocument.querySelector('.slide').getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        return { x: outer.left + box.left + box.width * 0.9, y: outer.top + box.top + box.height * 0.9 };
      })()`);
      await editor!.clickAt(corner.x, corner.y);
    };
    const playing = (state: PresentState) => state.paused === false;

    // The click build starts it, and it really runs.
    await clickSlide();
    const started = await eventually(read, 'the build never started the sound', playing);
    const moved = await eventually(read, 'the sound never advanced', (state) => (state.time ?? 0) > (started.time ?? 0) + 0.2);
    expect(moved.slide).toBe(1);

    // Its own button pauses it, and the press does not advance the talk.
    const button = await at('[data-element-id="voice"] .audio-play');
    await editor.clickAt(button.x, button.y);
    const paused = await eventually(read, 'the play button never paused the sound', (state) => state.paused === true);
    expect(paused.slide).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await read()).time).toBeCloseTo(paused.time ?? 0, 1);

    // A press on the waveform seeks there, still on this slide.
    const wave = await at('[data-element-id="voice"] .audio-wave', 0.8);
    await editor.clickAt(wave.x, wave.y);
    const sought = await eventually(read, 'the waveform never sought', (state) => Math.abs((state.time ?? 0) - 2.4) < 0.25);
    expect(sought).toMatchObject({ slide: 1, paused: true });

    // And the button plays it again from there.
    await editor.clickAt(button.x, button.y);
    const resumed = await eventually(read, 'the play button never resumed the sound', playing);

    // An edit to the slide while it plays redraws the slide, and the sound
    // carries on from where it was rather than stopping or starting over.
    await editor.evaluate(`window.store.commit((deck) => { deck.slides[0].elements[1].x += 40; }, { label: 'Nudge' })`);
    await eventually(
      () => editor!.evaluate<number | null>(`(() => {
        const node = ${PRESENT_DOC}?.contentDocument?.querySelector('[data-element-id="quiet"]');
        return node ? parseFloat(node.style.left) : null;
      })()`),
      'the edit never reached the presentation',
      (left) => left === 140,
    );
    const carried = await read();
    expect(carried.paused).toBe(false);
    expect(carried.time ?? 0).toBeGreaterThanOrEqual(resumed.time ?? 0);

    // Leaving the slide stops it.
    await editor.evaluate(`(() => { const frame = ${PRESENT_DOC}; frame.contentWindow.__voice = frame.contentDocument.querySelector('[data-element-id="voice"] audio'); })()`);
    await clickSlide();
    await eventually(read, 'the talk never moved on', (state) => state.slide === 2);
    const left = await eventually(
      () => editor!.evaluate<boolean | null>(`(() => ${PRESENT_DOC}?.contentWindow?.__voice?.paused ?? null)()`),
      'the sound kept playing after its slide was left',
      (value) => value === true,
    );
    expect(left).toBe(true);

    // Stepping back onto it, to the step that played it, makes no sound.
    await editor.key('ArrowLeft', 37);
    const back = await eventually(read, 'the talk never stepped back', (state) => state.slide === 1 && state.paused !== null);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect({ ...back, ...(await read()) }).toMatchObject({ slide: 1, paused: true });
  }, 120_000);
});

describe.skipIf(electronBinary)('a sound while presenting (skipped)', () => {
  it('needs Electron', () => {
    expect(electronBinary).toBe('');
  });
});
