import { checkBibliographyFields, missingCitationSources } from '@shared/bibliographyCheck.js';
import { parseCitationLibrary, readBibEntries } from '@shared/citationLibrary.js';
import { BIBLIOGRAPHY_FILE, deckCitationKeys } from '@shared/citations.js';
import type { Deck } from '@shared/deck.js';
import { bibliographyExists, bibliographyIsStale, citationsAreStale } from './citationDocument.js';
import { showConfirmDialog } from './confirmDialog.js';

export async function confirmCitationExport(deck: Deck): Promise<boolean> {
  if (!deckCitationKeys(deck).length && !bibliographyExists(deck)) return true;
  const issues: string[] = [];
  try {
    const library = await parseCitationLibrary(await window.api.loadBibliography(), BIBLIOGRAPHY_FILE);
    issues.push(...missingCitationSources(deck, library));
    if (bibliographyIsStale(deck, library)) {
      issues.push('The reference slides are out of date. Use Text → Citation… → Update references.');
    } else if (citationsAreStale(deck, library)) {
      const action = bibliographyExists(deck) ? 'Update references' : 'Refresh citations';
      issues.push(`Some citations are out of date. Use Text → Citation… → ${action}.`);
    }
  } catch (error) {
    issues.push(`Could not check ${BIBLIOGRAPHY_FILE}. ${error instanceof Error ? error.message : String(error)}`);
  }
  return !issues.length || showConfirmDialog({
    title: 'Check sources before export',
    description: 'Review these issues or export the current slides.',
    items: issues,
    confirmLabel: 'Export anyway',
    cancelLabel: 'Back to deck',
  });
}

export async function showBibliographyCheck(text: string): Promise<void> {
  let issues: string[];
  let description: string;
  try {
    const entries = await readBibEntries(text);
    issues = checkBibliographyFields(entries);
    description = entries.length
      ? issues.length ? 'These suggestions are based on the entry types.' : 'The usual fields for each entry type are present.'
      : 'There are no sources to check yet.';
  } catch (error) {
    issues = [error instanceof Error ? error.message : String(error)];
    description = 'Check the BibTeX syntax and try again.';
  }
  await showConfirmDialog({ title: 'Bibliography check', description, items: issues, confirmLabel: 'Done', cancelLabel: null });
}
