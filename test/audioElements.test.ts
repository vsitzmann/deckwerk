// @vitest-environment jsdom
import { PLAIN_MATH } from '../src/shared/mathPreamble.js';
import { describe, expect, it } from 'vitest';
import {
  addAudioClip,
  AUDIO_WAVE_LEVELS,
  AUDIO_WAVE_SLICES,
  decodeWaveform,
  encodeWaveform,
  formatClock,
  waveformOfChannels,
  WaveformMeter,
  type Waveform,
} from '../src/shared/audio.js';
import { emptyDeck, parseDeck, videoSpeed, type AudioEl, type Deck, type SlideElement } from '../src/shared/deck.js';
import { classifyMediaName, mediaFileName, originalAssetCandidates } from '../src/shared/media.js';
import { resolveState } from '../src/shared/timeline.js';
import { elementFromNode, slideToHtml, type MeasuredNode } from '../src/shared/htmlSlides.js';
import { collectAssetSrcs, rewriteAssetSrcs } from '../src/shared/clipboard.js';
import { assetPathsIn, buildMediaIndex, reuseElement } from '../src/shared/mediaIndex.js';
import { renderElement } from '../src/renderer/player/render.js';
import { patchAudioBody, waveformPaths } from '../src/renderer/player/audioRender.js';
import { mountAudioControls } from '../src/renderer/player/audioControls.js';

/**
 * Sound clips: what a dropped or pasted sound becomes, how it round-trips
 * through the agent's HTML, and how each surface draws it.
 */

