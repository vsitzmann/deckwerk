import type { CSL } from '@citation-js/core';
import { sourceIdentifier } from './bibliographyIdentifier.js';
import { readCitationLibrary, type CitationLibrary } from './citations.js';

export interface BibEntry {
  type: string;
  label: string;
  properties: Record<string, string>;
}

const BIB_KEY = /^[^\s,{}()@%]+$/;

async function bibPlugins() {
  const { plugins } = await import('@citation-js/core');
  await import('@citation-js/plugin-bibtex');
  return plugins;
}

function bibliographicSource(entry: CSL): CSL {
  const doi = entry.DOI ? sourceIdentifier(entry.DOI) : null;
  const rawUrl = entry.URL?.trim() ?? '';
  const url = /^www\./i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
  // Incomplete records can stay in the library for later editing. Keep the
  // original BibTeX fields on disk and use only valid links in citations.
  return {
    ...entry,
    title: entry.title?.trim() || String(entry.id),
    DOI: doi?.kind === 'doi' ? doi.value : undefined,
    URL: /^https?:\/\//i.test(url) && URL.canParse(url) ? url : undefined,
  };
}

export async function parseCitationLibrary(contents: string, filename: string): Promise<CitationLibrary> {
  const text = contents.replace(/^\uFEFF/, '');
  if (/\.bib$/i.test(filename)) {
    if (!text.trim()) return new Map();
    const plugins = await bibPlugins();
    // Force a local bibliography parser. Type detection also understands URLs.
    const entries: CSL[] = plugins.input.chain(text, {
      forceType: '@biblatex/text',
      strict: true,
      generateGraph: false,
      maxChainLength: 10,
      target: '@csl/list+object',
    });
    return readCitationLibrary(entries.map(bibliographicSource));
  }
  return readCitationLibrary(JSON.parse(text));
}

export async function readBibEntries(text: string): Promise<BibEntry[]> {
  const plugins = await bibPlugins();
  return plugins.input.chain(text.replace(/^\uFEFF/, ''), {
    forceType: '@bibtex/text',
    strict: true,
    generateGraph: false,
    maxChainLength: 2,
    target: '@bibtex/entries+list',
  }) as unknown as BibEntry[];
}

export async function bibliographyImport(text: string, filename: string): Promise<string> {
  if (/\.bib$/i.test(filename)) return text.replace(/^\uFEFF/, '');
  const input = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!Array.isArray(input)) throw new Error('Expected a CSL JSON array.');
  const { Cite } = await import('@citation-js/core');
  const plugins = await bibPlugins();
  const sources = readCitationLibrary(input);
  for (const key of sources.keys()) {
    if (!BIB_KEY.test(key)) throw new Error(`Cannot use “${key}” as a BibTeX key.`);
  }
  const items = input.map((item) => ({ ...item, type: item.type ?? 'document', 'citation-key': String(item.id) }));
  // Citation.js normally replaces punctuation in labels, including hyphens.
  // The keys were checked above and are already used in authored citations.
  const { format } = plugins.config.get('@bibtex');
  const original = format.checkLabel;
  try {
    format.checkLabel = false;
    return new Cite(items).format('biblatex');
  } finally {
    format.checkLabel = original;
  }
}

/** Find a delimiter outside a braced or quoted BibTeX value. */
function delimiterAt(text: string, offset: number, delimiters: string): number {
  let braces = 0;
  let quoted = false;
  for (let at = offset; at < text.length; at++) {
    const char = text[at]!;
    if (char === '\\') {
      at++;
    } else if (char === '%' && braces === 0 && !quoted) {
      while (at + 1 < text.length && !/[\r\n]/.test(text[at + 1]!)) at++;
    } else if (char === '"' && braces === 0) {
      quoted = !quoted;
    } else if (braces === 0 && !quoted && delimiters.includes(char)) {
      return at;
    } else if (char === '{') {
      braces++;
    } else if (char === '}' && braces > 0) {
      braces--;
    }
  }
  return text.length;
}

/** Index complete entries so editing one source leaves surrounding BibTeX intact. */
function bibRanges(text: string): Map<string, [number, number]> {
  const ranges = new Map<string, [number, number]>();
  const header = /%[^\r\n]*|@([A-Za-z][\w:+-]*)\s*([({])/g;
  for (const match of text.matchAll(header)) {
    const start = match.index;
    if (start < header.lastIndex || !match[1]) continue;
    const offset = start + match[0].length;
    const at = delimiterAt(text, offset, match[2] === '{' ? '}' : ')');
    if (at >= text.length) break;
    header.lastIndex = at + 1;
    if (/^(string|comment|preamble)$/i.test(match[1])) continue;
    const key = /^\s*([^\s,{}()]+)\s*,/.exec(text.slice(offset, at))?.[1];
    if (key) ranges.set(key, [start, at + 1]);
  }
  return ranges;
}

function rawFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  let from = text.indexOf(',') + 1;
  while (from > 0 && from < text.length) {
    const end = delimiterAt(text, from, ',');
    const block = text.slice(from, end).trim();
    const key = /^(?:%[^\r\n]*\s*)*([A-Za-z_][\w:+-]*)\s*=/.exec(block)?.[1]?.toLowerCase();
    if (key) fields.set(key, block);
    from = end + 1;
  }
  return fields;
}

export function editBibEntry(text: string, old: BibEntry | null, entry: BibEntry | null): string {
  const ranges = bibRanges(text);
  const range = old ? ranges.get(old.label) : null;
  if (old && !range) throw new Error(`Could not find ${old.label} in BibTeX. Edit it in the BibTeX tab.`);
  if (entry && old?.label !== entry.label && ranges.has(entry.label)) {
    throw new Error(`Duplicate citation key: ${entry.label}`);
  }
  let replacement = '';
  if (entry) {
    if (!/^[A-Za-z][\w:+-]*$/.test(entry.type)) throw new Error('Enter a BibTeX entry type such as article.');
    if (!BIB_KEY.test(entry.label)) throw new Error('Enter a BibTeX key without spaces or delimiters.');
    const previousFields = range ? rawFields(text.slice(range[0], range[1] - 1)) : new Map<string, string>();
    const properties = Object.entries(entry.properties).map(([key, value]) => {
      if (!/^[A-Za-z_][\w:+-]*$/.test(key)) throw new Error(`Invalid BibTeX field: ${key}`);
      const original = previousFields.get(key);
      previousFields.delete(key);
      if (original && old?.properties[key]?.trim() === value) return `  ${original}`;
      return `  ${key} = {${value}}`;
    });
    // Preserve fields the parser handles separately, such as BibLaTeX annotations.
    for (const [key, field] of previousFields) {
      if (old && !Object.hasOwn(old.properties, key)) properties.push(`  ${field}`);
    }
    replacement = `@${entry.type}{${entry.label},\n${properties.join(',\n')}\n}`;
  }
  return range
    ? text.slice(0, range[0]) + replacement + text.slice(range[1])
    : [text.trimEnd(), replacement].filter(Boolean).join('\n\n') + '\n';
}
