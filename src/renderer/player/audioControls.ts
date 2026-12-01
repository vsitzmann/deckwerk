import { audioWindow } from './audioRender.js';
import { isolatePointer, suppressNextClick } from './pointerIsolation.js';

/**
 * The presenter's hand on an audio clip that shows controls: its play button
 * plays and pauses it, the waveform (or the icon's track) seeks where it is
 * pressed and follows a drag, and pressing the speaker icon itself plays and
 * pauses, as in PowerPoint. None of these presses reach the page's
 * advance-on-click (pointerIsolation.ts).
 *
 * Returns the teardown. The player mounts it for live slides only; previews
 * never take input.
 */
export function mountAudioControls(
  audio: HTMLAudioElement,
  actions: { play: () => void; pause: () => void },
): () => void {
  const body = audio.parentElement;
  if (!body) return () => {};
  const cleanups: Array<() => void> = [];

  const toggle = (event: Event): void => {
    event.preventDefault();
    if (audio.paused) actions.play();
    else actions.pause();
  };
  const toggles = [...body.querySelectorAll<HTMLElement>('.audio-play, .audio-icon')];
  for (const control of toggles) {
    cleanups.push(isolatePointer(control));
    control.addEventListener('click', toggle);
    cleanups.push(() => control.removeEventListener('click', toggle));
  }

  for (const track of body.querySelectorAll<HTMLElement>('.audio-wave, .audio-track')) {
    cleanups.push(isolatePointer(track));
    const seekTo = (clientX: number): void => {
      const box = track.getBoundingClientRect();
      if (box.width <= 0) return;
      const fraction = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
      const { start, end } = audioWindow(audio);
      if (!Number.isFinite(end)) return;
      audio.currentTime = start + fraction * (end - start);
    };
    const onDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      event.preventDefault();
      seekTo(event.clientX);
      track.setPointerCapture?.(event.pointerId);
      const onMove = (move: PointerEvent): void => seekTo(move.clientX);
      const onUp = (up: PointerEvent): void => {
        track.removeEventListener('pointermove', onMove);
        track.removeEventListener('pointerup', onUp);
        track.removeEventListener('pointercancel', onUp);
        // Released off the track, the click lands on the slide.
        if (!track.contains(up.target as Node)) suppressNextClick();
      };
      track.addEventListener('pointermove', onMove);
      track.addEventListener('pointerup', onUp);
      track.addEventListener('pointercancel', onUp);
    };
    track.addEventListener('pointerdown', onDown);
    cleanups.push(() => track.removeEventListener('pointerdown', onDown));
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
