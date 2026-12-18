/**
 * The EXIF orientation of a JPEG, read from its first bytes.
 *
 * A phone stores a portrait photo as landscape pixels plus a tag that says
 * "turn this a quarter turn when you show it" (an iPhone writes 4032×3024 with
 * orientation 6). Chromium honours the tag, and so does ffmpeg when it decodes,
 * but ffprobe reports the stored size: without this, a portrait photo is
 * measured as landscape, gets a landscape box, stretches when cropped, and is
 * squashed by the web export.
 *
 * Only JPEG is read: that is where the tag lives in practice and the one format
 * ffmpeg rotates on decode, so the size reported here and the pixels ffmpeg
 * produces stay in step.
 */

/** Orientation values 5–8 are drawn a quarter turn round, so width and height trade places. */
export function orientationSwapsAxes(orientation: number | null): boolean {
  return orientation !== null && orientation >= 5 && orientation <= 8;
}

/**
 * The EXIF Orientation tag (1–8) of a JPEG whose first bytes are `bytes`, or
 * null when the data is not a JPEG, carries no EXIF block, has no orientation,
 * or is malformed. The APP1 block sits before the image data, so the first
 * 64 KiB of the file is always enough.
 */
export function jpegExifOrientation(bytes: Uint8Array): number | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    // Fill bytes between segments.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Start of scan or end of image: no EXIF block came before the pixels.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = view.getUint16(at + 2);
    if (length < 2) return null;
    const start = at + 4;
    if (marker === 0xe1 && isExifHeader(bytes, start)) {
      return tiffOrientation(view, start + 6, Math.min(bytes.length, at + 2 + length));
    }
    at += 2 + length;
  }
  return null;
}

function isExifHeader(bytes: Uint8Array, at: number): boolean {
  // "Exif\0\0"
  return at + 6 <= bytes.length
    && bytes[at] === 0x45 && bytes[at + 1] === 0x78 && bytes[at + 2] === 0x69
    && bytes[at + 3] === 0x66 && bytes[at + 4] === 0 && bytes[at + 5] === 0;
}

/** Orientation (tag 0x0112) from IFD0 of the TIFF structure at `tiff`. */
function tiffOrientation(view: DataView, tiff: number, end: number): number | null {
  if (tiff + 8 > end) return null;
  const order = view.getUint16(tiff);
  const little = order === 0x4949; // "II"
  if (!little && order !== 0x4d4d) return null; // "MM"
  if (view.getUint16(tiff + 2, little) !== 42) return null;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return null;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return null;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    // SHORT (type 3), one value, stored in the first two bytes of the value field.
    if (view.getUint16(entry + 2, little) !== 3) return null;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}
