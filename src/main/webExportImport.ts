import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { type Deck, parseDeck } from '@shared/deck.js';
import type { PresentationImportResult } from '@shared/ipc.js';
import { copyFileStreamed } from './copyFileStreamed.js';
import { ASSETS_DIR, DECK_FILE, resolveAsset, saveDeck } from './deckStore.js';
import { referencedAssets, themeReferencedAssets } from './exportDeck.js';

/**
 * Turns a DeckWerk web export (the folder "Export as a standalone web page"
 * writes: index.html, player.js, theme.css, assets/) back into an editable
 * deck folder.
 *
 * The export inlines the whole deck as `window.__DECK__ = {…};` in index.html
 * (exportDeck.ts `indexHtml`), with every asset reference already pointing at
 * the files it put in `assets/`, so nothing has to be reverse-engineered: the
 * deck is read, validated, and written as deck.json beside copies of the files
 * it names. Media come back as the export's copies, which may have been
 * re-encoded for the web, not the originals.
 */

const DECK_MARKER = 'window.__DECK__ =';
const EXPORTED_THEME = 'theme.css';

/** Read the deck a web export's index.html carries, or say why it has none. */
export function deckFromWebExportHtml(html: string, path = 'index.html'): Deck {
  const marker = html.indexOf(DECK_MARKER);
  if (marker < 0) {
    throw new Error(`${path} is not a DeckWerk web export: it holds no presentation data`);
  }
  const start = marker + DECK_MARKER.length;
  // The export escapes every `<` in the JSON, so the first `</script>` after
  // the marker is the one that closes the deck's own script tag.
  const end = html.indexOf('</script>', start);
  if (end < 0) throw new Error(`${path} is cut short: its presentation data never ends`);
  const json = html.slice(start, end).trim().replace(/;$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new Error(`${path} holds unreadable presentation data: ${(error as Error).message}`);
  }
  try {
    return parseDeck(parsed);
  } catch (error) {
    throw new Error(`${path} does not hold a valid deck.\n${(error as Error).message}`);
  }
}

/**
 * Whether a folder is a web export rather than a deck: no deck.json, but the
 * index.html and export.json that "Export as a standalone web page" writes.
 * Open uses this to offer turning the export into a deck instead of failing
 * with "No deck.json".
 */
export function isWebExportFolder(dir: string): boolean {
  return !existsSync(join(dir, DECK_FILE))
    && existsSync(join(dir, 'index.html'))
    && existsSync(join(dir, 'export.json'));
}

/** The deck folder name to suggest for an export: `talk-web` becomes `talk`. */
export function deckNameForWebExport(exportDir: string): string {
  return basename(resolve(exportDir)).replace(/-web$/, '') || 'Imported deck';
}

/**
 * Accept either the export folder or its index.html, as an open panel may
 * hand back either.
 */
async function exportIndexPath(picked: string): Promise<string> {
  let isDirectory: boolean;
  try {
    isDirectory = (await stat(picked)).isDirectory();
  } catch (error) {
    throw readFailure(error, picked);
  }
  return isDirectory ? join(picked, 'index.html') : picked;
}

/**
 * Some zip tools store an export's folders without the execute bit
 * (`drw-------`), so nothing can enter them once unpacked. Name that cause:
 * a bare EACCES reads like DeckWerk's fault, not the archive's.
 */
function readFailure(error: unknown, path: string): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM') {
    return new Error(
      `Permission denied reading ${path}. If the export was unzipped, its folders may have lost their ` +
        `execute permission; restore it with: chmod -R u+rwX "${dirname(path)}"`,
    );
  }
  if (code === 'ENOENT') {
    return new Error(`No index.html at ${path}: choose the index.html of a DeckWerk web export`);
  }
  return new Error(`Could not read ${path}: ${(error as Error).message}`);
}

export async function importWebExport(
  picked: string,
  outDir: string,
  onProgress?: (message: string, ratio: number | null) => void,
): Promise<PresentationImportResult> {
  const indexPath = await exportIndexPath(picked);
  const sourceDir = dirname(indexPath);
  const target = resolve(outDir);
  const inPlace = target === resolve(sourceDir);

  onProgress?.(`Reading ${basename(sourceDir)}/${basename(indexPath)}`, 0);
  let html: string;
  try {
    html = await readFile(indexPath, 'utf8');
  } catch (error) {
    throw readFailure(error, indexPath);
  }
  const deck = deckFromWebExportHtml(html, indexPath);

  // The same promise createDeck makes: never blank a presentation that is
  // already there. A non-empty folder that is not the export itself is
  // refused too, so the copies below never land on someone else's files.
  if (existsSync(join(target, DECK_FILE))) throw new Error(`${target} already contains a presentation`);
  if (!inPlace && existsSync(target) && (await readdir(target)).length > 0) {
    throw new Error(`${target} is not empty: choose a new folder for the imported deck`);
  }

  const warnings: string[] = [];
  const themeSource = join(sourceDir, EXPORTED_THEME);
  const theme = existsSync(themeSource) ? await readFile(themeSource, 'utf8') : '';
  if (!theme) warnings.push(`${EXPORTED_THEME} was missing from the export; the deck starts with an empty theme`);

  await mkdir(join(target, ASSETS_DIR), { recursive: true });
  await mkdir(join(target, 'edit'), { recursive: true });

  if (!inPlace) {
    const wanted = [...new Set([...referencedAssets(deck), ...themeReferencedAssets(theme)])];
    for (const [index, rel] of wanted.entries()) {
      // Copying is the bulk of the work; it fills 5%..90% of the bar.
      onProgress?.(`Copying ${rel} (${index + 1} of ${wanted.length})`, 0.05 + 0.85 * (index / wanted.length));
      let from: string;
      let to: string;
      try {
        // Both ends go through the deck boundary: a crafted export must not
        // read files outside its folder or write outside the new deck.
        from = resolveAsset(sourceDir, rel);
        to = resolveAsset(target, rel);
      } catch (error) {
        warnings.push((error as Error).message);
        continue;
      }
      if (!existsSync(from)) {
        warnings.push(`${rel} is missing from the export`);
        continue;
      }
      await mkdir(dirname(to), { recursive: true });
      await copyFileStreamed(from, to);
    }
  }

  onProgress?.(`Writing ${deck.theme}`, 0.92);
  const themeTarget = resolveAsset(target, deck.theme);
  // In place, the export's theme.css already is the deck's theme.
  if (!(inPlace && resolve(themeTarget) === resolve(themeSource))) {
    await mkdir(dirname(themeTarget), { recursive: true });
    await writeFile(themeTarget, theme, 'utf8');
  }

  onProgress?.(`Writing ${basename(target)}/${DECK_FILE}`, 0.96);
  await saveDeck(target, deck);
  onProgress?.('Web export imported', 1);

  return {
    dir: target,
    deck,
    report: {
      slides: deck.slides.length,
      elements: deck.slides.reduce((sum, slide) => sum + slide.elements.length, 0),
      unsupported: {},
      warnings,
    },
  };
}
