import { expect, it } from 'vitest';
import { bibliographyImport, editBibEntry, parseCitationLibrary, readBibEntries } from '../src/shared/citationLibrary.js';

it('edits and deletes individual BibTeX sources while preserving unrelated records and macros', async () => {
  const untouched = '@article{unrelated, title = {A {nested, brace}}, year = 2025}';
  const initial = `% Shared sources\n@string{venue = "Proceedings"}\n${untouched}\n`
    + '@article(selected, title = "A paper", journal = venue, year = {2024}, doi = {10.1000/182})\n';
  const previous = (await readBibEntries(initial)).find((entry) => entry.label === 'selected')!;
  const next = editBibEntry(initial, previous, {
    ...previous, properties: { title: 'Edited paper', journal: 'Proceedings', year: '2024', note: 'Draft' },
  });
  expect(next).toContain(untouched);
  expect(next).toContain('@string{venue = "Proceedings"}');
  expect(next).toContain('journal = venue');
  expect(next).not.toContain('doi');
  const updated = (await readBibEntries(next)).find((entry) => entry.label === 'selected')!;
  expect(updated.properties.note).toBe('Draft');
  expect((await parseCitationLibrary(next, 'references.bib')).get('selected')?.title).toBe('Edited paper');
  const deleted = editBibEntry(next, updated, null);
  expect([...(await parseCitationLibrary(deleted, 'references.bib')).keys()]).toEqual(['unrelated']);
});

it('imports CSL JSON using its existing citation keys', async () => {
  const bib = await bibliographyImport('[{"id":"stable-key","type":"book","title":"A book"}]', 'library.json');
  expect([...(await parseCitationLibrary(bib, 'references.bib')).keys()]).toEqual(['stable-key']);
});

it('keeps incomplete BibTeX entries and normalizes only usable source links', async () => {
  const text = '@misc{draft, doi={pending}, url={https://example.org/draft}}\n'
    + '@misc{paper, title={Paper}, doi={https://doi.org/10.1000/ABC}, url={www.example.org}}';
  const library = await parseCitationLibrary(text, 'references.bib');
  expect(library.get('draft')).toMatchObject({ title: 'draft', DOI: undefined, URL: 'https://example.org/draft' });
  expect(library.get('paper')).toMatchObject({ DOI: '10.1000/abc', URL: 'https://www.example.org' });
  expect((await readBibEntries(text))[0].properties.doi).toBe('pending');
});
