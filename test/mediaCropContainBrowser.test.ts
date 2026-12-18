import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveDeck } from '../src/main/deckStore.js';
import { getFfmpegPath } from '../src/main/ffmpeg.js';
import { startCollabServer, type RunningCollabServer } from '../src/server/collabServer.js';
import { emptyDeck, type Deck } from '../src/shared/deck.js';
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
 * Cropping a picture that does not fill its box leaves it as it was drawn.
 *
 * A portrait photo in a landscape box (what a sideways-stored iPhone photo
 * got when it was dropped) is letterboxed by `contain`. The first crop used to
 * start from the whole box, and a cropped picture is drawn stretched to its
 * crop, so the photo was squashed to the box's shape the moment Edit mask was
 * used — by a handle or by panning — whatever "Keep aspect ratio" said.
 * Turning the mask circular measured the picture afresh and undid it. Real
 * media, the real Edit mask button, real pointer input.
 */
const DECK_ID = 'crop-contain';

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

type Box = { x: number; y: number; w: number; h: number };
type Saved = Box & { fit: string; sourceBox: Box | null };

/** A 90×160 picture in a 480×270 box, as `contain` draws it: 152×270, centred. */
const BOX = { x: 120, y: 300, w: 480, h: 270 };
const PAINTED = { x: BOX.x + 164, y: BOX.y, w: 152, h: 270 };

describe.skipIf(!electronBinary)('cropping a letterboxed picture', () => {
  it('keeps the picture where and as it was drawn', { timeout: 120_000 }, async () => {
    workDir = await mkdtemp(join(tmpdir(), 'crop-contain-'));
    const decksRoot = join(workDir, 'decks');
    const deckDir = join(decksRoot, DECK_ID);
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await mkdir(profileDir, { recursive: true });
    execFileSync(getFfmpegPath(), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=90x160:rate=1',
      '-frames:v', '1', join(deckDir, 'assets', 'portrait.png')]);
    const picture = (id: string) => ({
      id, type: 'image', ...BOX, rot: 0, z: 1, opacity: 1, class: [], style: {},
      src: 'assets/portrait.png', fit: 'contain', sourceBox: null, alt: '',
    });
    const deck = emptyDeck('Crop contain');
    deck.slides[0].elements = [picture('pic')] as Deck['slides'][number]['elements'];
    await saveDeck(deckDir, deck);
    await writeFile(join(deckDir, 'theme.css'), '.slide { background: #fff; }\n', 'utf8');
    server = await startCollabServer({ rootDir: decksRoot, clientDir: await collabClientDir(), host: '127.0.0.1', port: 0 });
    browser = await launchBrowser(`http://127.0.0.1:${server.port}/?deck=${DECK_ID}&name=Crop`, profileDir);
    const target = await findTarget(browser.debugPort, (c) => c.url.includes(`deck=${DECK_ID}`), browser.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    const cdp = editor;
    const saved = async (ok: (el: Saved) => boolean, what: string): Promise<Saved> => (await eventually(async () => {
      const response = await fetch(`http://127.0.0.1:${server!.port}/api/deck?deck=${DECK_ID}`);
      const el = (await response.json() as Deck).slides[0].elements.find((e) => e.id === 'pic') as unknown as Saved;
      return el && ok(el) ? el : null;
    }, what))!;
    await eventually(async () => cdp.evaluate<boolean>(
      `document.querySelector('#canvas [data-element-id="pic"] img')?.naturalWidth > 0`,
    ), 'the picture never loaded');

    const slide = await cdp.evaluate<{ left: number; top: number; scale: number }>(`(() => {
      const r = document.querySelector('#canvas .slide').getBoundingClientRect();
      return { left: r.left, top: r.top, scale: r.width / 1920 };
    })()`);
    const screen = (x: number, y: number) => ({ x: slide.left + x * slide.scale, y: slide.top + y * slide.scale });
    const mouse = (type: string, at: { x: number; y: number }) => cdp.call('Input.dispatchMouseEvent', {
      type, x: at.x, y: at.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
    });
    const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
      await mouse('mouseMoved', from);
      await mouse('mousePressed', from);
      await mouse('mouseMoved', { x: from.x + (dx / 2) * slide.scale, y: from.y + (dy / 2) * slide.scale });
      const to = { x: from.x + dx * slide.scale, y: from.y + dy * slide.scale };
      await mouse('mouseMoved', to);
      await mouse('mouseReleased', to);
    };
    const enterMask = async () => {
      const at = await eventually(() => cdp.evaluate<{ x: number; y: number } | null>(`(() => {
        const node = [...document.querySelectorAll('.mask-action-row .panel-action')]
          .find((n) => n.textContent.trim() === 'Edit mask');
        if (!node) return null;
        node.scrollIntoView({ block: 'center' });
        const r = node.getBoundingClientRect();
        return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      })()`), 'no visible Edit mask button');
      await cdp.clickAt(at!.x, at!.y);
      await eventually(() => cdp.evaluate<boolean>(`!!document.querySelector('#canvas .sel-box.masking')`), 'mask mode never began');
    };
    /** Where the whole picture sits on the slide. */
    const placed = (el: Saved): Box => {
      const box = el.sourceBox ?? { x: 0, y: 0, w: el.w, h: el.h };
      return { x: el.x + box.x, y: el.y + box.y, w: box.w, h: box.h };
    };
    const reset = async () => {
      await cdp.evaluate(`window.store.commit((deck) => {
        Object.assign(deck.slides[0].elements[0], ${JSON.stringify({ ...BOX, sourceBox: null, fit: 'contain' })});
      })`);
      await saved((el) => el.sourceBox === null && el.w === BOX.w, 'the picture was never put back');
    };

    const centre = screen(BOX.x + BOX.w / 2, BOX.y + BOX.h / 2);
    await cdp.clickAt(centre.x, centre.y);
    await eventually(() => cdp.evaluate<boolean>(
      `(() => { const s = [...window.store.get().selection]; return s.length === 1 && s[0] === 'pic'; })()`,
    ), 'the picture was never selected');

    // A crop handle: the window shrinks round the picture, which stays put.
    await enterMask();
    const handle = await cdp.evaluate<{ x: number; y: number }>(`(() => {
      const r = document.querySelector('.handle-se[data-element-id="pic"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await drag(handle, -80, -60);
    const cropped = await saved((el) => el.sourceBox !== null, 'the crop never saved');
    expect(cropped.h, 'the crop window').toBeLessThan(BOX.h);
    expect(placed(cropped), 'the picture moved or was squashed').toEqual(PAINTED);

    // Panning an uncropped picture moves it, without reshaping it first.
    await reset();
    await drag(centre, 20, 0);
    const panned = await saved((el) => el.sourceBox !== null, 'the pan never saved');
    expect(placed(panned).w, 'panned picture width').toBe(PAINTED.w);
    expect(placed(panned).h, 'panned picture height').toBe(PAINTED.h);
    expect(placed(panned).x - PAINTED.x, 'panned by').toBeGreaterThan(5);
    expect(placed(panned).y, 'panned picture top').toBe(PAINTED.y);
  });
});
