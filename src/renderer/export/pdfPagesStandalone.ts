/**
 * The standalone export's stand-in for src/renderer/player/pdfPages.ts.
 *
 * The export is one classic script opened from file://, where pdf.js can
 * neither start its worker nor fetch the PDF, so it does not draw PDFs: the
 * player sees DRAWS_PDF_PAGES false and shows the file in an `<embed>`.
 */

export const DRAWS_PDF_PAGES = false;

export function drawPdfPage(): void {
  throw new Error('the standalone export does not draw PDF pages');
}

export function whenPdfPageDrawn(): Promise<void> {
  return Promise.resolve();
}

export function openLocalPdf(): Promise<null> {
  return Promise.resolve(null);
}
