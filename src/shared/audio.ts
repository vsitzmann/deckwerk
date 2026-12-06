import type { AudioEl, Deck, Slide, TimelineEntry } from './deck.js';
import { makeId } from './geometry.js';

/**
 * Audio elements: the waveform's numbers and the defaults a new clip gets.
 * Shared by the importers (which measure a waveform with ffmpeg), the
 * renderers (which measure one in the page when a clip has none) and every
 * path that puts a clip on a slide.
 */

/**
 * How many slices an audio clip's waveform is measured in (`AudioEl.waveform`):
 * finer than a slide's waveform is wide in pixels, even projected, so it is
 * drawn as an audio editor draws a whole recording, not as a smooth outline.
 */
export const AUDIO_WAVE_SLICES = 1000;

/**
 * The loudest a slice is stored as: every value is a whole step 0..63, so a
 * clip's waveform costs a few kilobytes in deck.json and one character a
 * value in authored HTML (`encodeWaveform`), and survives either round trip
 * exactly.
 */
export const AUDIO_WAVE_LEVELS = 63;

/**
 * A clip's waveform, as an audio editor shows a whole recording: for each of
 * a run of equal slices of the file, how far the signal reaches above the
 * centre line (`max`) and below it (`min`, as a distance), and its RMS
 * loudness (`rms`), the darker core. All in steps of `AUDIO_WAVE_LEVELS`,
 * the loudest sample of the file being the top step.
 */
export interface Waveform {
  max: number[];
  min: number[];
  rms: number[];
}

const WAVE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function encodeLevels(values: readonly number[]): string {
  return values.map((value) => WAVE_ALPHABET[Math.min(AUDIO_WAVE_LEVELS, Math.max(0, Math.round(value)))]).join('');
}

/** A waveform as authored HTML carries it (`data-waveform`): `max.min.rms`, one character a value. */
export function encodeWaveform(waveform: Waveform): string {
  return [waveform.max, waveform.min, waveform.rms].map(encodeLevels).join('.');
}

/** `data-waveform` read back; null when it is not a waveform this app wrote. */
export function decodeWaveform(text: string | undefined): Waveform | null {
  const parts = text?.split('.') ?? [];
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  if (parts[1].length !== parts[0].length || parts[2].length !== parts[0].length) return null;
  const [max, min, rms] = parts.map((part) => [...part].map((char) => WAVE_ALPHABET.indexOf(char)));
  return { max, min, rms };
}

/** The box a new audio clip gets, by how it shows. */
export const AUDIO_BOX = {
  waveform: { w: 720, h: 160 },
  icon: { w: 120, h: 120 },
} as const;

/**
 * Measures a waveform from samples as they stream past, in any order of
 * channels: each sample lands in the slice of the frame it belongs to.
 * Memory is a few numbers per slice however long the recording is, which is
 * what lets the importer read an hour of audio from ffmpeg's pipe.
 */
export class WaveformMeter {
  private readonly high: Float64Array;
  private readonly low: Float64Array;
  private readonly squares: Float64Array;
  private readonly counts: Float64Array;

  constructor(private readonly frames: number, private readonly slices = AUDIO_WAVE_SLICES) {
    this.high = new Float64Array(slices).fill(-Infinity);
    this.low = new Float64Array(slices).fill(Infinity);
    this.squares = new Float64Array(slices);
    this.counts = new Float64Array(slices);
  }

  /** One sample, -1..1, of frame `frame` (0-based) of the `frames` the meter was made for. */
  add(frame: number, value: number): void {
    const slice = Math.min(this.slices - 1, Math.max(0, Math.floor((frame * this.slices) / this.frames)));
    if (value > this.high[slice]) this.high[slice] = value;
    if (value < this.low[slice]) this.low[slice] = value;
    this.squares[slice] += value * value;
    this.counts[slice] += 1;
  }

  /**
   * The waveform, scaled so the loudest sample is the top step. A silent
   * file stays flat rather than dividing by zero; a slice no sample reached
   * (a file shorter than its slices) is silence.
   */
  finish(): Waveform {
    let loudest = 0;
    for (let i = 0; i < this.slices; i++) {
      if (this.counts[i] === 0) continue;
      loudest = Math.max(loudest, this.high[i], -this.low[i]);
    }
    const step = (value: number): number => (loudest > 0
      ? Math.min(AUDIO_WAVE_LEVELS, Math.round((Math.max(0, value) / loudest) * AUDIO_WAVE_LEVELS))
      : 0);
    const waveform: Waveform = { max: [], min: [], rms: [] };
    for (let i = 0; i < this.slices; i++) {
      const any = this.counts[i] > 0;
      waveform.max.push(any ? step(this.high[i]) : 0);
      waveform.min.push(any ? step(-this.low[i]) : 0);
      waveform.rms.push(any ? step(Math.sqrt(this.squares[i] / this.counts[i])) : 0);
    }
    return waveform;
  }
}

/** The waveform of decoded samples, one array per channel, as Web Audio hands them over. */
export function waveformOfChannels(channels: readonly Float32Array[], slices = AUDIO_WAVE_SLICES): Waveform {
  const frames = channels[0]?.length ?? 0;
  const meter = new WaveformMeter(Math.max(1, frames), slices);
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) meter.add(i, data[i]);
  }
  return meter.finish();
}

/**
 * Put a new audio clip on a slide, as every way of adding one does (a drop,
 * a paste): the waveform with its controls, in the deck's accent, and a click
 * build that plays it, as Keynote adds one for a sound. `at` is the centre of
 * the box; absent, the clip is centred low on the slide, clear of a title.
 */
export function addAudioClip(
  deck: Deck,
  slide: Slide,
  clip: { id: string; src: string; waveform?: Waveform | null; at?: { x: number; y: number }; z?: number },
): AudioEl {
  const box = AUDIO_BOX.waveform;
  const at = clip.at ?? { x: deck.canvas.w / 2, y: deck.canvas.h * 0.62 };
  const element: AudioEl = {
    id: clip.id,
    x: Math.round(at.x - box.w / 2),
    y: Math.round(at.y - box.h / 2),
    w: box.w,
    h: box.h,
    rot: 0,
    z: clip.z ?? slide.elements.reduce((max, el) => Math.max(max, el.z), 0) + 1,
    opacity: 1,
    class: [],
    style: {},
    src: clip.src,
    ...newAudioFields(clip.waveform),
    ...(deck.themeStyle?.colors.accent ? { color: deck.themeStyle.colors.accent } : {}),
  };
  slide.elements.push(element);
  slide.timeline.push(audioPlayBuild(element.id));
  return element;
}

/** A click build that plays an audio clip. */
export function audioPlayBuild(target: string): TimelineEntry {
  return {
    id: makeId('t'),
    trigger: { on: 'click', ref: null, delay: 0 },
    action: { type: 'play', target, value: null },
  };
}

/** The fields a new audio element starts with, beyond its box and source. */
export function newAudioFields(waveform?: Waveform | null): Pick<
  AudioEl,
  'type' | 'display' | 'controls' | 'autoplay' | 'loop' | 'start' | 'end'
> & Partial<Pick<AudioEl, 'waveform'>> {
  return {
    type: 'audio',
    display: 'waveform',
    controls: true,
    autoplay: false,
    loop: false,
    start: 0,
    end: null,
    ...(waveform && waveform.max.length > 0 ? { waveform } : {}),
  };
}

/** Seconds as `m:ss`, the way a player's clock reads. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
