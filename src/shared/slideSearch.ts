import type { Deck, Slide } from './deck.js';

/**
 * Find text in a deck: what the search dialog (Search… in the DeckWerk menu)
 * lists. Matching ignores case and accents ("resume" finds "Résumé") and
 * looks at everything a person would call the slide's words: text boxes and
 * tables, code blocks, HTML objects, and the speaker notes.
 */

export type SearchSource = 'slide' | 'notes';

export interface SearchSnippet {
  before: string;
  match: string;
  after: string;
}

export interface SlideSearchResult {
  slideIndex: number;
  /** How many times the query occurs on the slide and in its notes. */
  count: number;
  /** The first occurrence, with a little context on each side. */
  snippet: SearchSnippet;
  /** Where that first occurrence is. */
  source: SearchSource;
}

const CONTEXT = 40;

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
};

/** The words of a piece of markup, with block boundaries kept as spaces. */
export function searchableText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|td|th|tr|h[1-6]|blockquote|pre)\s*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** The slide's own words, object by object in reading order. */
function slideTexts(slide: Slide): string[] {
  const texts: string[] = [];
  const ordered = [...slide.elements].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const element of ordered) {
    if (element.type === 'text' || element.type === 'html') texts.push(searchableText(element.html));
    else if (element.type === 'code') texts.push(element.code.replace(/\s+/g, ' ').trim());
  }
  return texts.filter(Boolean);
}

function notesText(notes: string): string {
  return /<\/?[a-z][^>]*>/i.test(notes) ? searchableText(notes) : notes.replace(/\s+/g, ' ').trim();
}

/**
 * One character folded for matching: lower case, accents dropped. One in,
 * one out, so an index into the folded text is an index into the original.
 */
function foldChar(char: string): string {
  const folded = char.normalize('NFD').charAt(0).toLowerCase();
  return folded.length === 1 ? folded : char;
}

function fold(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += foldChar(text[i]);
  return out;
}

function snippetAt(text: string, at: number, length: number): SearchSnippet {
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(text.length, at + length + CONTEXT);
  return {
    before: (start > 0 ? '…' : '') + text.slice(start, at),
    match: text.slice(at, at + length),
    after: text.slice(at + length, end) + (end < text.length ? '…' : ''),
  };
}

function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    found.push(at);
  }
  return found;
}

/** Every slide the query occurs on, in deck order; nothing for a blank query. */
export function searchDeck(deck: Deck, query: string): SlideSearchResult[] {
  const needle = fold(query.replace(/\s+/g, ' ').trim());
  if (!needle) return [];
  const results: SlideSearchResult[] = [];
  deck.slides.forEach((slide, slideIndex) => {
    let count = 0;
    let first: { snippet: SearchSnippet; source: SearchSource } | null = null;
    const sources: Array<[SearchSource, string]> = [
      ...slideTexts(slide).map((text) => ['slide', text] as [SearchSource, string]),
      ['notes', notesText(slide.notes)],
    ];
    for (const [source, text] of sources) {
      const hits = occurrences(fold(text), needle);
      if (hits.length === 0) continue;
      count += hits.length;
      first ??= { snippet: snippetAt(text, hits[0], needle.length), source };
    }
    if (first) results.push({ slideIndex, count, ...first });
  });
  return results;
}
