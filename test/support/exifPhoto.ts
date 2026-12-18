import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { getFfmpegPath } from '../../src/main/ffmpeg.js';

/**
 * A synthetic phone photo: pixels stored landscape, with the EXIF orientation
 * a phone writes when it was held upright (6, "turn 90° clockwise"), so every
 * viewer shows it portrait. No real photograph is needed or used.
 */
export function writeTurnedPhoto(path: string, size = { w: 4032, h: 3024 }): void {
  const plain = `${path}.plain.jpg`;
  // Noise over a test pattern: a photo-like file of a few megabytes, not a
  // flat card that compresses to nothing.
  execFileSync(getFfmpegPath(), [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${size.w}x${size.h}:rate=1`,
    '-vf', 'noise=alls=30:allf=t', '-frames:v', '1', '-q:v', '2', plain,
  ]);
  const jpeg = readFileSync(plain);
  rmSync(plain, { force: true });
  writeFileSync(path, withExifOrientation(jpeg, 6));
}

/** A JPEG with an APP1 Exif segment carrying `orientation`, right after SOI. */
export function withExifOrientation(jpeg: Buffer, orientation: number): Buffer {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation, SHORT
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const length = payload.length + 2;
  const segment = Buffer.concat([Buffer.from([0xff, 0xe1, length >> 8, length & 0xff]), payload]);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}
