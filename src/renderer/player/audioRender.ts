import type { AudioEl } from '@shared/deck.js';
import { videoSpeed } from '@shared/deck.js';
import { AUDIO_WAVE_LEVELS, formatClock, waveformOfChannels, type Waveform } from '@shared/audio.js';
import { isPendingSrc } from '@shared/media.js';

/**
 * An audio element's body, the same on every surface (render.ts): the canvas,
 * the rail, the presenter, the export.
 *
 * `waveform`: a play button beside the clip's waveform, its played part in
 * the element's colour. `icon`: a speaker icon, as Keynote and PowerPoint put
 * a sound on a slide; while presenting it has a control bar under it when the
 * clip shows controls, and is hidden when it does not.
 *
 * The body is drawn from the element alone. The `<audio>` inside it keeps the
 * drawing current as it plays (progress, the button's icon, the clock), so a
 * preview started from the inspector shows its progress on the canvas too.
 * What a click does is the player's business (audioControls.ts): previews
 * never take input.
 */

/** The played part and the button when an element names no colour of its own. */
const DEFAULT_ACCENT = '#3d7de0';

const PLAY_ICON = 'M8 5.5v13l11-6.5z';
const PAUSE_ICON = 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z';
const SPEAKER_ICON = 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z';
const SPEAKER_WAVES = 'M15 9a4.2 4.2 0 0 1 0 6M17.6 6.6a7.6 7.6 0 0 1 0 10.8';

export interface AudioRenderOptions {
  resolveSrc: (src: string) => string;
  /** The presenter and exports: the clip will play here. Previews never load it. */
  live: boolean;
}

export function renderAudioBody(el: AudioEl, opts: AudioRenderOptions): HTMLElement {
  const body = document.createElement('div');
  body.className = `audio-body audio-show-${el.display}`;
  body.dataset.audioDisplay = el.display;
  if (el.controls) body.dataset.audioControls = 'true';
  if (opts.live) body.dataset.audioLive = 'true';
  applyAudioAccent(body, el);

  const audio = document.createElement('audio');
  audio.dataset.assetSrc = el.src;
  // Previews show the clip, they never play it: nothing is fetched for one
  // until somebody presses play in the inspector.
  audio.preload = opts.live ? 'auto' : 'none';
  if (!isPendingSrc(el.src)) audio.src = opts.resolveSrc(el.src);
  applyAudioPlaybackState(audio, el);
  body.appendChild(audio);

  if (el.display === 'icon') {
    body.appendChild(speakerIcon());
    body.appendChild(controlBar());
  } else {
    body.appendChild(playButton());
    const wave = document.createElement('div');
    wave.className = 'audio-wave';
    body.appendChild(wave);
    drawWaveform(wave, el, opts);
    const clock = document.createElement('div');
    clock.className = 'audio-clock';
    body.appendChild(clock);
  }
  watchProgress(body, audio, el);
  return body;
}

/** The playback fields of an element written onto its `<audio>`; shared with the editor's in-place patch. */
export function applyAudioPlaybackState(audio: HTMLAudioElement, el: AudioEl): void {
  // The runtime loops start -> end itself when the clip is trimmed.
  audio.loop = el.loop && el.start <= 0 && el.end === null;
  const speed = videoSpeed(el);
  audio.defaultPlaybackRate = speed;
  if (audio.playbackRate !== speed) audio.playbackRate = speed;
  // Pitch stays put at another speed, as a talk's sped-up voice should.
  (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
  audio.dataset.start = String(el.start);
  if (el.end === null) delete audio.dataset.end;
  else audio.dataset.end = String(el.end);
}

/** The colour an audio body draws its played part and button in. */
export function applyAudioAccent(body: HTMLElement, el: AudioEl): void {
  body.style.setProperty('--audio-accent', el.color || DEFAULT_ACCENT);
}

/** The `<audio>` an element wrapper holds, if any. */
export function audioOf(node: Element | null): HTMLAudioElement | null {
  return node?.querySelector<HTMLAudioElement>('.audio-body > audio') ?? null;
}

/**
 * Bring an audio body up to date with an element that changed in place (the
 * editor patches rather than rebuilds, so a playing preview keeps playing).
 * Returns false when the change needs a rebuilt body: another display, file
 * or control setting.
 */
export function patchAudioBody(body: HTMLElement, el: AudioEl, opts: AudioRenderOptions): boolean {
  const audio = body.querySelector<HTMLAudioElement>(':scope > audio');
  if (!audio || body.dataset.audioDisplay !== el.display || audio.dataset.assetSrc !== el.src) return false;
  if ((body.dataset.audioControls === 'true') !== el.controls) return false;
  applyAudioAccent(body, el);
  applyAudioPlaybackState(audio, el);
  const wave = body.querySelector<HTMLElement>(':scope > .audio-wave');
  if (wave && wave.dataset.waveKey !== waveKey(el)) drawWaveform(wave, el, opts);
  updateProgress(body, audio, el);
  return true;
}

/**
 * The play control. Not a `<button>`: the editor's chrome styles every button
 * (square corners, its own hover colour), and slide content must look the same
 * on the canvas as on the projector.
 */
function playButton(): HTMLElement {
  const button = document.createElement('div');
  button.className = 'audio-play';
  button.setAttribute('role', 'button');
  button.setAttribute('aria-label', 'Play');
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PLAY_ICON}"/></svg>`;
  return button;
}

