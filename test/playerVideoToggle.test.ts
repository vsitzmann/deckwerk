// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyDeck, type Deck, type SlideElement } from '../src/shared/deck.js';
import type { PresentationVideos } from '../src/shared/ipc.js';
import { Player } from '../src/renderer/player/player.js';

/**
 * Speaker View plays the current slide's clips beside the audience's and a
 * click on one plays or pauses it for the audience (speakerView.ts). These
 * cover the audience's half: `toggleVideo`, which must pause the way the
 * audience's own scrubber does, and `onVideos`, the reports the copy follows.
 */

function video(id: string, extra: Record<string, unknown> = {}): SlideElement {
  return {
    id,
    type: 'video',
    x: 0, y: 0, w: 640, h: 360, rot: 0, z: 1, opacity: 1,
    class: [], style: {},
    src: `assets/${id}.mp4`,
    poster: null, start: 0, end: null,
    autoplay: true, loop: true, muted: true, controls: false,
    fit: 'contain',
    ...extra,
  } as unknown as SlideElement;
}

function deckWith(slides: SlideElement[][]): Deck {
  const deck = emptyDeck('Toggle');
  deck.slides = slides.map((elements, i) => ({ ...deck.slides[0], id: `s${i}`, elements }));
  return deck;
}

/** jsdom has no media stack: a clip is paused until played, and says so with its events. */
const paused = new WeakMap<HTMLMediaElement, boolean>();
const originals = {
  play: HTMLMediaElement.prototype.play,
  pause: HTMLMediaElement.prototype.pause,
  load: HTMLMediaElement.prototype.load,
  paused: Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused'),
};

let host: HTMLElement;
let player: Player | null = null;

beforeEach(() => {
  document.body.replaceChildren();
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!globalThis.CSS) (globalThis as unknown as { CSS: typeof CSS }).CSS = {} as typeof CSS;
  if (!CSS.escape) CSS.escape = (value) => value;
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: HTMLMediaElement) { return paused.get(this) ?? true; },
  });
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (paused.get(this) !== false) {
      paused.set(this, false);
      this.dispatchEvent(new Event('play'));
    }
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
    if (paused.get(this) === false) {
      paused.set(this, true);
      this.dispatchEvent(new Event('pause'));
    }
  };
  HTMLMediaElement.prototype.load = () => {};
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  player?.destroy();
  player = null;
  HTMLMediaElement.prototype.play = originals.play;
  HTMLMediaElement.prototype.pause = originals.pause;
  HTMLMediaElement.prototype.load = originals.load;
  if (originals.paused) Object.defineProperty(HTMLMediaElement.prototype, 'paused', originals.paused);
});

const clip = (id: string): HTMLVideoElement =>
  host.querySelector<HTMLElement>(`[data-element-id="${id}"]`)!.querySelector('video')!;

describe('toggleVideo', () => {
  it('pauses a playing clip, and the pause holds through the slide being applied again', () => {
    player = new Player({ deck: deckWith([[video('clip')]]), container: host, resolveSrc: (src) => src });
    expect(clip('clip').paused).toBe(false);

    player.toggleVideo('clip');
    expect(clip('clip').paused).toBe(true);
    // Unblanking re-applies the slide, which starts its autoplaying clip; the
    // presenter's pause must win, as a pause from the audience's scrubber does.
    player.toggleBlank();
    player.toggleBlank();
    expect(clip('clip').paused).toBe(true);

    player.toggleVideo('clip');
    expect(clip('clip').paused).toBe(false);
  });

  it('starts and stops a sync group together, whichever member is clicked', () => {
    player = new Player({
      deck: deckWith([[video('left', { syncGroup: 'g' }), video('right', { syncGroup: 'g' })]]),
      container: host,
      resolveSrc: (src) => src,
    });
    player.toggleVideo('right');
    expect([clip('left').paused, clip('right').paused]).toEqual([true, true]);
    player.toggleVideo('left');
    expect([clip('left').paused, clip('right').paused]).toEqual([false, false]);
  });

  it('plays a clip that shows its own controls too', () => {
    player = new Player({
      deck: deckWith([[video('native', { autoplay: false, controls: true })]]),
      container: host,
      resolveSrc: (src) => src,
    });
    expect(clip('native').paused).toBe(true);
    player.toggleVideo('native');
    expect(clip('native').paused).toBe(false);
  });

  it('forgets a pause once the slide is left', () => {
    player = new Player({ deck: deckWith([[video('a')], [video('b')]]), container: host, resolveSrc: (src) => src });
    player.toggleVideo('a');
    player.goToSlide(1, { play: true });
    player.goToSlide(0, { play: true });
    expect(clip('a').paused).toBe(false);
  });

  it('ignores an element that is not a video on the current slide', () => {
    player = new Player({ deck: deckWith([[video('a')], [video('b')]]), container: host, resolveSrc: (src) => src });
    player.toggleVideo('b');
    player.toggleVideo('missing');
    expect(clip('a').paused).toBe(false);
  });
});

