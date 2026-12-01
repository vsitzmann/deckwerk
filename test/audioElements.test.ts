// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  addAudioClip,
  AUDIO_PEAK_COUNT,
  AUDIO_PEAK_LEVELS,
  decodePeaks,
  encodePeaks,
  formatClock,
  normalizePeaks,
  peaksOfChannels,
} from '../src/shared/audio.js';
import { emptyDeck, parseDeck, videoSpeed, type AudioEl, type Deck, type SlideElement } from '../src/shared/deck.js';
import { classifyMediaName, mediaFileName, originalAssetCandidates } from '../src/shared/media.js';
import { resolveState } from '../src/shared/timeline.js';
import { elementFromNode, slideToHtml, type MeasuredNode } from '../src/shared/htmlSlides.js';
import { collectAssetSrcs, rewriteAssetSrcs } from '../src/shared/clipboard.js';
import { assetPathsIn, buildMediaIndex, reuseElement } from '../src/shared/mediaIndex.js';
import { renderElement } from '../src/renderer/player/render.js';
import { patchAudioBody, waveformPath } from '../src/renderer/player/audioRender.js';
import { mountAudioControls } from '../src/renderer/player/audioControls.js';

/**
 * Sound clips: what a dropped or pasted sound becomes, how it round-trips
 * through the agent's HTML, and how each surface draws it.
 */

function clip(over: Partial<AudioEl> = {}): AudioEl {
  return {
    id: 'sound', type: 'audio', x: 600, y: 420, w: 720, h: 160, rot: 0, z: 1,
    opacity: 1, class: [], style: {}, src: 'assets/voice.1a2b3c4d.mp3',
    display: 'waveform', controls: true, autoplay: false, loop: false, start: 0, end: null,
    ...over,
  };
}

function deckWith(...elements: SlideElement[]): Deck {
  const deck = emptyDeck('Sound');
  deck.slides[0].elements.push(...elements);
  return parseDeck(deck);
}

function node(over: Partial<MeasuredNode> = {}): MeasuredNode {
  return {
    tag: 'div', elementId: null, classes: [], dataset: {},
    rect: { x: 100, y: 200, w: 720, h: 160 }, rotation: 0, opacity: 1, style: {}, html: '', attrs: {},
    ...over,
  };
}

describe('sound files', () => {
  it('are classified by extension and by MIME type', () => {
    for (const name of ['a.mp3', 'a.WAV', 'a.m4a', 'a.flac', 'a.aiff', 'a.ogg', 'a.opus']) {
      expect(classifyMediaName(name), name).toBe('audio');
    }
    // An .mp4 stays a video, even though it can hold sound alone.
    expect(classifyMediaName('a.mp4')).toBe('video');
    expect(mediaFileName('recording', 'audio/mpeg')).toBe('recording.mp3');
    expect(mediaFileName('Voice Memo', 'audio/x-m4a')).toBe('Voice Memo.m4a');
  });

  it('lead "Download original" back to the file that was re-encoded', () => {
    expect(originalAssetCandidates('assets/mix.1a2b3c4d.aac.m4a')).toEqual(expect.arrayContaining([
      'assets/mix.1a2b3c4d.aiff', 'assets/mix.1a2b3c4d.ogg', 'assets/mix.1a2b3c4d.aac.m4a',
    ]));
    // A plain m4a is its own original.
    expect(originalAssetCandidates('assets/memo.1a2b3c4d.m4a')).toEqual(['assets/memo.1a2b3c4d.m4a']);
  });
});

