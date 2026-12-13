import { open } from 'node:fs/promises';
import { inflate } from 'node:zlib';
import { promisify } from 'node:util';

/**
 * The size a PDF's first page shows at, in CSS pixels, read from the file.
 *
 * ffprobe cannot open a PDF, so the importer used to give every one a
 * 1400x1000 box whatever its page: a portrait paper or a tall poster landed
 * landscape. The page's shape is written in the file as its `/CropBox` (what a
 * viewer shows) or `/MediaBox`, in points, turned by `/Rotate`, each of which
 * a page may inherit from the `/Pages` nodes above it.
 *
 * This is a reader for that one fact, not a PDF parser. It goes through the
 * file once in small pieces, noting where each object starts (a later
 * definition of an object, from an incremental save, replaces an earlier
 * one), which object is the catalog, and which objects are compressed object
 * streams; then it walks catalog → `/Pages` → first kid down to page 1,
 * reading only those objects. Nothing holds the whole file, and no step blocks
 * the event loop for long: the importer runs on the Electron main process and
 * on the collaboration server, where a 150 MB slide deck read whole stalled
 * every window, or every collaborator, for a fifth of a second.
 *
 * A file it cannot read (encrypted object streams, no catalog) answers null,
 * and the importer keeps its fallback.
 */

/** Chromium's viewer draws a page at 100% as 96 CSS px per 72 pt. */
const PX_PER_PT = 96 / 72;
/** How much of the file one step of the scan reads. */
const SCAN_CHUNK = 1024 * 1024;
/** Kept from the previous piece, so a header split across two is still seen. */
const OVERLAP = 64;
/** Enough of an object to hold its dictionary. */
const OBJECT_READ = 64 * 1024;
/** Page trees deeper than this are taken as broken (or cyclic). */
const MAX_DEPTH = 32;
/** Cap object-stream reads and decompression to prevent OOM on crafted PDFs. */
const MAX_OBJSTM_BYTES = 16 * 1024 * 1024;

const inflateAsync = promisify(inflate);

export interface PdfPageSize {
  width: number;
  height: number;
}

/** Reads `length` bytes at `position`, or fewer at the end of the file. */
type ReadAt = (position: number, length: number) => Promise<Buffer>;

export async function pdfPageSize(path: string): Promise<PdfPageSize | null> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    return await pageSize(size, async (position, length) => {
      const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - position)));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      return buffer.subarray(0, bytesRead);
    });
  } finally {
    await handle.close();
  }
}

/** The same, for bytes already in memory. */
export function pdfPageSizeOf(bytes: Uint8Array): Promise<PdfPageSize | null> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return pageSize(buffer.length, async (position, length) => buffer.subarray(position, position + length));
}

interface ObjectIndex {
  /** Object number → where its `n g obj` header starts; the last one wins. */
  offsets: Map<number, number>;
  /** Object numbers of compressed object streams. */
  objectStreams: Set<number>;
  /** The catalog, from the last trailer (or xref stream) naming one. */
  root: number | null;
  /** Objects that say `/Type /Catalog`, for a file whose trailer is lost. */
  catalogs: number[];
}

