import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { exportDeck } from '../src/main/exportDeck.js';
import { bibliographyEntries, citationSlideLocations, readCitationLibrary } from '../src/shared/citations.js';
import { parseDeck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, launchBrowser, stopBrowser } from './support/browserSession.js';

it.skipIf(!electronBinary)('a reference link jumps to its slide with its attached citation in a standalone export', {
  timeout: 30_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deckwerk-citation-links-'));
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  let cdp: Cdp | undefined;
  try {
    const deckDir = join(dir, 'deck');
    const out = join(dir, 'export');
    await mkdir(deckDir);
    await writeFile(join(deckDir, 'figure.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>');
    const text = (id: string, html: string) => ({ id, type: 'text', x: 100, y: 100, w: 1600, h: 200, html });
    const deck = parseDeck({ version: 1, slides: [
      { id: 'references', elements: [text('refs', '')] },
      { id: 'skip', skipped: true },
      { id: 'paper slide', elements: [{
        id: 'figure', type: 'image', x: 100, y: 200, w: 600, h: 400, src: 'figure.svg',
        citationCaption: '<span data-citation-key="paper"><a href="https://example.org/paper">[1]</a></span>',
        citationCaptionSide: 'above',
      }] },
    ] });
    const library = readCitationLibrary([{ id: 'paper', title: 'Paper' }]);
    const refs = deck.slides[0].elements[0];
    if (refs.type !== 'text') throw new Error('Expected the references text fixture.');
    refs.html = bibliographyEntries(['paper'], library, citationSlideLocations(deck)).join('');
    await exportDeck(deckDir, deck, out, undefined, { dropSkipped: true });
    const url = pathToFileURL(join(out, 'index.html')).href;
    browser = await launchBrowser(url, join(dir, 'profile'));
    const target = await findTarget(browser.debugPort, (candidate) => candidate.url === url, browser.log);
    cdp = await Cdp.connect(target.webSocketDebuggerUrl!);
    const editor = cdp;
    const referenceLink = '[data-slide-id=references] a[aria-label="Slide 3"]';
    const citingSlide = '[data-slide-id="paper slide"]';
    await eventually(() => editor.evaluate<boolean>(
      `Boolean(document.querySelector(${JSON.stringify(referenceLink)}))`),
    'standalone export shows a link to the citing slide');
    await editor.click(referenceLink);
    await eventually(() => editor.evaluate<boolean>(
      `Boolean(document.querySelector(${JSON.stringify(citingSlide)}))`),
    'the link targets the stable slide ID after a skipped slide is dropped');
    expect(await editor.evaluate(`(() => {
      const caption = document.querySelector('[data-element-id=figure] > .citation-caption');
      return caption?.querySelector('a')?.href === 'https://example.org/paper'
        && caption.getBoundingClientRect().bottom < caption.parentElement.getBoundingClientRect().top;
    })()`)).toBe(true);
    expect(await editor.evaluate('location.hash')).toBe('');
  } finally {
    cdp?.close();
    await stopBrowser(browser?.process ?? null);
    await rm(dir, { recursive: true, force: true });
  }
});
