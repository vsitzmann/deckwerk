export const DEFAULT_CITATION_TEMPLATE = '{title}[[ · {author}]][[ ({year})]][[, {locator}]]';

export const CITATION_TEMPLATE_FIELDS = [
  'author', 'authors', 'title', 'year', 'locator', 'number', 'key', 'venue', 'publisher', 'volume', 'pages', 'doi',
] as const;
type TemplateField = typeof CITATION_TEMPLATE_FIELDS[number];
export type CitationTemplateValues = Record<TemplateField, string>;

const fieldPattern = /\{([a-z]+)\}/gi;
const optionalPattern = /\[\[([^\[\]]*)\]\]/g;

export function citationTemplateError(template: string): string | null {
  if (!template.trim()) return 'Enter a citation template.';
  if (!Array.from(template.matchAll(fieldPattern)).length) return 'Include at least one field, such as {title}.';
  for (const [, field] of template.matchAll(fieldPattern)) {
    if (!CITATION_TEMPLATE_FIELDS.some((known) => known === field)) return `Unknown citation field: {${field}}.`;
  }
  const unmatched = template.replace(optionalPattern, '$1').replace(fieldPattern, '');
  if (/[{}]|\[\[|\]\]/.test(unmatched)) return 'Check the braces and optional sections in the template.';
  return null;
}

export function renderCitationTemplate(template: string, values: CitationTemplateValues): string {
  const valueFor = (field: string): string => values[field as TemplateField] ?? '';
  const withOptional = template.replace(optionalPattern, (_, section: string) =>
    [...section.matchAll(fieldPattern)].every(([, field]) => valueFor(field ?? '')) ? section : '');
  return withOptional.replace(fieldPattern, (_, field: string) => valueFor(field)).trim();
}
