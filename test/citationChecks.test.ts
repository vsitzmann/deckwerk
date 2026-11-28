// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { emptyDeck, parseDeck } from '../src/shared/deck.js';
import { checkBibliographyFields, missingCitationSources } from '../src/shared/bibliographyCheck.js';
import { citationTemplateError } from '../src/shared/citationTemplate.js';
import { formatCitation, formatCitationGroup, readCitationLibrary } from '../src/shared/citations.js';
import { syncCitationCaption } from '../src/renderer/player/citationCaption.js';
import {
  bibliographyIsStale, bibliographyShowsSlideNumbers, citationIn, citationsAreStale, refreshCitations, updateBibliography,
} from '../src/renderer/editor/citationDocument.js';

it('suggests minimum fields by type and identifies which slide cites a missing key', () => {
  expect(checkBibliographyFields([
    { label: 'good', type: 'online', properties: { title: 'Guide', organization: 'Archive', date: '2024', url: 'https://example.org' } },
    { label: 'paper', type: 'article', properties: { title: 'Paper', author: 'Meier', year: '2025' } },
  ])).toEqual(['paper (@article) · Consider adding journal or journaltitle.']);
  const deck = {
    slides: [{ name: 'Background', elements: [{ type: 'text', html:
      '<span data-citation-key="removed">[1]</span><span data-citation-key="removed">[1]</span>' }] }],
  };
  expect(missingCitationSources(deck, new Set())).toEqual(['Slide 1 (Background) · Missing sources removed']);
});

it('validates a reusable template, omits optional punctuation, and keeps citation text safe', () => {
  const library = readCitationLibrary([{ id: 'paper', title: 'A <paper>', URL: 'https://example.org/paper' }]);
  const source = library.get('paper')!;
  expect(citationTemplateError('{title}[[, {locator}]]')).toBeNull();
  expect(citationTemplateError('{title}[[, {page}]]')).toContain('{page}');
  expect(citationTemplateError('{title}[[, {locator}')).toContain('braces');
  const result = formatCitation(source, {
    key: 'paper', style: 'custom', template: '{title}[[, {locator}]]', locator: '', superscript: true, link: false,
  });
  expect(result.text).toBe('A <paper>');
  expect(result.html).toContain('data-citation-superscript="true"');
  expect(result.html).toContain('A &lt;paper&gt;');
  expect(result.html).not.toContain('<a ');
  expect(citationIn(result.html)?.references[0]).toMatchObject({ template: '{title}[[, {locator}]]', link: false, superscript: true });
});

it('compares generated references with the library and preserves locators when applying a style', () => {
  const library = readCitationLibrary([{ id: 'paper', title: 'Paper' }]);
  const deck = parseDeck({ ...emptyDeck(), slides: [{ id: 's1', elements: [{
    id: 'text', type: 'text', x: 0, y: 0, w: 400, h: 100,
    html: formatCitation(library.get('paper')!, { key: 'paper', style: 'title', locator: 'p. 3' }).html,
  }] }] });
  updateBibliography(deck, library);
  expect(bibliographyIsStale(deck, library)).toBe(false);
  const updated = readCitationLibrary([{ id: 'paper', title: 'Updated paper' }]);
  expect(bibliographyIsStale(deck, updated)).toBe(true);
  refreshCitations(deck, updated, { style: 'custom', template: '[{number}][[ · {locator}]]' });
  const citation = deck.slides[0].elements[0];
  expect(citation.type === 'text' && citation.html).toContain('[1] · p. 3');
  updateBibliography(deck, updated);
  expect(bibliographyIsStale(deck, updated)).toBe(false);
  deck.slides[0].elements = [];
  expect(bibliographyIsStale(deck, updated)).toBe(true);
});

