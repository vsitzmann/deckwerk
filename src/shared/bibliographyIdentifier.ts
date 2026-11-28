export interface BibliographyIdentifier {
  kind: 'doi' | 'arxiv';
  value: string;
}

export const BIBLIOGRAPHY_IDENTIFIER_HINT = 'Enter a DOI (10.…/…) or an arXiv ID (e.g. 2303.08774).';

export function sourceIdentifier(input: string): BibliographyIdentifier | null {
  let value = input.trim();
  if (value.length > 1024) return null;
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (/^(?:dx\.)?doi\.org$/i.test(url.hostname)) value = decodeURIComponent(url.pathname.slice(1));
      else if (/^(?:www\.)?arxiv\.org$/i.test(url.hostname) && /^\/(?:abs|pdf)\//.test(url.pathname)) {
        value = decodeURIComponent(url.pathname.replace(/^\/(?:abs|pdf)\//, '').replace(/\.pdf$/, ''));
      }
    } catch {
      return null;
    }
  }
  value = value.replace(/^(doi|arxiv):\s*/i, '');
  if (/^10\.\d{4,}(?:\.\d+)*\/[^\s\p{Cc}]+$/iu.test(value)) return { kind: 'doi', value: value.toLowerCase() };
  if (/^(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7})(?:v[1-9]\d*)?$/i.test(value)) {
    return { kind: 'arxiv', value: value.toLowerCase() };
  }
  return null;
}
