import type { Slide } from '@shared/deck.js';
import type { PdfImagesRequest, PdfImagesResult } from '@shared/ipc.js';
import { paintedLongEdge, type PdfImageQuality } from '@shared/pdfImageQuality.js';

/**
 * Swap the pictures on built print pages for copies sized to the page
 * (shared/pdfImageQuality.ts says why). Runs after the pages are laid out and
 * before readiness: it measures every picture where it actually sits -- its
 * box, its `object-fit`, a crop window -- asks the main process for one copy
 * per file at the largest size any page shows it, and points the page at the
 * copies. Where no copy comes back, the original stays.
 */

interface Use {
  paintedEdge: number;
  naturalEdge: number;
  images: HTMLImageElement[];
  backgrounds: HTMLElement[];
}

export interface ShrinkPrintImagesOptions {
  quality: PdfImageQuality;
  jobId: string;
  resolveSrc: (src: string) => string;
  request: (request: PdfImagesRequest) => Promise<PdfImagesResult>;
}

/** A picture's natural size, once it has decoded; zero when it cannot. */
async function naturalSize(image: HTMLImageElement): Promise<{ w: number; h: number }> {
  if (!image.complete) {
    await new Promise<void>((resolve) => {
      image.addEventListener('load', () => resolve(), { once: true });
      image.addEventListener('error', () => resolve(), { once: true });
    });
  }
  await image.decode().catch(() => {});
  return { w: image.naturalWidth, h: image.naturalHeight };
}

export async function shrinkPrintImages(
  pages: Array<{ page: HTMLElement; slide: Slide }>,
  options: ShrinkPrintImagesOptions,
): Promise<void> {
  const { quality } = options;
  if (quality === 'original') return;
  const uses = new Map<string, Use>();
  const note = (src: string, painted: number, natural: { w: number; h: number }): Use | null => {
    if (!(painted > 0) || !(natural.w > 0 && natural.h > 0)) return null;
    const use = uses.get(src) ?? { paintedEdge: 0, naturalEdge: 0, images: [], backgrounds: [] };
    use.paintedEdge = Math.max(use.paintedEdge, painted);
    use.naturalEdge = Math.max(use.naturalEdge, natural.w, natural.h);
    uses.set(src, use);
    return use;
  };

  const measured: Array<Promise<void>> = [];
  for (const { page, slide } of pages) {
    const bySrc = new Map(slide.elements.map((el) => [el.id, el]));
    for (const node of page.querySelectorAll<HTMLElement>('[data-element-type="image"]')) {
      const el = bySrc.get(node.dataset.elementId ?? '');
      if (!el || el.type !== 'image' || /\.pdf(?:$|[?#])/i.test(el.src) || el.src.startsWith('pending:')) continue;
      // A PDF's page is drawn by pdf.js into a blob: picture; leave those be.
      const image = node.querySelector<HTMLImageElement>('img:not([data-pdf-src])');
      if (!image) continue;
      measured.push((async () => {
        const natural = await naturalSize(image);
        const box = { w: image.offsetWidth, h: image.offsetHeight };
        const fit = getComputedStyle(image).objectFit || 'fill';
        note(el.src, paintedLongEdge(box, natural, fit), natural)?.images.push(image);
      })());
    }
    const background = slide.background.image;
    const root = page.querySelector<HTMLElement>('.slide');
    if (background && root) {
      measured.push((async () => {
        const probe = new Image();
        probe.src = options.resolveSrc(background);
        const natural = await naturalSize(probe);
        // `background-size: cover` over the whole stage.
        const box = { w: root.offsetWidth, h: root.offsetHeight };
        note(background, paintedLongEdge(box, natural, 'cover'), natural)?.backgrounds.push(root);
      })());
    }
  }
  await Promise.all(measured);
  if (uses.size === 0) return;

  const { urls } = await options.request({
    jobId: options.jobId,
    quality,
    images: [...uses].map(([src, use]) => ({ src, paintedEdge: use.paintedEdge, naturalEdge: use.naturalEdge })),
  });

  const swapped: Array<Promise<void>> = [];
  for (const [src, use] of uses) {
    const url = urls[src];
    if (!url) continue;
    for (const image of use.images) {
      image.removeAttribute('srcset');
      image.src = url;
    }
    if (use.backgrounds.length > 0) {
      swapped.push((async () => {
        // Load the copy before the stage points at it, so readiness never
        // has to wait on a CSS background it cannot see.
        const probe = new Image();
        probe.src = url;
        await probe.decode().catch(() => {});
        for (const root of use.backgrounds) root.style.backgroundImage = `url("${url}")`;
      })());
    }
  }
  await Promise.all(swapped);
}