function speakerIcon(): HTMLElement {
  const icon = document.createElement('div');
  icon.className = 'audio-icon';
  icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">'
    + `<path class="audio-icon-speaker" d="${SPEAKER_ICON}"/>`
    + `<path class="audio-icon-waves" d="${SPEAKER_WAVES}"/></svg>`;
  return icon;
}

/** PowerPoint's bar under a sound's icon: play, a scrubber, the clock. */
function controlBar(): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'audio-bar';
  bar.appendChild(playButton());
  const track = document.createElement('div');
  track.className = 'audio-track';
  const fill = document.createElement('div');
  fill.className = 'audio-track-fill';
  track.appendChild(fill);
  bar.appendChild(track);
  const clock = document.createElement('div');
  clock.className = 'audio-clock';
  bar.appendChild(clock);
  return bar;
}

function waveKey(el: AudioEl): string {
  const wave = el.waveform;
  return wave ? `w${wave.max.length}:${wave.max.slice(0, 12).join(',')}:${wave.rms.slice(0, 12).join(',')}` : `src:${el.src}`;
}

/** No waveform yet: a centre line, until the file has been measured. */
const FLAT: Waveform = { max: [0, 0], min: [0, 0], rms: [0, 0] };

/** Draw the waveform: from the element's stored one, or measured from the file. */
function drawWaveform(wave: HTMLElement, el: AudioEl, opts: AudioRenderOptions): void {
  wave.dataset.waveKey = waveKey(el);
  if (el.waveform && el.waveform.max.length > 1) {
    wave.replaceChildren(...waveformLayers(el.waveform));
    return;
  }
  // A flat line until the file has been measured (or for good, where it
  // cannot be: a pending upload, a page opened from disk).
  wave.replaceChildren(...waveformLayers(FLAT));
  if (isPendingSrc(el.src)) return;
  const url = opts.resolveSrc(el.src);
  void measuredWaveform(url).then((measured) => {
    if (!measured || wave.dataset.waveKey !== waveKey(el)) return;
    wave.replaceChildren(...waveformLayers(measured));
  });
}

/**
 * Two copies of the drawing: the whole clip in grey, and the played part over
 * it in the clip's colour, clipped to the progress. Each is drawn as an audio
 * editor draws a recording: the band the signal swings through, and its RMS
 * loudness as a darker core.
 */
function waveformLayers(waveform: Waveform): SVGSVGElement[] {
  const { peak, rms } = waveformPaths(waveform);
  return ['audio-wave-rest', 'audio-wave-played'].map((name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', name);
    svg.setAttribute('viewBox', `0 0 ${waveform.max.length} 100`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const [part, d] of [['audio-wave-peak', peak], ['audio-wave-rms', rms]] as const) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', part);
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  });
}

/**
 * The two shapes of a waveform, in a box `slices` wide and 100 high with the
 * centre line at 50. Each is one closed outline stepping slice by slice --
 * along the top through how far each slice reaches up, back along the bottom
 * through how far it reaches down -- rather than a column per slice, whose
 * shared edges would show as seams once the box is scaled. The RMS core is
 * the same each way, but never past the band. A hairline stays where the clip
 * is silent, so a quiet stretch still reads as part of it.
 */
