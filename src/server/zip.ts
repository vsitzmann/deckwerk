import { createWriteStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw, inflateRawSync } from 'node:zlib';
import {
  CENTRAL_HEADER_SIZE,
  centralHeader,
  crc32,
  encodeName,
  endOfCentralDirectory,
  EOCD_SIZE,
  LOCAL_HEADER_SIZE,
  localHeader,
  type ZipRecord,
} from '../shared/zip.js';

/**
 * Deck archives on the server: streamed out one file at a time for downloads,
 * and read back in for imports. The format itself lives in `shared/zip.ts`,
 * which the collab client uses to build an archive of a deck folder in the
 * browser; this module is the Node half — streaming, and inflate for archives
 * that reach us from other tools.
 */

export { crc32 };

export interface ZipFile {
  /** Forward-slash relative path inside the archive. */
  name: string;
  /** Called once, when the file's turn comes; only one file is held in memory. */
  load: () => Promise<Buffer>;
}

function write(out: Writable, chunk: Uint8Array): Promise<void> {
  return out.write(chunk)
    ? Promise.resolve()
    : new Promise((resolve) => out.once('drain', resolve));
}

/** Stream `files` into `out` as a ZIP archive. Does not end the stream. */
export async function writeZip(out: Writable, files: ZipFile[]): Promise<void> {
  const records: ZipRecord[] = [];
  let offset = 0;

  for (const file of files) {
    const data = await file.load();
    const name = encodeName(file.name);
    const crc = crc32(data);
    const header = localHeader(name, crc, data.length);

    await write(out, header);
    await write(out, name);
    await write(out, data);

    records.push({ name, crc, size: data.length, offset });
    offset += header.length + name.length + data.length;
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const record of records) {
    const header = centralHeader(record);
    await write(out, header);
    await write(out, record.name);
    centralSize += header.length + record.name.length;
  }
  await write(out, endOfCentralDirectory(records.length, centralSize, centralStart));
}

/** One file recovered from an archive. */
export interface ZipEntry {
  /** Forward-slash relative path as it was stored. */
  name: string;
  data: Buffer;
}

/** Where one file sits in an archive, as its central directory records it. */
interface CentralEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

/**
 * Minimal ZIP reader, the counterpart of `writeZip`, for an archive that is
 * already in memory. An upload can be gigabytes: read that with `openZip`.
 *
 * Reads through the central directory rather than scanning for local headers,
 * so an entry whose local header defers its sizes to a data descriptor still
 * reads correctly. Our own archives are stored (method 0); deflate (method 8)
 * is supported too because an archive that has been round-tripped through
 * Finder, Explorer or `zip` arrives compressed. No ZIP64, matching the writer.
 */
export function readZip(archive: Buffer): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(archive);
  const directory = archive.subarray(archive.readUInt32LE(eocd + 16));
  return centralEntries(directory, archive.readUInt16LE(eocd + 10)).map((entry) => {
    const start = entry.localOffset + localHeaderLength(archive.subarray(entry.localOffset));
    const raw = archive.subarray(start, start + entry.compressedSize);
    const data = entry.method === 0 ? Buffer.from(raw) : inflateRawSync(raw);
    checkContents(entry, data.length, crc32(data));
    return { name: entry.name, data };
  });
}

/** One file in an archive on disk. */
export interface ZipFileEntry {
  /** Forward-slash relative path as it was stored. */
  name: string;
  /** Unpack it to `target`, checking its size and checksum on the way. */
  writeTo: (target: string) => Promise<void>;
}

export interface OpenZip {
  entries: ZipFileEntry[];
  close: () => Promise<void>;
}

/** How much of an archive is in memory at once; small enough that checksumming it never holds up the event loop. */
const CHUNK_SIZE = 256 * 1024;

/**
 * Open an archive on disk. Reads the same archives as `readZip`, but holds only
 * the file list: contents go from disk to disk a chunk at a time, so neither a
 * large archive nor a large video inside it costs memory.
 */