const WAVE: Waveform = { max: [0, 30, 63, 10], min: [0, 25, 60, 12], rms: [0, 12, 30, 4] };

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
      slides: [{ id: 's', elements: [{ id: 'a', type: 'audio', x: 0, y: 0, w: 1, h: 1, src: 'a.mp3', waveform: { max: [1, 2], min: [1], rms: [0, 0] } }] }],
    })).toThrow();
  });

  it('is added with a click build that plays it, in the deck accent', () => {
    const deck = emptyDeck('Sound');
    deck.themeStyle = { ...(deck.themeStyle ?? {}), colors: { background: '#fff', text: '#111', muted: '#666', accent: '#c96442' } } as Deck['themeStyle'];
    const slide = deck.slides[0];
    const added = addAudioClip(deck, slide, { id: 'voice', src: 'assets/v.mp3', waveform: WAVE, at: { x: 960, y: 540 } });
    expect(added).toMatchObject({
      type: 'audio', display: 'waveform', controls: true, autoplay: false,
      x: 600, y: 460, w: 720, h: 160, color: '#c96442', waveform: WAVE,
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

describe('waveforms', () => {
  it('keep each slice\'s reach up, reach down and RMS, the loudest sample at the top step', () => {
    const meter = new WaveformMeter(4, 2);
    for (const [frame, value] of [[0, 0.5], [1, -0.25], [2, 0.1], [3, -1]] as const) meter.add(frame, value);
    const wave = meter.finish();
    expect(wave.max).toEqual([32, 6]);
    expect(wave.min).toEqual([16, AUDIO_WAVE_LEVELS]);
    expect(wave.rms).toEqual([Math.round(Math.sqrt((0.25 + 0.0625) / 2) * 63), Math.round(Math.sqrt((0.01 + 1) / 2) * 63)]);
    // Silence stays flat, and a slice no sample reached is silence.
    expect(new WaveformMeter(1, 3).finish()).toEqual({ max: [0, 0, 0], min: [0, 0, 0], rms: [0, 0, 0] });
  });

  it('are measured from decoded channels, the louder channel winning', () => {
    const left = new Float32Array(480).fill(0.1);
    const right = new Float32Array(480).fill(0);
    right.fill(-0.5, 0, 240);
    const wave = waveformOfChannels([left, right], 2);
    expect(wave.min).toEqual([AUDIO_WAVE_LEVELS, 0]);
    expect(wave.max).toEqual([Math.round((0.1 / 0.5) * 63), Math.round((0.1 / 0.5) * 63)]);
    expect(waveformOfChannels([new Float32Array(0)]).max).toHaveLength(AUDIO_WAVE_SLICES);
  });

  it('survive the trip through authored HTML exactly', () => {
    const wave: Waveform = {
      max: Array.from({ length: AUDIO_WAVE_SLICES }, (_, i) => i % 64),
      min: Array.from({ length: AUDIO_WAVE_SLICES }, (_, i) => (i * 7) % 64),
      rms: Array.from({ length: AUDIO_WAVE_SLICES }, (_, i) => (i * 3) % 32),
    };
    const text = encodeWaveform(wave);
    expect(text).toHaveLength(AUDIO_WAVE_SLICES * 3 + 2);
    expect(decodeWaveform(text)).toEqual(wave);
    expect(decodeWaveform('not a waveform')).toBeNull();
    expect(decodeWaveform('AB.A.AB')).toBeNull();
  });

  it('draw as an audio editor does: a band reaching up and down, and an RMS core inside it', () => {
    const { peak, rms } = waveformPaths({ max: [0, 63, 0], min: [0, 63, 0], rms: [0, 20, 0] });
    // One closed outline each, stepping slice by slice; silence keeps a hairline.
    expect(peak.startsWith('M0 49.5H1')).toBe(true);
    expect(peak.endsWith('Z')).toBe(true);
    expect(peak).toContain('V1.0H2');
    expect(peak).toContain('V99.0H1');
    const core = (50 - (20 / 63) * 49).toFixed(1);
    expect(rms).toContain(`V${core}H2`);
    // The core never reaches past the band: an RMS above a slice's reach is cut to it.
    expect(waveformPaths({ max: [10], min: [5], rms: [30] }).rms)
      .toBe(waveformPaths({ max: [10], min: [5], rms: [0] }).peak);
  });

  it('reads a clock the way a player does', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(75.9)).toBe('1:15');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });
});

describe('authored HTML', () => {
  it('exports every field and reads it back unchanged', () => {
    const waveform = WAVE;
    const element = clip({
      display: 'icon', controls: false, autoplay: true, loop: true, start: 1.5, end: 4,
      playbackRate: 0.75, color: '#ff3366', waveform,
    });
    const html = slideToHtml(deckWith(element).slides[0], { w: 1920, h: 1080 });
    expect(html).toMatch(/data-element="audio"/);
    expect(html).toMatch(/data-display="icon"/);
    expect(html).toMatch(/data-controls="false"/);
    expect(html).toMatch(/data-trim="1.5,4"/);
    expect(html).toMatch(/data-playback-rate="0.75"/);
    expect(html).toContain(`data-waveform="${encodeWaveform(waveform)}"`);
    // The page can still play the file in a plain browser.
    expect(html).toMatch(/<audio data-element="none" controls/);

    const back = elementFromNode(node({
      dataset: {
        element: 'audio', src: element.src, display: 'icon', controls: 'false', autoplay: 'true', loop: 'true',
        trim: '1.5,4', playbackRate: '0.75', color: '#ff3366', waveform: encodeWaveform(waveform),
      },
    }), 'sound', 2) as AudioEl;
    expect(back).toMatchObject({
      type: 'audio', src: element.src, display: 'icon', controls: false, autoplay: true, loop: true,
      start: 1.5, end: 4, playbackRate: 0.75, color: '#ff3366', waveform,
    });
  });

  it('stores nothing for what a plain page never says', () => {
    const html = slideToHtml(deckWith(clip()).slides[0], { w: 1920, h: 1080 });
    expect(html).not.toMatch(/data-trim|data-playback-rate|data-waveform|data-autoplay|data-loop/);
    const back = elementFromNode(node({ dataset: { element: 'audio', src: 'assets/a.mp3' } }), 'a', 2) as AudioEl;
    expect(back).toMatchObject({ display: 'waveform', controls: true, autoplay: false, loop: false, start: 0, end: null });
    expect(back.waveform).toBeUndefined();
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
    const element = clip({ waveform: WAVE, color: '#123456' });
    const wrapper = renderElement(element, { math: PLAIN_MATH, resolveSrc, mediaPreload: 'metadata' });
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
    expect(body.querySelector('.audio-wave-played .audio-wave-peak')?.getAttribute('d')).toBe(waveformPaths(WAVE).peak);
    expect(body.querySelector('.audio-wave-rest .audio-wave-rms')?.getAttribute('d')).toBe(waveformPaths(WAVE).rms);
    expect(body.style.getPropertyValue('--audio-accent')).toBe('#123456');
    expect(body.style.getPropertyValue('--audio-progress')).toBe('0');
  });

  it('draws a speaker icon, with a control bar only where it will play', () => {
    const preview = renderElement(clip({ display: 'icon' }), { math: PLAIN_MATH, resolveSrc, mediaPreload: 'metadata' });
    expect(preview.querySelector('.audio-icon')).not.toBeNull();
    const live = renderElement(clip({ display: 'icon' }), { math: PLAIN_MATH, resolveSrc });
    const body = live.querySelector<HTMLElement>('.audio-body')!;
    expect(body.dataset.audioLive).toBe('true');
    expect(body.querySelector('.audio-bar .audio-play')).not.toBeNull();
    expect(body.querySelector('.audio-track')).not.toBeNull();
    expect(body.querySelector('audio')!.preload).toBe('auto');
  });

  it('writes the trim and the speed onto the `<audio>`, and patches them in place', () => {
    const wrapper = renderElement(clip({ start: 2, end: 6, playbackRate: 2, loop: true }), { math: PLAIN_MATH, resolveSrc, mediaPreload: 'metadata' });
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
    const wrapper = renderElement(clip({ src: 'pending:tok:voice.mp3' }), { math: PLAIN_MATH, resolveSrc });
    expect(wrapper.querySelector('.pending-asset')).not.toBeNull();
    expect(wrapper.querySelector('audio')).toBeNull();
  });

  it('plays and pauses from its own button without the press reaching the page', () => {
    const wrapper = renderElement(clip(), { math: PLAIN_MATH, resolveSrc });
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
    const deck = deckWith(clip({ display: 'icon', playbackRate: 1.25, waveform: WAVE }));
    const [item] = buildMediaIndex(deck);
    expect(item).toMatchObject({ kind: 'audio', src: clip().src });
    expect(assetPathsIn(deck)).toContain(clip().src);
    const reused = reuseElement(item, deck, { id: 'again', center: { x: 960, y: 540 } });
    expect(reused).toMatchObject({ type: 'audio', display: 'icon', w: 720, h: 160, playbackRate: 1.25, waveform: WAVE });
  });
});
