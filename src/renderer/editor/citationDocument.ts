import { SlideSchema, type Deck, type TextEl } from '@shared/deck.js';
import { makeId } from '@shared/geometry.js';
import { applyDeckThemeToNewSlide } from '@shared/themes.js';
import {
  bibliographyEntries, citationSlideLocations, citationStyle, deckCitationKeys, formatCitationGroup,
  type BibliographyAppearance, type CitationAppearance, type CitationLibrary, type CitationReference,
} from '@shared/citations.js';

const MARK = 'span[data-citation-key]';
const GROUP = 'span[data-citation-group]';
const GENERATED_TITLE = '<span data-bibliography-heading>References</span>';
const GENERATED_BODY = ' data-bibliography-list';
const SHOW_SLIDE_NUMBERS = ' data-bibliography-slide-numbers="true"';
const PAGE_SIZE = 6;

export function citationIn(html: string): {
  references: CitationReference[];
  replace: (markup: string) => string;
} | null {
  if (!html.includes('data-citation-key')) return null;
  const template = document.createElement('template');
  template.innerHTML = html;
  const matches = citationRoots(template.content);
  const mark = matches.length === 1 ? matches[0] : null;
  if (!mark) return null;
  const references = referencesOf(mark);
  if (!references.length) return null;
  return {
    references,
    replace: (markup) => {
      const replacement = document.createElement('template');
      replacement.innerHTML = markup;
      mark.replaceWith(replacement.content);
      return template.innerHTML;
    },
  };
}

function citationRoots(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(`${GROUP}, ${MARK}`)]
    .filter((mark) => !mark.parentElement?.closest(GROUP));
}

function referencesOf(mark: HTMLElement): CitationReference[] {
  const items = mark.matches(GROUP) ? [...mark.querySelectorAll<HTMLElement>(MARK)] : [mark];
  return items.map(referenceOf).filter((reference) => reference !== null);
}

function referenceOf(mark: HTMLElement): CitationReference | null {
  const key = mark.dataset.citationKey;
  const style = citationStyle.safeParse(mark.dataset.citationStyle);
  return key ? {
    key, style: style.success ? style.data : 'author-year', locator: mark.dataset.citationLocator ?? '',
    template: mark.dataset.citationTemplate,
    superscript: mark.dataset.citationSuperscript === 'true',
    link: mark.dataset.citationLink !== 'false',
  } : null;
}

export function existingCustomStyle(deck: Deck): CitationAppearance | undefined {
  const template = document.createElement('template');
  for (const slide of [...deck.slides].reverse()) {
    for (const element of [...slide.elements].reverse()) {
      if (element.type !== 'text' || !element.html.includes('data-citation-template')) continue;
      template.innerHTML = element.html;
      const mark = template.content.querySelector<HTMLElement>('[data-citation-template]');
      const reference = mark ? referenceOf(mark) : null;
      if (reference?.style === 'custom') return reference;
    }
  }
  return undefined;
}

