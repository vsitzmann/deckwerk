/**
 * Which page of a PDF goes on the slide: on drop, and again later from the
 * inspector's "Change page…".
 *
 * A PDF on a slide is a picture of one page (src/renderer/player/pdfPages.ts),
 * and a dropped PDF used to always show its first: a paper's figure on page 7
 * meant cropping a screenshot instead. When a PDF with more than one page is
 * dropped, this shows its pages as thumbnails, in the app's workflow-dialog
 * chrome, and answers the page chosen, or null when the drop is cancelled.
 *
 * Click selects, double-click or Return places, arrow keys move the
 * selection, Escape or a click on the backdrop cancels. Thumbnails are drawn
 * only as they scroll into view, so a 300-page deck opens at once.
 */
import { openLocalPdf, type LocalPdf } from '../player/pdfPages.js';
import type { OperationHandle } from './operationProgress.js';

/** Thumbnails are drawn at this long edge, about twice the size they show. */
const THUMB_LONG_EDGE = 320;

/**
 * Open a PDF for the picker, with the shared status-bar activity while it is
 * read: a 150 MB paper takes seconds to open, and the picker only appears
 * once it has. Quiet when it is quick (the indicator waits 500 ms).
 */
export async function openPdfForPicker(
  source: Blob | string,
  fileName: string,
  beginOperation?: (message: string) => OperationHandle,
): Promise<LocalPdf | null> {
  const operation = beginOperation?.(`Reading the pages of ${fileName}…`);
  try {
    return await openLocalPdf(source);
  } finally {
    operation?.finish();
  }
}

/** What placing a PDF already in the deck should show. */
export type PdfPlacement =
  /** The page chosen, and that page's size in CSS px (null if unread). */
  | { page: number; size: { width: number; height: number } | null }
  /** The person closed the picker: place nothing. */
  | 'cancelled'
  /** The PDF could not be read: place it as before, at page 1. */
  | null;

/**
 * Ask which page of a PDF already in the deck to place: from the Media
 * panel, or a pasted file once it is imported. One page asks nothing.
 */
export async function choosePdfPlacement(
  url: string,
  fileName: string,
  beginOperation?: (message: string) => OperationHandle,
): Promise<PdfPlacement> {
  const pdf = await openPdfForPicker(url, fileName, beginOperation);
  if (!pdf) return null;
  try {
    const page = pdf.pageCount > 1 ? await showPdfPagePicker(pdf, fileName) : 1;
    if (page === null) return 'cancelled';
    return { page, size: await pdf.pageSize(page).catch(() => null) };
  } finally {
    pdf.close();
  }
}

/** `assets/paper.1a2b3c4d.pdf` → `paper.pdf`: the name a person gave it. */
export function pdfDisplayName(src: string): string {
  const file = src.split('/').pop() ?? src;
  return file.replace(/\.[0-9a-f]{8}(\.pdf)$/i, '$1');
}

export interface PdfPagePickerOptions {
  /** The page selected when the picker opens. Default 1. */
  initialPage?: number;
  /** 'place' for a drop, 'change' for a PDF already on the slide. */
  purpose?: 'place' | 'change';
  returnFocus?: HTMLElement | null;
}

export function showPdfPagePicker(
  pdf: LocalPdf,
  fileName: string,
  options: PdfPagePickerOptions = {},
): Promise<number | null> {
  const purpose = options.purpose ?? 'place';
  const returnFocus = options.returnFocus
    ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'workflow-overlay';

    const dialog = document.createElement('section');
    dialog.className = 'workflow-dialog pdf-page-picker';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'pdf-page-picker-title');

    const title = document.createElement('h2');
    title.id = 'pdf-page-picker-title';
    title.textContent = 'Choose a page';
    const description = document.createElement('p');
    description.className = 'confirm-dialog-description';
    description.textContent = purpose === 'place'
      ? `${fileName} has ${pdf.pageCount} pages. Choose one to show. Sharing the deck or a web export includes the entire PDF.`
      : `${fileName} has ${pdf.pageCount} pages. Pick the one to show.`;

    const grid = document.createElement('div');
    grid.className = 'pdf-page-grid';
    grid.setAttribute('role', 'listbox');
    grid.setAttribute('aria-label', 'Pages');
    grid.tabIndex = 0;

    const blobUrls: string[] = [];
    const tiles: HTMLButtonElement[] = [];
    let selected = 1;

    const select = (page: number, scroll = true): void => {
      selected = Math.min(pdf.pageCount, Math.max(1, page));
      tiles.forEach((tile, i) => {
        const on = i + 1 === selected;
        tile.classList.toggle('selected', on);
        tile.setAttribute('aria-selected', String(on));
      });
      if (scroll) tiles[selected - 1]?.scrollIntoView({ block: 'nearest' });
      place.textContent = `${purpose === 'place' ? 'Place' : 'Show'} page ${selected}`;
    };

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const tile = entry.target as HTMLButtonElement;
        observer.unobserve(tile);
        const page = Number(tile.dataset.page);
        void pdf.drawPage(page, THUMB_LONG_EDGE).then((url) => {
          if (finished) {
            if (url) URL.revokeObjectURL(url);
            return;
          }
          const frame = tile.querySelector('.pdf-page-thumb')!;
          if (!url) {
            frame.classList.add('failed');
            return;
          }
          blobUrls.push(url);
          const img = document.createElement('img');
          img.alt = '';
          img.src = url;
          frame.replaceChildren(img);
        });
      }
    }, { root: grid, rootMargin: '200px' });

    for (let page = 1; page <= pdf.pageCount; page++) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'pdf-page-tile';
      tile.dataset.page = String(page);
      tile.setAttribute('role', 'option');
      tile.tabIndex = -1;
      const frame = document.createElement('div');
      frame.className = 'pdf-page-thumb';
      const label = document.createElement('span');
      label.className = 'pdf-page-number';
      label.textContent = String(page);
      tile.append(frame, label);
      tile.addEventListener('click', () => select(page, false));
      tile.addEventListener('dblclick', () => finish(page));
      tiles.push(tile);
      grid.appendChild(tile);
      observer.observe(tile);
    }

    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const place = document.createElement('button');
    place.type = 'button';
    place.className = 'primary';
    actions.append(cancel, place);

    let finished = false;
    function finish(page: number | null): void {
      if (finished) return;
      finished = true;
      observer.disconnect();
      overlay.remove();
      for (const url of blobUrls) URL.revokeObjectURL(url);
      if (returnFocus?.isConnected) returnFocus.focus();
      resolve(page);
    }
    cancel.addEventListener('click', () => finish(null));
    place.addEventListener('click', () => finish(selected));
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) finish(null);
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
        return;
      }
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        finish(event.target === cancel ? null : selected);
        return;
      }
      if (event.target === grid || tiles.includes(event.target as HTMLButtonElement)) {
        const columns = Math.max(1, Math.round(grid.clientWidth / (tiles[0]?.offsetWidth || 1)));
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns,
          Home: -Infinity, End: Infinity }[event.key];
        if (step !== undefined) {
          event.preventDefault();
          select(Number.isFinite(step) ? selected + step : step < 0 ? 1 : pdf.pageCount);
        }
      }
      // Nothing typed here may reach the editor's shortcuts behind the dialog.
      if (event.key !== 'Tab') event.stopPropagation();
    });

    dialog.append(title, description, grid, actions);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    select(options.initialPage ?? 1);
    grid.focus();
  });
}