it('lists citing slides once each and retains the option when rebuilding references', () => {
  const library = readCitationLibrary([{ id: 'paper', title: 'Paper' }]);
  const mark = '<span data-citation-key="paper">[1]</span>';
  const citation = (id: string, html: string) => ({
    id, type: 'text', x: 0, y: 0, w: 400, h: 100, html,
  });
  const deck = parseDeck({ ...emptyDeck(), slides: [
    { id: 'first', elements: [citation('one', mark + mark)] },
    { id: 'middle', elements: [] },
    { id: 'last', elements: [citation('two', mark)] },
  ] });
  const index = updateBibliography(deck, library, true);
  const references = () => {
    const template = document.createElement('template');
    template.innerHTML = deck.slides[index].elements.map((element) => element.type === 'text' ? element.html : '').join('');
    return template.content;
  };
  expect(references().textContent).toContain('Slides 1, 3');
  expect(references().querySelector('a[aria-label="Slide 3"]')?.getAttribute('href')).toBe('#deckwerk-slide=last');
  expect(bibliographyShowsSlideNumbers(deck)).toBe(true);
  expect(bibliographyIsStale(deck, library)).toBe(false);

  [deck.slides[1], deck.slides[2]] = [deck.slides[2], deck.slides[1]];
  expect(bibliographyIsStale(deck, library)).toBe(true);
  updateBibliography(deck, library);
  expect(references().textContent).toContain('Slides 1, 2');
  expect(bibliographyIsStale(deck, library)).toBe(false);
  updateBibliography(deck, library, false);
  expect(references().textContent).not.toContain('Slides 1, 2');
  expect(bibliographyShowsSlideNumbers(deck)).toBe(false);
});

it('detects stale numbers after a slide reorder even without a reference list', () => {
  const library = readCitationLibrary([{ id: 'a', title: 'Paper A' }, { id: 'b', title: 'Paper B' }]);
  const deck = parseDeck({ ...emptyDeck(), slides: ['a', 'b'].map((key, index) => ({
    id: key, elements: [{
      id: key, type: 'text', x: 0, y: 0, w: 400, h: 100,
      html: formatCitation(library.get(key)!, { key, style: 'footnote', number: index + 1, locator: '' }).html,
    }],
  })) });
  expect(citationsAreStale(deck, library)).toBe(false);
  deck.slides.reverse();
  expect(citationsAreStale(deck, library)).toBe(true);
  refreshCitations(deck, library);
  expect(citationsAreStale(deck, library)).toBe(false);
});

it('does not treat authored text mentioning bibliography markers as generated slides', () => {
  const html = '<p>Use data-bibliography-heading and data-bibliography-list.</p>';
  const deck = parseDeck({ ...emptyDeck(), slides: [{ id: 'manual', elements: [{
    id: 'text', type: 'text', x: 0, y: 0, w: 400, h: 100, html,
  }] }] });
  updateBibliography(deck, new Map());
  expect(deck.slides[0]?.id).toBe('manual');
  expect(deck.slides[0].elements[0]).toMatchObject({ html });
});

it('keeps locators and links per source in a group and preserves citation numbers while sorting references', () => {
  const library = readCitationLibrary([
    { id: 'z', title: 'Methods', author: [{ family: 'Zimmer' }], URL: 'https://example.org/methods' },
    { id: 'a', title: 'Data', author: [{ family: 'Alves' }], URL: 'https://example.org/data' },
  ]);
  const group = formatCitationGroup(library, [
    { key: 'z', style: 'footnote', number: 1, locator: 'p. 2' },
    { key: 'a', style: 'footnote', number: 2, locator: 'fig. 4' },
  ])!;
  expect(group.text).toBe('[1, p. 2; 2, fig. 4]');
  expect(citationIn(group.html)?.references.map(({ key, locator }) => [key, locator]))
    .toEqual([['z', 'p. 2'], ['a', 'fig. 4']]);
  const deck = parseDeck({ ...emptyDeck(), slides: [{ id: 'content', elements: [{
    id: 'image', type: 'image', x: 0, y: 0, w: 400, h: 100, src: 'assets/fig.png', citationCaption: group.html,
  }] }] });
  const references = updateBibliography(deck, library, true, {
    order: 'alphabetical', template: '{number}. {author} — {title}',
  });
  const list = document.createElement('template');
  for (const element of deck.slides[references].elements) {
    if (element.type === 'text' && element.html.includes('data-bibliography-list')) list.innerHTML = element.html;
  }
  expect([...list.content.querySelectorAll('p')].map((entry) => entry.textContent))
    .toEqual(['2. Alves — Data · Slide 1', '1. Zimmer — Methods · Slide 1']);
  updateBibliography(deck, library);
  expect(bibliographyIsStale(deck, library)).toBe(false);

  const wrapper = document.createElement('div');
  syncCitationCaption(wrapper, group.html + '<img src=x onerror=alert(1)><a href="javascript:alert(1)">Unsafe</a>');
  expect(wrapper.querySelector('img')).toBeNull();
  expect([...wrapper.querySelectorAll('a')].map((link) => link.href))
    .toEqual(['https://example.org/methods', 'https://example.org/data']);
});
