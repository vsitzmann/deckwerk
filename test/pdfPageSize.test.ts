import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pdfPageSize, pdfPageSizeOf } from '../src/main/pdfPageSize.js';

/** A PDF's bytes from its objects, numbered from 1, with a trailer naming the
 *  catalog (object 1). The reader never consults the xref. */
const pdf = (...objects: string[]): Buffer =>
  Buffer.from(`%PDF-1.4\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join('')}`
    + 'trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');

const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';

/** An object stream holding `objects` (number → body), as PDF 1.5 writes them. */
function objectStream(number: number, objects: Array<[number, string]>): Buffer {
  let offset = 0;
  const header: string[] = [];
  const bodies: string[] = [];
  for (const [n, body] of objects) {
    header.push(`${n} ${offset}`);
    bodies.push(body);
    offset += body.length + 1;
  }
  const head = `${header.join(' ')} `;
  const stream = deflateSync(Buffer.from(head + bodies.join(' '), 'latin1'));
  return Buffer.concat([
    Buffer.from(`${number} 0 obj\n<< /Type /ObjStm /N ${objects.length} /First ${head.length} /Filter /FlateDecode /Length ${stream.length} >>\nstream\n`, 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
}

describe('pdfPageSizeOf', () => {
  it('reads a US Letter page as the viewer shows it at 100%', async () => {
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 816, height: 1056 });
  });

  it('prefers the CropBox, which is what a viewer draws', async () => {
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [36 36 576 756] >>');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 720, height: 960 });
  });

  it('turns the page by its /Rotate', async () => {
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate 90 >>');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 1056, height: 816 });
  });

  it('inherits the box from /Pages when the page has none', async () => {
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 842 595] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Font << >> >> >>');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 1123, height: 793 });
  });

  it('lets an inherited CropBox win over the page\'s own MediaBox', async () => {
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /CropBox [0 0 300 150] >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 400, height: 200 });
  });

  it('follows a nested page tree to page 1, not the first page in the file', async () => {
    // The file lists a landscape page before the portrait page 1.
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] >>',
      '<< /Type /Pages /Parent 2 0 R /Kids [5 0 R] /Count 1 /Rotate 0 >>',
      '<< /Type /Page /Parent 4 0 R /MediaBox [0 0 612 792] >>');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 816, height: 1056 });
  });

  it('takes the newest copy of a page an incremental save rewrote', async () => {
    // Acrobat appends a rewritten object after the original, with a new trailer.
    const original = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>');
    const update = Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate 270 >>\nendobj\n'
      + 'trailer\n<< /Root 1 0 R /Prev 9 >>\n%%EOF\n', 'latin1');
    expect(await pdfPageSizeOf(Buffer.concat([original, update]))).toEqual({ width: 1056, height: 816 });
  });

  it('resolves a box given by reference', async () => {
    const bytes = pdf(CATALOG,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox 4 0 R >>',
      '[0 0 612 792]');
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 816, height: 1056 });
  });

  it('reads a page kept in a compressed object stream (PDF 1.5+)', async () => {
    const bytes = Buffer.concat([
      Buffer.from(`%PDF-1.5\n1 0 obj\n${CATALOG}\nendobj\n`, 'latin1'),
      objectStream(4, [
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2384 3370] >>'],
      ]),
      Buffer.from('5 0 obj\n<< /Type /XRef /Root 1 0 R /Size 6 >>\nstream\n\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    expect(await pdfPageSizeOf(bytes)).toEqual({ width: 3179, height: 4493 });
  });

  it('answers null for what it cannot read, so the importer keeps its fallback', async () => {
    // No box anywhere, no catalog, and a file that is not a PDF at all.
    expect(await pdfPageSizeOf(pdf(CATALOG, '<< /Type /Pages /Kids [3 0 R] >>', '<< /Type /Page >>'))).toBeNull();
    expect(await pdfPageSizeOf(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page /MediaBox [0 0 1 1] >>\nendobj\n'))).toBeNull();
    expect(await pdfPageSizeOf(Buffer.from('not a pdf'))).toBeNull();
  });

  it('reads a file larger than one step of its scan, with headers across the seams', async () => {
    // Several megabytes of image data first, so the page tree sits pieces in.
    const padding = Buffer.alloc(3 * 1024 * 1024 + 17, 0x41);
    const bytes = Buffer.concat([
      Buffer.from('%PDF-1.4\n9 0 obj\n<< /Length 3145745 >>\nstream\n', 'latin1'),
      padding,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
      pdf(CATALOG,
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1440 810] >>').subarray('%PDF-1.4\n'.length),
    ]);
    const dir = await mkdtemp(join(tmpdir(), 'pdf-page-size-'));
    try {
      await writeFile(join(dir, 'big.pdf'), bytes);
      expect(await pdfPageSize(join(dir, 'big.pdf'))).toEqual({ width: 1920, height: 1080 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