async function pageSize(size: number, readAt: ReadAt): Promise<PdfPageSize | null> {
  const index = await scan(size, readAt);
  const objects = new ObjectReader(index, readAt);
  const catalogNumber = index.root ?? index.catalogs.at(-1);
  if (catalogNumber === undefined) return null;
  const catalog = await objects.get(catalogNumber);
  let node = await objects.resolve(catalog && valueOf(catalog, 'Pages'));
  // Inheritable attributes, nearest ancestor last.
  const inherited: { CropBox?: string; MediaBox?: string; Rotate?: string } = {};
  for (let depth = 0; node && depth < MAX_DEPTH; depth++) {
    for (const key of ['CropBox', 'MediaBox', 'Rotate'] as const) {
      const value = valueOf(node, key);
      if (value !== null) inherited[key] = value;
    }
    if (/\/Type\s*\/Page(?![A-Za-z])/.test(node)) {
      const box = parseBox(await objects.resolve(inherited.CropBox ?? null))
        ?? parseBox(await objects.resolve(inherited.MediaBox ?? null));
      if (!box) return null;
      const rotate = Number(await objects.resolve(inherited.Rotate ?? null) ?? 0);
      const quarterTurned = Math.abs(Math.round(rotate / 90)) % 2 === 1;
      const width = Math.round((quarterTurned ? box.h : box.w) * PX_PER_PT);
      const height = Math.round((quarterTurned ? box.w : box.h) * PX_PER_PT);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    const kids = await objects.resolve(valueOf(node, 'Kids'));
    const first = kids && /^\[\s*(\d+)\s+\d+\s+R/.exec(kids);
    node = first ? await objects.get(Number(first[1])) : null;
  }
  return null;
}

/** One pass over the file, a piece at a time, building the object index. */
async function scan(size: number, readAt: ReadAt): Promise<ObjectIndex> {
  const index: ObjectIndex = { offsets: new Map(), objectStreams: new Set(), root: null, catalogs: [] };
  let carry = '';
  /** The object whose header was seen last, wherever its body runs to. */
  let current: number | null = null;
  for (let position = 0; position < size; position += SCAN_CHUNK) {
    const piece = (await readAt(position, SCAN_CHUNK)).toString('latin1');
    const text = carry + piece;
    const base = position - carry.length;
    // Headers, type markers and roots, in file order, so each marker belongs
    // to the object whose header came before it.
    const marks = /(?<![\d.])(\d+)\s+\d+\s+obj\b|\/Type\s*\/(ObjStm|Catalog)(?![A-Za-z])|\/Root\s+(\d+)\s+\d+\s+R/g;
    for (const match of text.matchAll(marks)) {
      // The overlap was read last time; only what ends in the new piece counts.
      if (match.index + match[0].length <= carry.length) continue;
      if (match[1] !== undefined) {
        current = Number(match[1]);
        index.offsets.set(current, base + match.index);
      } else if (match[2] === 'ObjStm' && current !== null) {
        index.objectStreams.add(current);
      } else if (match[2] === 'Catalog' && current !== null) {
        index.catalogs.push(current);
      } else if (match[3] !== undefined) {
        index.root = Number(match[3]);
      }
    }
    carry = text.slice(-OVERLAP);
  }
  return index;
}

/** Objects by number, read from the file (or an object stream) on demand. */
class ObjectReader {
  private packed: Map<number, string> | null = null;

  constructor(private readonly index: ObjectIndex, private readonly readAt: ReadAt) {}

  /** An object's body up to `stream` or `endobj`: its dictionary or value. */
  async get(number: number): Promise<string | null> {
    const offset = this.index.offsets.get(number);
    if (offset !== undefined && !this.index.objectStreams.has(number)) {
      const text = (await this.readAt(offset, OBJECT_READ)).toString('latin1');
      const header = /^(\d+)\s+\d+\s+obj\b/.exec(text);
      if (header && Number(header[1]) === number) {
        const body = text.slice(header[0].length);
        const end = body.search(/\bendobj\b|\bstream\r?\n/);
        return (end < 0 ? body : body.slice(0, end)).trim();
      }
    }
    return (await this.packedObjects()).get(number) ?? null;
  }

  /** A value, or the object it refers to (`12 0 R`). */
  async resolve(value: string | null): Promise<string | null> {
    if (value === null) return null;
    const reference = /^(\d+)\s+\d+\s+R$/.exec(value.trim());
    return reference ? this.get(Number(reference[1])) : value;
  }

  /** Every object kept in a compressed object stream, read once. */
  private async packedObjects(): Promise<Map<number, string>> {
    if (this.packed) return this.packed;
    this.packed = new Map();
    for (const streamNumber of this.index.objectStreams) {
      const offset = this.index.offsets.get(streamNumber);
      if (offset === undefined) continue;
      const head = (await this.readAt(offset, OBJECT_READ)).toString('latin1');
      const start = /\bstream\r?\n/.exec(head);
      if (!start) continue;
      const dictionary = head.slice(0, start.index);
      if (!/\/FlateDecode/.test(dictionary)) continue;
      const count = Number(/\/N\s+(\d+)/.exec(dictionary)?.[1]);
      const first = Number(/\/First\s+(\d+)/.exec(dictionary)?.[1]);
      // `/Length 12 0 R` names another object; read up to `endstream` then.
      const declared = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(dictionary);
      const length = declared && !declared[2] ? Number(declared[1]) : await this.lengthToEndstream(offset + start.index + start[0].length);
      if (!Number.isFinite(count) || !Number.isFinite(first) || !(length > 0) || length > MAX_OBJSTM_BYTES) continue;
      try {
        const compressed = await this.readAt(offset + start.index + start[0].length, length);
        const text = (await inflateAsync(compressed, { maxOutputLength: MAX_OBJSTM_BYTES })).toString('latin1');
        const pairs = text.slice(0, first).trim().split(/\s+/).map(Number);
        for (let i = 0; i + 1 < pairs.length && i / 2 < count; i += 2) {
          const from = first + pairs[i + 1];
          const to = i + 3 < pairs.length ? first + pairs[i + 3] : text.length;
          // `get` prefers a plain definition; between object streams, the
          // first one read keeps the object.
          if (!this.packed.has(pairs[i])) this.packed.set(pairs[i], text.slice(from, to).trim());
        }
      } catch {
        // Encrypted or damaged: nothing to read here.
      }
    }
    return this.packed;
  }

  private async lengthToEndstream(from: number): Promise<number> {
    for (let at = from; ; at += SCAN_CHUNK) {
      const text = (await this.readAt(at, SCAN_CHUNK)).toString('latin1');
      if (text.length === 0) return NaN;
      const end = text.indexOf('endstream');
      if (end >= 0) return at - from + end;
    }
  }
}

/**
 * The value of `/key` at the top level of a dictionary: a number, a name, a
 * reference, an array, or a dictionary. Nested dictionaries (a page's
 * `/Resources`) are skipped, so their keys are not taken for the page's.
 */
function valueOf(dictionary: string, key: string): string | null {
  let depth = 0;
  for (let i = 0; i < dictionary.length; i++) {
    if (dictionary.startsWith('<<', i)) { depth++; i++; continue; }
    if (dictionary.startsWith('>>', i)) { depth--; i++; continue; }
    if (depth !== 1 || dictionary[i] !== '/') continue;
    const name = /^\/([^\s/<>[\]()]+)/.exec(dictionary.slice(i, i + 64));
    if (!name || name[1] !== key) continue;
    const rest = dictionary.slice(i + name[0].length);
    const value = /^\s*(\d+\s+\d+\s+R\b|\[[^\]]*\]|[-+]?\d*\.?\d+|\/[^\s/<>[\]()]+)/.exec(rest);
    return value ? value[1] : null;
  }
  return null;
}

/** `[x0 y0 x1 y1]` → its size in points. */
function parseBox(value: string | null): { w: number; h: number } | null {
  const numbers = value && /^\[\s*([^\]]*)\]$/.exec(value.trim())?.[1].trim().split(/\s+/).map(Number);
  if (!numbers || numbers.length !== 4 || numbers.some((n) => !Number.isFinite(n))) return null;
  const [x0, y0, x1, y1] = numbers;
  return { w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}
