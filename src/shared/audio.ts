import type { AudioEl, Deck, Slide, TimelineEntry } from './deck.js';
import { makeId } from './geometry.js';

/**
 * Audio elements: the waveform's numbers and the defaults a new clip gets.
 * Shared by the importers (which measure a waveform with ffmpeg), the
 * renderers (which measure one in the page when a clip has none) and every
 * path that puts a clip on a slide.
 */

/** How many slices an audio clip's waveform is measured in (`AudioEl.peaks`). */
export const AUDIO_PEAK_COUNT = 240;

/**
 * The loudest a peak is stored as: peaks are whole steps 0..63, so a clip's
 * waveform costs a few hundred bytes in deck.json and one character a slice
 * in authored HTML (`encodePeaks`), and survives either round trip exactly.
 */
export const AUDIO_PEAK_LEVELS = 63;

const PEAK_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Peaks as authored HTML carries them (`data-peaks`): one character a slice. */
export function encodePeaks(peaks: readonly number[]): string {
  return peaks.map((peak) => PEAK_ALPHABET[Math.min(AUDIO_PEAK_LEVELS, Math.max(0, Math.round(peak)))]).join('');
}

/** `data-peaks` read back; null when it is not a waveform this app wrote. */
export function decodePeaks(text: string | undefined): number[] | null {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  return [...text].map((char) => PEAK_ALPHABET.indexOf(char));
}

/** The box a new audio clip gets, by how it shows. */
export const AUDIO_BOX = {
  waveform: { w: 720, h: 160 },
  icon: { w: 120, h: 120 },
} as const;

/**
 * Peaks scaled so the loudest slice is `AUDIO_PEAK_LEVELS`, in whole steps
 * (as deck.json stores them). A silent file stays flat rather than dividing
 * by zero.
 */
export function normalizePeaks(peaks: readonly number[]): number[] {
  let loudest = 0;
  for (const peak of peaks) if (peak > loudest) loudest = peak;
  if (loudest <= 0) return peaks.map(() => 0);
  return peaks.map((peak) => Math.round((peak / loudest) * AUDIO_PEAK_LEVELS));
}

/**
 * The waveform of decoded samples (one channel or several, as Web Audio
 * hands them over): the loudest sample of any channel in each of `count`
 * equal slices, normalised.
 */
export function peaksOfChannels(channels: readonly Float32Array[], count = AUDIO_PEAK_COUNT): number[] {
  const length = channels[0]?.length ?? 0;
  const peaks = new Array<number>(count).fill(0);
  if (length === 0) return peaks;
  const perSlice = length / count;
  for (const data of channels) {
    for (let slice = 0; slice < count; slice++) {
      const from = Math.floor(slice * perSlice);
      const to = Math.min(length, Math.max(from + 1, Math.floor((slice + 1) * perSlice)));
      let loudest = peaks[slice];
      for (let i = from; i < to; i++) {
        const level = Math.abs(data[i]);
        if (level > loudest) loudest = level;
      }
      peaks[slice] = loudest;
    }
  }
  return normalizePeaks(peaks);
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
  clip: { id: string; src: string; peaks?: number[] | null; at?: { x: number; y: number }; z?: number },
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
    ...newAudioFields(clip.peaks),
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
export function newAudioFields(peaks?: number[] | null): Pick<
  AudioEl,
  'type' | 'display' | 'controls' | 'autoplay' | 'loop' | 'start' | 'end'
> & Partial<Pick<AudioEl, 'peaks'>> {
  return {
    type: 'audio',
    display: 'waveform',
    controls: true,
    autoplay: false,
    loop: false,
    start: 0,
    end: null,
    ...(peaks && peaks.length > 0 ? { peaks } : {}),
  };
}

/** Seconds as `m:ss`, the way a player's clock reads. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
