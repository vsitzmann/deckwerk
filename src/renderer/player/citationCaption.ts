import { prepareSlideLinks } from './links.js';
import type { SlideElement } from '@shared/deck.js';

/** Captions can arrive as encoded HTML authoring attributes. Rebuild just
 * citation spans, text and HTTP(S) links from an inert template. */
export function syncCitationCaption(
  wrapper: HTMLElement,
  html: string | undefined,
  side?: SlideElement['citationCaptionSide'],
): void {
  wrapper.querySelector(':scope > .citation-caption')?.remove();
  if (!html) return;
  const template = document.createElement('template');
  template.innerHTML = html;
  const caption = document.createElement('div');
  caption.className = 'citation-caption role-caption';
  if (side) caption.dataset.side = side;

  function appendChildren(from: ParentNode, to: HTMLElement): void {
    for (const child of from.childNodes) {
      if (child instanceof Text) {
        to.append(child.data);
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      const isAnchor = child.tagName === 'A';
      if (!isAnchor && child.tagName !== 'SPAN') continue;
      const href = isAnchor ? child.getAttribute('href') ?? '' : '';
      const link = /^https?:\/\//i.test(href) && URL.canParse(href);
      const element = document.createElement(link ? 'a' : 'span');
      if (link) element.setAttribute('href', href);
      if (child.dataset.citationStyle === 'footnote') element.dataset.citationStyle = 'footnote';
      if (child.dataset.citationGroup === 'footnote') element.dataset.citationGroup = 'footnote';
      if (child.dataset.citationSuperscript === 'true') element.dataset.citationSuperscript = 'true';
      appendChildren(child, element);
      to.append(element);
    }
  }

  appendChildren(template.content, caption);
  prepareSlideLinks(caption);
  wrapper.append(caption);
}