describe('the audio element', () => {
  it('parses with its defaults: a waveform with controls, played by a build', () => {
    const deck = parseDeck({
      version: 1,
      slides: [{ id: 's', elements: [{ id: 'a', type: 'audio', x: 0, y: 0, w: 720, h: 160, src: 'assets/a.mp3' }] }],
    });
    expect(deck.slides[0].elements[0]).toMatchObject({
      type: 'audio', display: 'waveform', controls: true, autoplay: false, loop: false, start: 0, end: null,
    });
    expect(() => parseDeck({
      version: 1,
      slides: [{ id: 's', elements: [{ id: 'a', type: 'audio', x: 0, y: 0, w: 1, h: 1, src: 'a.mp3', peaks: [0.5] }] }],
    })).toThrow();
  });

  it('is added with a click build that plays it, in the deck accent', () => {
    const deck = emptyDeck('Sound');
    deck.themeStyle = { ...(deck.themeStyle ?? {}), colors: { background: '#fff', text: '#111', muted: '#666', accent: '#c96442' } } as Deck['themeStyle'];
    const slide = deck.slides[0];
    const added = addAudioClip(deck, slide, { id: 'voice', src: 'assets/v.mp3', peaks: [0, 63], at: { x: 960, y: 540 } });
    expect(added).toMatchObject({
      type: 'audio', display: 'waveform', controls: true, autoplay: false,
      x: 600, y: 460, w: 720, h: 160, color: '#c96442', peaks: [0, 63],
    });
    expect(slide.timeline).toEqual([expect.objectContaining({
      trigger: expect.objectContaining({ on: 'click' }),
      action: expect.objectContaining({ type: 'play', target: 'voice' }),
    })]);
    deck.themeStyle = null;
    expect(parseDeck(deck).slides[0].elements[0].type).toBe('audio');
  });

  it('plays from its build, or at once with autoplay', () => {
    const deck = emptyDeck('Sound');
    const slide = deck.slides[0];
    addAudioClip(deck, slide, { id: 'voice', src: 'assets/v.mp3' });
    slide.elements.push(clip({ id: 'bed', autoplay: true }));
    const parsed = parseDeck(deck).slides[0];
    expect([...resolveState(parsed, 0).playing]).toEqual(['bed']);
    expect([...resolveState(parsed, 1).playing].sort()).toEqual(['bed', 'voice']);
  });

  it('keeps its speed in the same field as a video', () => {
    expect(videoSpeed(clip())).toBe(1);
    expect(videoSpeed(clip({ playbackRate: 1.5 }))).toBe(1.5);
  });
});

