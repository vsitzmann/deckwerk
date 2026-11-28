import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BIBLIOGRAPHY_FILE } from '../shared/citations.js';
import { withDeckLock } from './agentDeck.js';
import { replaceFileAtomically } from './agentRuntime.js';

export async function loadBibliography(dir: string): Promise<string> {
  try {
    return await readFile(join(dir, BIBLIOGRAPHY_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

export async function saveBibliography(dir: string, base: string, text: string): Promise<boolean> {
  return withDeckLock(dir, async () => {
    const current = await loadBibliography(dir);
    if (current === text) return true;
    if (current !== base) return false;
    await replaceFileAtomically(join(dir, BIBLIOGRAPHY_FILE), text);
    return true;
  });
}
