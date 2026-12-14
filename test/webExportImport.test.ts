import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { emptyDeck } from '../src/shared/deck.js';
import { createDeck, loadDeck } from '../src/main/deckStore.js';
import { exportDeck } from '../src/main/exportDeck.js';
import { deckFromWebExportHtml, deckNameForWebExport, importWebExport, isWebExportFolder } from '../src/main/webExportImport.js';

/**
 * A web export carries its deck inlined in index.html; importing one must give
 * back an editable deck folder that opens like any other.
 */
describe('web export import', () => {
  const cleanup: string[] = [];
  // As in exportDeckAssets.test.ts: a stub player keeps the suite independent
  // of whether `build:export` ever ran in this checkout.
  const savedPlayer = process.env.DECKWERK_EXPORT_PLAYER_DIR;
  let player = '';

  beforeAll(async () => {
    player = await mkdtemp(join(tmpdir(), 'web-import-player-'));
    await writeFile(join(player, 'player.js'), '// not loaded\n');
    process.env.DECKWERK_EXPORT_PLAYER_DIR = player;
  });

  afterAll(async () => {
    if (savedPlayer === undefined) delete process.env.DECKWERK_EXPORT_PLAYER_DIR;
    else process.env.DECKWERK_EXPORT_PLAYER_DIR = savedPlayer;
    await rm(player, { recursive: true, force: true });
  });

  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  /** A deck with an image and a `</script>` in its text, exported to `<root>/Deck-web`. */
  async function exported(): Promise<{ root: string; out: string }> {
    const root = await mkdtemp(join(tmpdir(), 'web-import-'));
    cleanup.push(root);
    const dir = join(root, 'Deck');
    await createDeck(dir, 'Deck');
    const deck = emptyDeck('Round trip');
    deck.slides[0].elements.push(
      {
        id: 'img-1', type: 'image', x: 0, y: 0, w: 400, h: 300, rot: 0, z: 0, opacity: 1,
        class: [], style: {}, src: 'assets/figures/plot.svg', fit: 'contain', alt: '',
      } as never,
      {
        id: 'txt-1', type: 'text', x: 0, y: 400, w: 800, h: 100, rot: 0, z: 1, opacity: 1,
        class: [], style: {}, html: '<p>a &lt;/script&gt; inside text</p>',
      } as never,
    );
    await writeFile(join(dir, 'deck.json'), JSON.stringify(deck), 'utf8');
    await writeFile(join(dir, 'theme.css'), '.slide { color: #123456; }\n', 'utf8');
    await mkdir(join(dir, 'assets', 'figures'), { recursive: true });
    await writeFile(join(dir, 'assets', 'figures', 'plot.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const out = join(root, 'Deck-web');
    await exportDeck(dir, await loadDeck(dir), out);
    return { root, out };
  }

  it('rebuilds an editable deck folder from an export', async () => {
    const { root, out } = await exported();
    const target = join(root, 'Restored');
    const phases: { message: string; ratio: number | null }[] = [];

    const result = await importWebExport(join(out, 'index.html'), target, (message, ratio) => phases.push({ message, ratio }));

    expect(result.dir).toBe(target);
    expect(result.report).toMatchObject({ slides: 1, elements: 2, warnings: [] });
    const opened = await loadDeck(target);
    expect(opened).toEqual(result.deck);
    expect(opened.title).toBe('Round trip');
    expect(opened.slides[0].elements.map((element) => element.id)).toEqual(['img-1', 'txt-1']);
    expect(await readFile(join(target, 'assets', 'figures', 'plot.svg'), 'utf8')).toContain('<svg');
    expect(await readFile(join(target, 'theme.css'), 'utf8')).toContain('#123456');
    expect(existsSync(join(target, 'player.js'))).toBe(false);
    const ratios = phases.map((p) => p.ratio).filter((r): r is number => r !== null);
    expect(ratios).toEqual([...ratios].sort((a, b) => a - b));
    expect(ratios.at(-1)).toBe(1);
  });

  it('accepts the export folder itself and can turn it into a deck in place', async () => {
    const { out } = await exported();
    const result = await importWebExport(out, out);
    expect(result.dir).toBe(out);
    expect((await loadDeck(out)).title).toBe('Round trip');
  });

  it('never replaces an existing presentation or fills a non-empty folder', async () => {
    const { root, out } = await exported();
    const deckDir = join(root, 'Deck');
    await expect(importWebExport(out, deckDir)).rejects.toThrow(/already contains a presentation/);
    const busy = join(root, 'busy');
    await mkdir(busy);
    await writeFile(join(busy, 'notes.txt'), 'mine');
    await expect(importWebExport(out, busy)).rejects.toThrow(/is not empty/);
  });

  it('reports a missing asset instead of failing the import', async () => {
    const { root, out } = await exported();
    await rm(join(out, 'assets', 'figures', 'plot.svg'));
    const result = await importWebExport(out, join(root, 'Restored'));
    expect(result.report.warnings).toEqual(['assets/figures/plot.svg is missing from the export']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'names the lost execute bit when an unzipped export cannot be entered',
    async () => {
      const { root, out } = await exported();
      // What some zip tools leave behind: a folder without its execute bit.
      await chmod(out, 0o600);
      try {
        await expect(importWebExport(join(out, 'index.html'), join(root, 'Restored')))
          .rejects.toThrow(`chmod -R u+rwX "${out}"`);
      } finally {
        await chmod(out, 0o755);
      }
    },
  );

  it('tells a web export folder from a deck folder', async () => {
    const { root, out } = await exported();
    expect(isWebExportFolder(out)).toBe(true);
    expect(isWebExportFolder(join(root, 'Deck'))).toBe(false);
    expect(deckNameForWebExport(out)).toBe('Deck');
    // Once it has been turned into a deck in place, it opens as one.
    await importWebExport(out, out);
    expect(isWebExportFolder(out)).toBe(false);
  });

  it('refuses an html file that is not a web export', () => {
    expect(() => deckFromWebExportHtml('<html><body>hello</body></html>', 'page.html'))
      .toThrow('page.html is not a DeckWerk web export');
  });
});