describe('waveform peaks', () => {
  it('are whole steps with the loudest slice at the top, and silence stays flat', () => {
    expect(normalizePeaks([0, 0.25, 0.5])).toEqual([0, 32, AUDIO_PEAK_LEVELS]);
    expect(normalizePeaks([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it('are measured from decoded channels, the louder channel winning', () => {
    const left = new Float32Array(480).fill(0.1);
    const right = new Float32Array(480).fill(0);
    right.fill(-0.5, 0, 240);
    const peaks = peaksOfChannels([left, right], 2);
    expect(peaks).toEqual([AUDIO_PEAK_LEVELS, Math.round((0.1 / 0.5) * AUDIO_PEAK_LEVELS)]);
    expect(peaksOfChannels([new Float32Array(0)])).toHaveLength(AUDIO_PEAK_COUNT);
  });

  it('survive the trip through authored HTML exactly', () => {
    const peaks = Array.from({ length: AUDIO_PEAK_COUNT }, (_, i) => i % (AUDIO_PEAK_LEVELS + 1));
    const text = encodePeaks(peaks);
    expect(text).toHaveLength(AUDIO_PEAK_COUNT);
    expect(decodePeaks(text)).toEqual(peaks);
    expect(decodePeaks('not peaks!')).toBeNull();
  });

  it('draw one closed, mirrored shape across the whole clip', () => {
    const d = waveformPath([0, 63, 0]);
    expect(d.startsWith('M0 ')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    // The loudest slice reaches near the top and the bottom.
    expect(d).toContain('L1 2.00');
    expect(d).toContain('L1 98.00');
  });

  it('reads a clock the way a player does', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(75.9)).toBe('1:15');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });
});

describe('authored HTML', () => {
  it('exports every field and reads it back unchanged', () => {
    const peaks = [0, 10, 63, 20];
    const element = clip({
      display: 'icon', controls: false, autoplay: true, loop: true, start: 1.5, end: 4,
      playbackRate: 0.75, color: '#ff3366', peaks,
    });
    const html = slideToHtml(deckWith(element).slides[0], { w: 1920, h: 1080 });
    expect(html).toMatch(/data-element="audio"/);
    expect(html).toMatch(/data-display="icon"/);
    expect(html).toMatch(/data-controls="false"/);
    expect(html).toMatch(/data-trim="1.5,4"/);
    expect(html).toMatch(/data-playback-rate="0.75"/);
    expect(html).toMatch(new RegExp(`data-peaks="${encodePeaks(peaks)}"`));
    // The page can still play the file in a plain browser.
    expect(html).toMatch(/<audio data-element="none" controls/);

    const back = elementFromNode(node({
      dataset: {
        element: 'audio', src: element.src, display: 'icon', controls: 'false', autoplay: 'true', loop: 'true',
        trim: '1.5,4', playbackRate: '0.75', color: '#ff3366', peaks: encodePeaks(peaks),
      },
    }), 'sound', 2) as AudioEl;
    expect(back).toMatchObject({
      type: 'audio', src: element.src, display: 'icon', controls: false, autoplay: true, loop: true,
      start: 1.5, end: 4, playbackRate: 0.75, color: '#ff3366', peaks,
    });
  });

  it('stores nothing for what a plain page never says', () => {
    const html = slideToHtml(deckWith(clip()).slides[0], { w: 1920, h: 1080 });
    expect(html).not.toMatch(/data-trim|data-playback-rate|data-peaks|data-autoplay|data-loop/);
    const back = elementFromNode(node({ dataset: { element: 'audio', src: 'assets/a.mp3' } }), 'a', 2) as AudioEl;
    expect(back).toMatchObject({ display: 'waveform', controls: true, autoplay: false, loop: false, start: 0, end: null });
    expect(back.peaks).toBeUndefined();
    expect(back.playbackRate).toBeUndefined();
  });

  it('gives a sliver of an `<audio>` a clip-sized box', () => {
    const back = elementFromNode(node({
      tag: 'audio', rect: { x: 300, y: 400, w: 300, h: 4 }, dataset: { element: 'audio', src: 'assets/a.mp3' },
    }), 'a', 2) as AudioEl;
    expect([back.x, back.y, back.w, back.h]).toEqual([300, 400, 720, 160]);
  });
});

describe('rendering', () => {
  const resolveSrc = (src: string) => `deck://${src}`;

  it('draws a waveform beside a play button, with the played part clipped by progress', () => {
    const element = clip({ peaks: [0, 30, 63, 10], color: '#123456' });
    const wrapper = renderElement(element, { resolveSrc, mediaPreload: 'metadata' });
    const body = wrapper.querySelector<HTMLElement>('.audio-body')!;
    expect(body.classList.contains('audio-show-waveform')).toBe(true);
    expect(body.dataset.audioControls).toBe('true');
    // A preview never loads the file, and never plays it.
    expect(body.dataset.audioLive).toBeUndefined();
    const audio = body.querySelector('audio')!;
    expect(audio.preload).toBe('none');
    expect(audio.getAttribute('src')).toBe('deck://assets/voice.1a2b3c4d.mp3');
    expect(body.querySelector('.audio-play')).not.toBeNull();
    expect(body.querySelectorAll('.audio-wave svg')).toHaveLength(2);
    expect(body.querySelector('.audio-wave-played path')?.getAttribute('d')).toBe(waveformPath([0, 30, 63, 10]));
    expect(body.style.getPropertyValue('--audio-accent')).toBe('#123456');
    expect(body.style.getPropertyValue('--audio-progress')).toBe('0');
  });

  it('draws a speaker icon, with a control bar only where it will play', () => {
    const preview = renderElement(clip({ display: 'icon' }), { resolveSrc, mediaPreload: 'metadata' });
    expect(preview.querySelector('.audio-icon')).not.toBeNull();
    const live = renderElement(clip({ display: 'icon' }), { resolveSrc });
    const body = live.querySelector<HTMLElement>('.audio-body')!;
    expect(body.dataset.audioLive).toBe('true');
    expect(body.querySelector('.audio-bar .audio-play')).not.toBeNull();
    expect(body.querySelector('.audio-track')).not.toBeNull();
    expect(body.querySelector('audio')!.preload).toBe('auto');
  });

  it('writes the trim and the speed onto the `<audio>`, and patches them in place', () => {
    const wrapper = renderElement(clip({ start: 2, end: 6, playbackRate: 2, loop: true }), { resolveSrc, mediaPreload: 'metadata' });
    const body = wrapper.querySelector<HTMLElement>('.audio-body')!;
    const audio = body.querySelector('audio')!;
    expect(audio.dataset.start).toBe('2');
    expect(audio.dataset.end).toBe('6');
    expect(audio.defaultPlaybackRate).toBe(2);
    // A trimmed loop is the runtime's job: native looping restarts at zero.
    expect(audio.loop).toBe(false);

    expect(patchAudioBody(body, clip({ start: 0, end: null, color: '#00ff00', loop: true }), { resolveSrc, live: false })).toBe(true);
    expect(body.querySelector('audio')).toBe(audio);
    expect(audio.loop).toBe(true);
    expect(audio.dataset.end).toBeUndefined();
    expect(body.style.getPropertyValue('--audio-accent')).toBe('#00ff00');
    // Another look is another body.
    expect(patchAudioBody(body, clip({ display: 'icon' }), { resolveSrc, live: false })).toBe(false);
  });

  it('shows an upload in progress as the usual placeholder', () => {
    const wrapper = renderElement(clip({ src: 'pending:tok:voice.mp3' }), { resolveSrc });
    expect(wrapper.querySelector('.pending-asset')).not.toBeNull();
    expect(wrapper.querySelector('audio')).toBeNull();
  });

  it('plays and pauses from its own button without the press reaching the page', () => {
    const wrapper = renderElement(clip(), { resolveSrc });
    document.body.appendChild(wrapper);
    const audio = wrapper.querySelector('audio')!;
    const calls: string[] = [];
    const release = mountAudioControls(audio, { play: () => calls.push('play'), pause: () => calls.push('pause') });
    let reachedPage = 0;
    const count = () => { reachedPage += 1; };
    window.addEventListener('click', count);
    wrapper.querySelector<HTMLElement>('.audio-play')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    window.removeEventListener('click', count);
    release();
    wrapper.remove();
    expect(calls).toEqual(['play']);
    expect(reachedPage).toBe(0);
  });
});

describe('asset bookkeeping', () => {
  it('copies the sound file with a copied clip, and repoints it in the destination', () => {
    const element = clip();
    expect(collectAssetSrcs({ kind: 'elements', elements: [element], timeline: [] } as never)).toEqual([element.src]);
    const payload = { kind: 'elements', elements: [structuredClone(element)], timeline: [] } as never as Parameters<typeof rewriteAssetSrcs>[0];
    rewriteAssetSrcs(payload, new Map([[element.src, 'assets/voice.99999999.mp3']]));
    expect((payload as { elements: AudioEl[] }).elements[0].src).toBe('assets/voice.99999999.mp3');
  });

  it('is listed in the Media tab as audio, and its file never counts as unused', () => {
    const deck = deckWith(clip({ display: 'icon', playbackRate: 1.25, peaks: [1, 2, 3] }));
    const [item] = buildMediaIndex(deck);
    expect(item).toMatchObject({ kind: 'audio', src: clip().src });
    expect(assetPathsIn(deck)).toContain(clip().src);
    const reused = reuseElement(item, deck, { id: 'again', center: { x: 960, y: 540 } });
    expect(reused).toMatchObject({ type: 'audio', display: 'icon', w: 720, h: 160, playbackRate: 1.25, peaks: [1, 2, 3] });
  });
});
