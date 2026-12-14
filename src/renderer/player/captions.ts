import type { VideoEl } from '../../shared/deck.js';

// Programmatic text tracks stay on the media element for its lifetime.
// Reuse one track when a pooled video changes slides or its captions change.
const tracks = new WeakMap<HTMLVideoElement, {
  captions?: VideoEl['captions'];
  track: TextTrack;
}>();

export function showCaptions(video: HTMLVideoElement, visible: boolean): void {
  const state = tracks.get(video);
  if (state?.captions) state.track.mode = visible ? 'showing' : 'hidden';
}

export function applyCaptions(video: HTMLVideoElement, captions: VideoEl['captions'], visible = true): void {
  let state = tracks.get(video);
  if (!state) {
    if (!captions) return;
    state = { track: video.addTextTrack('captions', 'Closed captions') };
    tracks.set(video, state);
  }
  if (state.captions !== captions) {
    const { track } = state;
    track.mode = 'hidden';
    for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
    // Let the media clock handle seeks, loops and playback-rate changes.
    for (const cue of captions?.cues ?? []) {
      track.addCue(new VTTCue(cue.start, cue.end, cue.text));
    }
    state.captions = captions;
    if (!captions) track.mode = 'disabled';
  }
  showCaptions(video, visible);
}
