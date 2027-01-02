import type { VideoEl } from '../../shared/deck.js';

/** Use the browser's WebVTT parser, including cue identifiers and multiline text. */
export async function readCaptions(file: File): Promise<NonNullable<VideoEl['captions']>> {
  const video = document.createElement('video');
  const track = document.createElement('track');
  const url = URL.createObjectURL(new Blob([file], { type: 'text/vtt' }));
  const invalid = new Error('Choose a WebVTT file with at least one valid caption.');
  try {
    await new Promise<void>((resolve, reject) => {
      track.onload = () => resolve();
      track.onerror = () => reject(invalid);
      track.kind = 'captions';
      track.src = url;
      video.append(track);
      track.track.mode = 'hidden';
    });
    const cues = Array.from(track.track.cues ?? [])
      .filter((cue): cue is VTTCue => cue instanceof VTTCue && cue.endTime > cue.startTime)
      .map(cue => ({ start: cue.startTime, end: cue.endTime, text: cue.text }));
    if (!cues.length) throw invalid;
    return { name: file.name, cues };
  } finally {
    URL.revokeObjectURL(url);
  }
}
