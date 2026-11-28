import { z } from 'zod';
import { citationTemplateError, DEFAULT_CITATION_TEMPLATE, renderCitationTemplate } from './citationTemplate.js';
import { slideLinkHref } from './slideLink.js';

export type BibliographyOrder = 'citation' | 'alphabetical';
export interface BibliographyAppearance {
  order: BibliographyOrder;
  template?: string;
}
export interface CitationSlideLocation {
  id?: string;
  number: number;
}

export const BIBLIOGRAPHY_FILE = 'references.bib';

const nonempty = z.string().trim().min(1);

const sourceSchema = z.object({
  id: z.union([nonempty, z.number().int()]).transform(String),
  title: nonempty,
  author: z.array(z.object({
    family: nonempty.optional(),
    given: nonempty.optional(),
    literal: nonempty.optional(),
  }).refine((name) => name.family || name.given || name.literal, 'Expected an author name')).optional(),
  issued: z.object({ 'date-parts': z.array(z.array(z.union([
    z.number().int(), nonempty.regex(/^-?\d+$/),
  ]))).optional() }).optional(),
  URL: nonempty.refine((value) => {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, 'Expected an HTTP or HTTPS URL').optional(),
  DOI: nonempty.regex(/^10\.\d{4,}(?:\.\d+)*\/[^\s]+$/i, 'Expected a bare DOI such as 10.1000/182').optional(),
  publisher: z.string().optional(),
  'container-title': z.string().optional(),
  volume: z.union([z.number(), z.string()]).optional(),
  page: z.union([z.number(), z.string()]).optional(),
});

export const citationStyle = z.enum(['author-year', 'title', 'footnote', 'custom']);
export type CitationStyle = z.infer<typeof citationStyle>;
type CitationSource = z.infer<typeof sourceSchema>;
export type CitationLibrary = ReturnType<typeof readCitationLibrary>;

export interface CitationAppearance {
  style: CitationStyle;
  template?: string;
  superscript?: boolean;
  link?: boolean;
}

export interface CitationReference extends CitationAppearance {
  key: string;
  locator: string;
  number?: number;
}

export function readCitationLibrary(raw: unknown): Map<string, CitationSource> {
  const items = z.array(sourceSchema).parse(raw);
  const library = new Map<string, CitationSource>();
  for (const item of items) {
    if (library.has(item.id)) throw new Error(`Duplicate citation key: ${item.id}`);
    library.set(item.id, item);
  }
  return library;
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  return value.replace(/[&<>"]/g, (char) => entities[char]!);
}

function shortAuthor(source: CitationSource): string {
  const names = source.author?.map(({ family, given, literal }) => literal ?? family ?? given!) ?? [];
  return names.length > 2 ? `${names[0]} et al.` : names.join(' & ');
}

function authorYear(source: CitationSource): string {
  const author = shortAuthor(source);
  const year = source.issued?.['date-parts']?.[0]?.[0];
  return author ? `${author}, ${year ?? 'n.d.'}` : source.title;
}

function fullAuthors(source: CitationSource): string {
  return source.author?.map(({ family, given, literal }) =>
    literal ?? [given, family].filter(Boolean).join(' ')).join(', ') ?? '';
}

function templateValues(source: CitationSource, key: string, number: string, locator: string) {
  return {
    author: shortAuthor(source), authors: fullAuthors(source), title: source.title,
    year: String(source.issued?.['date-parts']?.[0]?.[0] ?? ''),
    locator, number, key, venue: source['container-title'] ?? '',
    publisher: source.publisher ?? '', volume: String(source.volume ?? ''), pages: String(source.page ?? ''),
    doi: source.DOI ?? '',
  };
}

function sourceUrl(source: CitationSource): string | null {
  return source.URL ?? (source.DOI
    ? `https://doi.org/${source.DOI.split('/').map(encodeURIComponent).join('/')}`
    : null);
}

function linkedSource(source: CitationSource, label: string): string {
  const url = sourceUrl(source);
  return url ? `<a href="${escapeHtml(url)}">${label}</a>` : label;
}

export function formatCitation(
  source: CitationSource,
  reference: CitationReference,
  grouped = false,
): { text: string; html: string } {
  const detail = reference.locator.trim();
  const suffix = detail ? `, ${detail}` : '';
  const number = String(reference.number ?? reference.key);
  let template: string | null = null;
  let text: string;
  if (reference.style === 'custom') {
    template = reference.template && !citationTemplateError(reference.template)
      ? reference.template : DEFAULT_CITATION_TEMPLATE;
    text = renderCitationTemplate(template, templateValues(source, reference.key, number, detail)) || source.title;
  } else if (reference.style === 'footnote') {
    text = grouped ? number + suffix : `[${number}${suffix}]`;
  } else {
    const label = reference.style === 'author-year' ? authorYear(source) : source.title;
    text = grouped ? label + suffix : `(${label}${suffix})`;
  }
  const body = template && reference.link === false ? escapeHtml(text) : linkedSource(source, escapeHtml(text));
  // Keep the reference with the rendered citation as ordinary rich text.
  const html = `<span data-citation-key="${escapeHtml(reference.key)}" data-citation-style="${reference.style}"`
    + ` data-citation-locator="${escapeHtml(detail)}"`
    + (template ? ` data-citation-template="${escapeHtml(template)}"`
      + (reference.superscript ? ' data-citation-superscript="true"' : '')
      + (reference.link === false ? ' data-citation-link="false"' : '') : '')
    + `>${body}</span>`;
  return { text, html };
}

export function formatCitationGroup(library: CitationLibrary, references: readonly CitationReference[]): {
  text: string; html: string;
} | null {
  const style = references[0]?.style;
  if (!style) return null;
  const grouped = references.length > 1;
  const items = references.map((reference) => {
    const source = library.get(reference.key);
    return source ? formatCitation(source, reference, grouped) : null;
  });
  if (items.some((item) => item === null)) return null;
  const valid = items.filter((item) => item !== null);
  if (!grouped) return valid[0] ?? null;

  const open = style === 'footnote' ? '[' : style === 'custom' ? '' : '(';
  const close = style === 'footnote' ? ']' : style === 'custom' ? '' : ')';
  const separator = style === 'footnote' && !references.some(({ locator }) => locator.trim()) ? ', ' : '; ';
  return {
    text: open + valid.map((item) => item.text).join(separator) + close,
    html: `<span data-citation-group="${style}">${open}${valid.map((item) => item.html).join(separator)}${close}</span>`,
  };
}

export function formatBibliographyEntry(
  source: CitationSource, number: number, slides?: readonly CitationSlideLocation[], template?: string,
): string {
  const authors = fullAuthors(source);
  const year = source.issued?.['date-parts']?.[0]?.[0];
  const publication = [
    source['container-title'] ?? source.publisher, source.volume, source.page, year,
  ].filter((value) => value !== undefined && value !== '').join(', ');
  const standard = `[${number}] `
    + (authors ? `${escapeHtml(authors)}. ` : '')
    + linkedSource(source, `<em>${escapeHtml(source.title)}</em>`)
    + (publication ? `. ${escapeHtml(publication)}.` : '');
  const custom = template && !citationTemplateError(template)
    ? renderCitationTemplate(template, templateValues(source, source.id, String(number), '')) : '';
  const locations = slides?.map(({ id, number: position }) => id
    ? `<a href="${escapeHtml(slideLinkHref(id))}" aria-label="Slide ${position}">${position}</a>` : String(position));
  const suffix = locations?.length ? ` · ${locations.length === 1 ? 'Slide' : 'Slides'} ${locations.join(', ')}` : '';
  return `<p data-bibliography-key="${escapeHtml(source.id)}">`
    + (custom ? linkedSource(source, escapeHtml(custom)) : standard) + suffix + '</p>';
}

/** Marks are emitted in HTML with quoted attributes and may have been through a DOM serializer. */
export function citationKeys(html: string): string[] {
  const entities: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'" };
  return [...html.matchAll(/<span\b[^>]*\sdata-citation-key\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
    .map((match) => (match[1] ?? match[2] ?? '').replace(/&(amp|quot|lt|gt|apos);/g, (_, name: string) => entities[name]!));
}

type CitationDeck = {
  slides: readonly { id?: string; elements: readonly { type: string; html?: string; citationCaption?: string }[] }[];
};

function keysOnSlide(slide: CitationDeck['slides'][number]): Set<string> {
  const keys = new Set<string>();
  for (const element of slide.elements) {
    if (element.type === 'text' && element.html?.includes('data-citation-key')) {
      for (const key of citationKeys(element.html)) if (key) keys.add(key);
    }
    if (element.citationCaption) for (const key of citationKeys(element.citationCaption)) if (key) keys.add(key);
  }
  return keys;
}

export function deckCitationKeys(deck: CitationDeck): string[] {
  const keys = new Set<string>();
  for (const slide of deck.slides) for (const key of keysOnSlide(slide)) keys.add(key);
  return [...keys];
}

export function citationSlideLocations(deck: CitationDeck): Map<string, CitationSlideLocation[]> {
  const locations = new Map<string, CitationSlideLocation[]>();
  deck.slides.forEach((slide, index) => {
    for (const key of keysOnSlide(slide)) {
      const position = { id: slide.id, number: index + 1 };
      const slides = locations.get(key);
      if (slides) slides.push(position);
      else locations.set(key, [position]);
    }
  });
  return locations;
}

export function bibliographyEntries(
  keys: readonly string[], library: CitationLibrary,
  locations?: ReadonlyMap<string, readonly CitationSlideLocation[]>,
  appearance?: BibliographyAppearance,
): string[] {
  const entries = keys.map((key, index) => {
    const source = library.get(key);
    if (!source) throw new Error(`Missing source: ${key}`);
    return { source, number: index + 1 };
  });
  if (appearance?.order === 'alphabetical') {
    const sortName = (source: CitationSource) => source.author?.[0]?.family || shortAuthor(source) || source.title;
    entries.sort((a, b) => sortName(a.source).localeCompare(sortName(b.source), 'en', { sensitivity: 'base' })
      || a.source.title.localeCompare(b.source.title, 'en', { sensitivity: 'base' }) || a.number - b.number);
  }
  return entries.map(({ source, number }) =>
    formatBibliographyEntry(source, number, locations?.get(source.id), appearance?.template));
}