describe('videoAt', () => {
  /** A click as the page's listener sees it: on `target`, at a point on the screen. */
  const click = (target: Element, x = 0, y = 0): MouseEvent =>
    Object.defineProperty(new MouseEvent('click', { clientX: x, clientY: y }), 'target', { value: target });
  const node = (id: string) => host.querySelector<HTMLElement>(`[data-element-id="${id}"]`)!;
  const caption = {
    id: 'caption', type: 'text', x: 0, y: 0, w: 400, h: 100, rot: 0, z: 5, opacity: 1,
    class: [], style: {}, html: 'Over the clip', align: 'left', valign: 'top',
  } as unknown as SlideElement;

  it('names the clip a click lands on, and nothing for a click elsewhere', () => {
    player = new Player({ deck: deckWith([[video('clip'), caption]]), container: host, resolveSrc: (src) => src });
    node('clip').getBoundingClientRect = () => ({ left: 100, top: 100, right: 500, bottom: 400 }) as DOMRect;
    node('caption').getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0 }) as DOMRect;

    expect(player.videoAt(click(clip('clip')))).toBe('clip');
    // A caption drawn over the clip passes the click on to it...
    expect(player.videoAt(click(node('caption'), 200, 200))).toBe('clip');
    // ...but off the clip, it is the slide's: the show advances.
    expect(player.videoAt(click(node('caption'), 50, 50))).toBeNull();
  });

  it('leaves a clip with its own controls, and one not yet shown, to the slide', () => {
    const deck = deckWith([[video('native', { controls: true }), video('later')]]);
    deck.slides[0].timeline = [{
      id: 'show', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: 'later', value: null },
    }] as Deck['slides'][number]['timeline'];
    player = new Player({ deck, container: host, resolveSrc: (src) => src });

    expect(player.videoAt(click(clip('native')))).toBeNull();
    node('later').getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500 }) as DOMRect;
    expect(player.videoAt(click(host, 10, 10))).toBeNull();
    player.next();
    expect(player.videoAt(click(clip('later')))).toBe('later');
  });
});

describe('onVideos', () => {
  it('reports the current slide\'s clips when one of them starts or stops', async () => {
    const reports: PresentationVideos[] = [];
    player = new Player({
      deck: deckWith([[video('clip', { playbackRate: 2 })]]),
      container: host,
      resolveSrc: (src) => src,
      onVideos: (videos) => reports.push(videos),
    });
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({
      slide: 0,
      videos: [{ id: 'clip', paused: false, rate: 2 }],
    });

    player.toggleVideo('clip');
    await Promise.resolve();
    expect(reports.at(-1)!.videos).toEqual([expect.objectContaining({ id: 'clip', paused: true })]);
  });

  it('reports a slide without clips once, and stops once destroyed', async () => {
    const reports: PresentationVideos[] = [];
    player = new Player({
      deck: deckWith([[video('clip')], []]),
      container: host,
      resolveSrc: (src) => src,
      onVideos: (videos) => reports.push(videos),
    });
    player.goToSlide(1);
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ slide: 1, videos: [] });

    const count = reports.length;
    player.destroy();
    player = null;
    host.dispatchEvent(new Event('play'));
    await Promise.resolve();
    expect(reports).toHaveLength(count);
  });
});
