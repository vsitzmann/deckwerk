/**
 * A PDF on a slide, drawn by pdf.js into an ordinary picture.
 *
 * The player used to put the PDF in an `<embed>` and let Chromium's PDF
 * viewer draw it. That viewer is a whole browser page per instance: every
 * place a PDF shows (the canvas, each rail thumbnail, Speaker View's
 * previews) loaded the entire file into its own process, a 2-slide deck with
 * two 150 MB slide decks on it ran sixteen of them, and after some drops
 * Chromium stopped compositing them, so every PDF on the slide went black
 * until the slide was laid out again. A plugin also never paints into print
 * output.
 *
 * Here pdf.js reads only the byte ranges it needs (deck: and the collab
 * server both answer Range requests), draws the first page once per size it
 * is shown at, and the result is a blob URL handed to an `<img>`. From there a
 * PDF is a picture like any other: fit, crop, effects, thumbnails, print.
 *
 * The standalone web export cannot use this (a classic script opened from
 * file:// can neither start pdf.js's worker nor fetch the file), so its build
 * aliases this module to src/renderer/export/pdfPagesStandalone.ts, which
 * declines and leaves the player on the `<embed>`.
 */

/** Rendered sizes, by the long edge in pixels. A picture is drawn at the
 *  smallest of these at least twice the long edge it is shown at. */
const LONG_EDGES = [1024, 2048, 4096] as const;
/** How many rendered pages to keep, newest last. */
const KEEP_RENDERS = 48;
/** pdf.js range requests, sized so a page's objects arrive in a few rounds. */
const CHUNK = 256 * 1024;
/** Pages drawn at once. Each holds a canvas of up to 4096 px a side (64 MB),
 *  so a deck of PDFs printing or opening Speaker View draws a few at a time. */
const DRAWS_AT_ONCE = 3;
/** A draw that has not finished by then gives up. pdf.js itself never times
 *  out a range it asked for, and print waits on every picture. */
export const PDF_DRAW_TIMEOUT_MS = 20_000;

type PdfJs = typeof import('pdfjs-dist');
type LoadedPdfJs = { lib: PdfJs; worker: InstanceType<PdfJs['PDFWorker']> };

let pdfjs: Promise<LoadedPdfJs> | null = null;
const renders = new Map<string, Promise<string | null>>();
const pending = new WeakMap<HTMLImageElement, Promise<void>>();
let drawing = 0;
const waiting: Array<() => void> = [];

/** Whether this build draws PDFs itself; the export's stand-in says no. */
export const DRAWS_PDF_PAGES = true;

/**
 * Give `image` the first page of the PDF at `url`, drawn for a box whose long
 * edge is `boxLongEdge` slide pixels. Returns at once; the picture gets its
 * source when the page is drawn, or an `error` event if it cannot be.
 */
export function drawPdfPage(image: HTMLImageElement, url: string, boxLongEdge: number): void {
  image.dataset.pdfSrc = url;
  const wanted = Math.max(1, boxLongEdge) * 2;
  const longEdge = LONG_EDGES.find((edge) => edge >= wanted) ?? LONG_EDGES[LONG_EDGES.length - 1];
  const ready = renderedPage(url, longEdge).then((blobUrl) => {
    if (image.dataset.pdfSrc !== url) return;
    if (!blobUrl) {
      image.dispatchEvent(new Event('error'));
      return;
    }
    image.src = blobUrl;
    return image.decode().catch(() => {});
  });
  pending.set(image, ready);
}

/** Resolves once a picture `drawPdfPage` was given has its page (or gave up).
 *  Anything else resolves at once. Print and capture wait on this, because a
 *  picture with no source yet already counts as `complete`. */
export function whenPdfPageDrawn(image: HTMLImageElement): Promise<void> {
  return pending.get(image) ?? Promise.resolve();
}