export function waveformPaths(waveform: Waveform): { peak: string; rms: string } {
  const reach = (level: number): number => Math.max(0.5, (level / AUDIO_WAVE_LEVELS) * 49);
  const outline = (up: readonly number[], down: readonly number[]): string => {
    let d = '';
    up.forEach((level, i) => {
      const y = (50 - reach(level)).toFixed(1);
      d += i === 0 ? `M0 ${y}H1` : `V${y}H${i + 1}`;
    });
    for (let i = down.length - 1; i >= 0; i--) d += `V${(50 + reach(down[i])).toFixed(1)}H${i}`;
    return `${d}Z`;
  };
  const coreUp = waveform.rms.map((level, i) => Math.min(level, waveform.max[i]));
  const coreDown = waveform.rms.map((level, i) => Math.min(level, waveform.min[i]));
  return { peak: outline(waveform.max, waveform.min), rms: outline(coreUp, coreDown) };
}

const measured = new Map<string, Promise<Waveform | null>>();

/** A waveform measured in the page from the file itself, once per URL. */
function measuredWaveform(url: string): Promise<Waveform | null> {
  let pending = measured.get(url);
  if (!pending) {
    pending = measure(url);
    measured.set(url, pending);
  }
  return pending;
}

async function measure(url: string): Promise<Waveform | null> {
  const Context = typeof window === 'undefined'
    ? undefined
    : (window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext);
  if (!Context || typeof fetch !== 'function') return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const bytes = await response.arrayBuffer();
    const context = new Context(1, 1, 44100);
    const decoded = await context.decodeAudioData(bytes);
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
    return waveformOfChannels(channels);
  } catch {
    return null;
  }
}

/** Keep the drawing in step with the `<audio>` while it plays. */
function watchProgress(body: HTMLElement, audio: HTMLAudioElement, el: AudioEl): void {
  let frame = 0;
  const tick = (): void => {
    updateProgress(body, audio, el);
    frame = !audio.paused && body.isConnected ? requestAnimationFrame(tick) : 0;
  };
  const kick = (): void => {
    if (frame === 0) frame = requestAnimationFrame(tick);
    updateProgress(body, audio, el);
  };
  for (const type of ['play', 'pause', 'seeked', 'loadedmetadata', 'ended', 'timeupdate']) {
    audio.addEventListener(type, kick);
  }
  updateProgress(body, audio, el);
}

/**
 * The trim window an `<audio>` plays, from what the element wrote onto it
 * (the element itself may have been patched since the listeners were set).
 */
export function audioWindow(audio: HTMLAudioElement): { start: number; end: number } {
  const start = Number(audio.dataset.start) || 0;
  const stored = audio.dataset.end === undefined ? Number.NaN : Number(audio.dataset.end);
  const duration = Number.isFinite(audio.duration) ? audio.duration : Number.NaN;
  const end = Number.isFinite(stored) ? stored : duration;
  return { start, end: Number.isFinite(end) && end > start ? end : Number.NaN };
}

function updateProgress(body: HTMLElement, audio: HTMLAudioElement, _el: AudioEl): void {
  const { start, end } = audioWindow(audio);
  const length = end - start;
  const at = Math.max(0, audio.currentTime - start);
  const fraction = Number.isFinite(length) && length > 0 ? Math.min(1, at / length) : 0;
  body.style.setProperty('--audio-progress', String(fraction));
  body.classList.toggle('audio-playing', !audio.paused);
  body.classList.toggle('audio-started', fraction > 0 || !audio.paused);
  for (const button of body.querySelectorAll<HTMLElement>('.audio-play')) {
    const playing = !audio.paused;
    const want = playing ? PAUSE_ICON : PLAY_ICON;
    const path = button.querySelector('path');
    if (path && path.getAttribute('d') !== want) path.setAttribute('d', want);
    button.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }
  const clock = body.querySelector<HTMLElement>('.audio-clock');
  if (clock) {
    const text = Number.isFinite(length)
      ? (audio.paused && fraction === 0 ? formatClock(length / videoSpeedOf(audio)) : `${formatClock(at / videoSpeedOf(audio))} / ${formatClock(length / videoSpeedOf(audio))}`)
      : '';
    if (clock.textContent !== text) clock.textContent = text;
  }
}

function videoSpeedOf(audio: HTMLAudioElement): number {
  const rate = audio.defaultPlaybackRate;
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
}