function citationRefresher(deck: Deck, library: CitationLibrary, appearance?: CitationAppearance) {
  const keys = deckCitationKeys(deck);
  const numbers = new Map(keys.map((key, index) => [key, index + 1]));
  const template = document.createElement('template');
  const replacement = document.createElement('template');
  const refresh = (html: string): string => {
    if (!html.includes('data-citation-key')) return html;
    template.innerHTML = html;
    let changed = false;
    const links = (node: Element) => [...node.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href')).join('\n');
    for (const mark of citationRoots(template.content)) {
      const references = referencesOf(mark).map((reference) => ({
        ...reference, ...appearance, number: numbers.get(reference.key),
      }));
      const citation = formatCitationGroup(library, references);
      if (!citation) continue;
      replacement.innerHTML = citation.html;
      const fresh = replacement.content.firstElementChild;
      if (!fresh) continue;
      if (mark.matches(GROUP)) {
        if (mark.outerHTML === fresh.outerHTML) continue;
        mark.replaceWith(fresh);
        changed = true;
        continue;
      }
      if (mark.textContent !== fresh.textContent || links(mark) !== links(fresh)) {
        mark.replaceChildren(...fresh.childNodes);
        changed = true;
      }
      if (appearance) {
        for (const attr of ['data-citation-style', 'data-citation-template', 'data-citation-superscript', 'data-citation-link']) {
          const value = fresh.getAttribute(attr);
          if (mark.getAttribute(attr) === value) continue;
          if (value === null) mark.removeAttribute(attr);
          else mark.setAttribute(attr, value);
          changed = true;
        }
      }
    }
    return changed ? template.innerHTML : html;
  };
  return { keys, refresh };
}

/** Regenerate the snapshots used by the player, collaboration and web exports. */
export function refreshCitations(deck: Deck, library: CitationLibrary, appearance?: CitationAppearance): string[] {
  const { keys, refresh } = citationRefresher(deck, library, appearance);
  for (const slide of deck.slides) {
    for (const element of slide.elements) {
      if (element.type === 'text') element.html = refresh(element.html);
      if (element.citationCaption) element.citationCaption = refresh(element.citationCaption);
    }
  }
  return keys.filter((key) => !library.has(key));
}

export function citationsAreStale(deck: Deck, library: CitationLibrary): boolean {
  const { refresh } = citationRefresher(deck, library);
  return deck.slides.some((slide) => slide.elements.some((element) =>
    (element.type === 'text' && refresh(element.html) !== element.html)
    || (!!element.citationCaption && refresh(element.citationCaption) !== element.citationCaption)));
}

export function bibliographyExists(deck: Deck): boolean {
  return deck.slides.some((slide) => slide.elements.some(isBibliographyHeading));
}

export function bibliographyShowsSlideNumbers(deck: Deck): boolean {
  return deck.slides.some((slide) => slide.elements.some((element) =>
    isBibliographyList(element) && element.html.includes(SHOW_SLIDE_NUMBERS)));
}

export function bibliographyAppearance(deck: Deck): BibliographyAppearance {
  const template = document.createElement('template');
  for (const slide of deck.slides) {
    for (const element of slide.elements) {
      if (element.type !== 'text' || !element.html.includes(GENERATED_BODY)) continue;
      template.innerHTML = element.html;
      const list = template.content.querySelector<HTMLElement>('[data-bibliography-list]');
      if (!list) continue;
      let format: string | undefined;
      try {
        if (list.dataset.bibliographyTemplate) format = decodeURIComponent(list.dataset.bibliographyTemplate);
      } catch { /* Legacy or edited HTML can fall back to the default. */ }
      return { order: list.dataset.bibliographyOrder === 'alphabetical' ? 'alphabetical' : 'citation', template: format };
    }
  }
  return { order: 'citation' };
}

export function bibliographyIsStale(deck: Deck, library: CitationLibrary): boolean {
  if (!bibliographyExists(deck)) return false;
  const keys = deckCitationKeys(deck);
  if (keys.some((key) => !library.has(key))) return false;
  const template = document.createElement('template');
  const rowsIn = (html: string): string[] => {
    template.innerHTML = html;
    return [...template.content.querySelectorAll('p[data-bibliography-key]')].map((row) => JSON.stringify([
      row.getAttribute('data-bibliography-key'),
      row.textContent?.replace(/\s+/g, ' ').trim(),
      [...row.querySelectorAll('a')].map((link) => link.getAttribute('href')),
    ]));
  };
  const actual = deck.slides.flatMap((slide) => slide.elements.flatMap((element) =>
    element.type === 'text' && element.html.includes(GENERATED_BODY) ? rowsIn(element.html) : []));
  const locations = bibliographyShowsSlideNumbers(deck) ? citationSlideLocations(deck) : undefined;
  const expected = bibliographyEntries(keys, library, locations, bibliographyAppearance(deck)).flatMap(rowsIn);
  return actual.length !== expected.length || actual.some((row, index) => row !== expected[index]);
}

type DeckElement = Deck['slides'][number]['elements'][number];

function hasBibliographyMarker(element: DeckElement, marker: string): element is TextEl {
  if (element.type !== 'text' || !element.html.includes(marker)) return false;
  const template = document.createElement('template');
  template.innerHTML = element.html;
  return template.content.querySelector(`[${marker}]`) !== null;
}

function isBibliographyHeading(element: DeckElement): element is TextEl {
  return hasBibliographyMarker(element, 'data-bibliography-heading');
}

function isBibliographyList(element: DeckElement): element is TextEl {
  return hasBibliographyMarker(element, 'data-bibliography-list');
}

/** Update generated lists and leave any independently authored objects in place. */
export function updateBibliography(
  deck: Deck, library: CitationLibrary, showSlideNumbers = bibliographyShowsSlideNumbers(deck),
  appearance = bibliographyAppearance(deck),
): number {
  const keys = deckCitationKeys(deck);
  const count = Math.ceil(keys.length / PAGE_SIZE);
  const previous = deck.slides.filter((slide) => slide.elements.some(isBibliographyHeading));
  const obsolete = new Set(previous.slice(count).filter((slide) =>
    slide.elements.every((element) => isBibliographyList(element) || isBibliographyHeading(element))
    && !slide.timeline.length && !slide.notes && !slide.comments?.length));
  // Removing a reference slide can shift later slides, even though the cited
  // content itself stays in place.
  const keptSlides = obsolete.size ? deck.slides.filter((slide) => !obsolete.has(slide)) : deck.slides;
  const locations = showSlideNumbers ? citationSlideLocations({ slides: keptSlides }) : undefined;
  const entries = bibliographyEntries(keys, library, locations, appearance);
  if (obsolete.size) deck.slides = keptSlides;
  const listAttributes = GENERATED_BODY + (showSlideNumbers ? SHOW_SLIDE_NUMBERS : '')
    + (appearance.order === 'alphabetical' ? ' data-bibliography-order="alphabetical"' : '')
    + (appearance.template ? ` data-bibliography-template="${encodeURIComponent(appearance.template)}"` : '');
  const { w, h } = deck.canvas;
  let first = -1;

  for (let page = 0; page < Math.max(count, previous.length); page++) {
    const existing = previous[page];
    if (page >= count) {
      if (existing && !obsolete.has(existing)) {
        const list = existing.elements.find(isBibliographyList);
        if (list) list.html = `<div${listAttributes}></div>`;
      }
      continue;
    }
    const slide = existing ?? SlideSchema.parse({ id: makeId('slide'), name: 'References', elements: [] });
    const heading = slide.elements.find(isBibliographyHeading);
    const body = slide.elements.find(isBibliographyList);
    const text = (role: string, y: number, height: number, z: number, html: string): TextEl => ({
      type: 'text', id: makeId('text'), x: Math.round(w * .07), y: Math.round(h * y),
      w: Math.round(w * .86), h: Math.round(h * height), rot: 0, z, opacity: 1,
      class: [role], style: {}, html, align: 'left', valign: 'top', autoFit: true,
    });
    const html = `<div${listAttributes}>${entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).join('')}</div>`;
    if (!heading) slide.elements.push(text('role-heading', .09, .11, 0, GENERATED_TITLE));
    if (body) body.html = html;
    else slide.elements.push(text('role-caption', .23, .68, 1, html));
    if (!existing) {
      deck.slides.push(slide);
      applyDeckThemeToNewSlide(deck, deck.slides.length - 1);
    }
    if (first < 0) first = deck.slides.indexOf(slide);
  }
  return first;
}