export async function openZip(path: string): Promise<OpenZip> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const tail = await readRange(file, Math.max(0, size - EOCD_SIZE - 0xffff), size);
    const eocd = findEndOfCentralDirectory(tail);
    const start = tail.readUInt32LE(eocd + 16);
    const end = start + tail.readUInt32LE(eocd + 12);
    if (end > size) throw new Error('damaged zip: bad central directory');
    const directory = await readRange(file, start, end);
    const entries = centralEntries(directory, tail.readUInt16LE(eocd + 10)).map((entry) => ({
      name: entry.name,
      writeTo: (target: string) => unpackEntry(file, size, entry, target),
    }));
    return { entries, close: () => file.close() };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function unpackEntry(file: FileHandle, archiveSize: number, entry: CentralEntry, target: string): Promise<void> {
  const headerEnd = Math.min(archiveSize, entry.localOffset + LOCAL_HEADER_SIZE);
  const header = await readRange(file, entry.localOffset, headerEnd);
  const start = entry.localOffset + localHeaderLength(header);
  const end = start + entry.compressedSize;
  if (end > archiveSize) throw new Error(`damaged zip: "${entry.name}" is cut short`);

  async function* stored(): AsyncGenerator<Buffer> {
    for (let at = start; at < end; at += CHUNK_SIZE) {
      yield await readRange(file, at, Math.min(end, at + CHUNK_SIZE));
    }
  }
  async function* checked(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    let size = 0;
    let crc = 0;
    for await (const chunk of source) {
      size += chunk.length;
      // Stop at the first byte too many: a small deflated entry can unpack to
      // far more than it declares, and this is going to disk.
      if (size > entry.size) break;
      crc = crc32(chunk, crc);
      yield chunk;
    }
    checkContents(entry, size, crc);
  }

  if (entry.method === 0) await pipeline(stored, checked, createWriteStream(target));
  else await pipeline(stored, createInflateRaw(), checked, createWriteStream(target));
}

/** Bytes `start` to `end` (exclusive) of a file; throws if it ends before that. */
async function readRange(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(Math.max(0, end - start));
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled);
    if (bytesRead === 0) throw new Error('damaged zip: the archive is cut short');
    filled += bytesRead;
  }
  return buffer;
}

/** The files a central directory lists, leaving out directories. */
function centralEntries(directory: Buffer, count: number): CentralEntry[] {
  const entries: CentralEntry[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + CENTRAL_HEADER_SIZE > directory.length || directory.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('damaged zip: bad central header');
    }
    const nameLength = directory.readUInt16LE(cursor + 28);
    const extraLength = directory.readUInt16LE(cursor + 30);
    const commentLength = directory.readUInt16LE(cursor + 32);
    const nameStart = cursor + CENTRAL_HEADER_SIZE;
    const entry: CentralEntry = {
      name: directory.toString('utf8', nameStart, nameStart + nameLength),
      method: directory.readUInt16LE(cursor + 10),
      crc: directory.readUInt32LE(cursor + 16),
      compressedSize: directory.readUInt32LE(cursor + 20),
      size: directory.readUInt32LE(cursor + 24),
      localOffset: directory.readUInt32LE(cursor + 42),
    };
    cursor = nameStart + nameLength + extraLength + commentLength;

    // Directory entries are recorded as zero-length names ending in '/'.
    if (entry.name.endsWith('/')) continue;
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`unsupported zip compression method ${entry.method} for "${entry.name}"`);
    }
    entries.push(entry);
  }
  return entries;
}

/** How far past the start of a local header its file's contents begin. */
function localHeaderLength(header: Buffer): number {
  if (header.length < LOCAL_HEADER_SIZE || header.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('damaged zip: bad local header');
  }
  return LOCAL_HEADER_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28);
}

function checkContents(entry: CentralEntry, size: number, crc: number): void {
  if (size !== entry.size) throw new Error(`damaged zip: wrong size for "${entry.name}"`);
  if (crc !== entry.crc) throw new Error(`damaged zip: checksum mismatch for "${entry.name}"`);
}

/**
 * The EOCD is the last 22 bytes unless the archive carries a trailing comment,
 * so search backwards over the largest comment a 16-bit length allows.
 */
function findEndOfCentralDirectory(archive: Buffer): number {
  const earliest = Math.max(0, archive.length - EOCD_SIZE - 0xffff);
  for (let i = archive.length - EOCD_SIZE; i >= earliest; i--) {
    if (archive.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('not a zip archive');
}