function renderedPage(url: string, longEdge: number): Promise<string | null> {
  const key = `${longEdge} ${url}`;
  const cached = renders.get(key);
  if (cached) {
    // Most recently used goes last.
    renders.delete(key);
    renders.set(key, cached);
    return cached;
  }
  const render: Promise<string | null> = oneAtATime(() => drawFirstPage(url, longEdge)).catch((error: unknown) => {
    console.warn(`Could not draw ${url}:`, error);
    // Forget the failure, so the next render tries again; not a newer entry.
    if (renders.get(key) === render) renders.delete(key);
    return null;
  });
  renders.set(key, render);
  while (renders.size > KEEP_RENDERS) {
    const [oldestKey, oldest] = renders.entries().next().value as [string, Promise<string | null>];
    renders.delete(oldestKey);
    // Pictures already showing the old page keep it until they are redrawn.
    void oldest.then((blobUrl) => { if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000); });
  }
  return render;
}

async function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  while (drawing >= DRAWS_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  drawing++;
  try {
    return await work();
  } finally {
    drawing--;
    waiting.shift()?.();
  }
}

async function drawFirstPage(url: string, longEdge: number): Promise<string> {
  const { lib, worker } = await loadPdfJs();
  // A range read that fails, or a draw that stalls, ends the whole draw: pdf.js
  // would otherwise wait for the missing bytes forever.
  let fail: (error: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  const timer = setTimeout(() => fail(new Error(`timed out after ${PDF_DRAW_TIMEOUT_MS} ms`)), PDF_DRAW_TIMEOUT_MS);
  const step = <T>(work: Promise<T>): Promise<T> => Promise.race([work, failed]);
  let task: ReturnType<PdfJs['getDocument']> | null = null;
  try {
    const head = await step(fetchRange(url, 0, CHUNK - 1));
    task = head.total !== null && head.total > head.bytes.byteLength
      ? lib.getDocument({
        range: rangeTransport(lib, url, head.total, head.bytes, fail),
        worker,
        disableAutoFetch: true,
        rangeChunkSize: CHUNK,
        isEvalSupported: false,
      })
      // A server that ignored the Range header sent the whole file.
      : lib.getDocument({ data: head.bytes, worker, isEvalSupported: false });
    const pdf = await step(task.promise);
    const page = await step(pdf.getPage(1));
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: longEdge / Math.max(natural.width, natural.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no 2D canvas');
      // A PDF page is paper: what it leaves unpainted is white, not transparent.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await step(page.render({ canvasContext: context, viewport }).promise);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('could not encode the page');
      return URL.createObjectURL(blob);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    clearTimeout(timer);
    // The page is a picture now (or never will be): nothing of the document
    // needs to stay. The shared worker stays for the next draw.
    void task?.destroy();
  }
}

function loadPdfJs(): Promise<LoadedPdfJs> {
  if (pdfjs) return pdfjs;
  const loading: Promise<LoadedPdfJs> = Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]).then(([lib, workerUrl]) => {
    lib.GlobalWorkerOptions.workerSrc = workerUrl.default;
    // One worker for every draw, rather than one started (and ended) per page.
    const worker = new lib.PDFWorker();
    // A worker that cannot start fails each draw through getDocument; start
    // a fresh one for the next draw rather than keep the broken one.
    worker.promise.catch(() => { if (pdfjs === loading) pdfjs = null; });
    return { lib, worker };
  });
  // A chunk that failed to load may load next time.
  loading.catch(() => { if (pdfjs === loading) pdfjs = null; });
  pdfjs = loading;
  return loading;
}

async function fetchRange(url: string, start: number, end: number): Promise<{ bytes: Uint8Array; total: number | null }> {
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (response.status !== 206) return { bytes, total: bytes.byteLength };
  const total = Number(/\/(\d+)\s*$/.exec(response.headers.get('Content-Range') ?? '')?.[1]);
  return { bytes, total: Number.isFinite(total) ? total : null };
}

function rangeTransport(lib: PdfJs, url: string, total: number, head: Uint8Array, fail: (error: Error) => void) {
  const transport = new lib.PDFDataRangeTransport(total, head);
  transport.requestDataRange = (begin: number, end: number) => {
    fetchRange(url, begin, end - 1)
      .then(({ bytes }) => transport.onDataRange(begin, bytes))
      .catch((error: unknown) => fail(new Error(`could not read ${url} at ${begin}: ${String(error)}`)));
  };
  return transport;
}
