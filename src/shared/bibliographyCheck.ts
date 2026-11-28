import type { BibEntry } from './citationLibrary.js';
import { citationKeys } from './citations.js';

export function checkBibliographyFields(entries: BibEntry[]): string[] {
  const publicationFields: Record<string, string[]> = {
    article: ['journal', 'journaltitle'],
    book: ['publisher'],
    inbook: ['publisher', 'booktitle'],
    incollection: ['booktitle'],
    inproceedings: ['booktitle', 'eventtitle'],
    conference: ['booktitle', 'eventtitle'],
    phdthesis: ['school', 'institution'],
    mastersthesis: ['school', 'institution'],
    thesis: ['school', 'institution'],
    report: ['institution', 'publisher'],
    techreport: ['institution', 'publisher'],
    online: ['url', 'doi'],
    dataset: ['url', 'doi', 'publisher'],
  };
  return entries.flatMap(({ label, type, properties }) => {
    const expected = [
      ['title'], ['author', 'editor', 'organization'], ['year', 'date'],
    ];
    const venue = publicationFields[type.toLowerCase()];
    if (venue && !properties.crossref?.trim()) expected.push(venue);
    const missing = expected.filter((fields) => !fields.some((field) => properties[field]?.trim()));
    return missing.length ? [`${label} (@${type}) · Consider adding ${missing.map((fields) => fields.join(' or ')).join(', ')}.`] : [];
  });
}

export function missingCitationSources(deck: {
  slides: readonly { name?: string; elements: readonly { type: string; html?: string; citationCaption?: string }[] }[];
}, library: { has(key: string): boolean }): string[] {
  return deck.slides.flatMap((slide, index) => {
    const missing = new Set(slide.elements.flatMap((element) => [
      ...(element.type === 'text' && element.html ? citationKeys(element.html) : []),
      ...(element.citationCaption ? citationKeys(element.citationCaption) : []),
    ]).filter((key) => !library.has(key)));
    return missing.size ? [`Slide ${index + 1}${slide.name ? ` (${slide.name})` : ''} · Missing sources ${[...missing].join(', ')}`] : [];
  });
}
