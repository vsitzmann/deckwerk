import type { BibEntry } from '@shared/citationLibrary.js';
import { BIBLIOGRAPHY_IDENTIFIER_HINT, sourceIdentifier } from '@shared/bibliographyIdentifier.js';
import { DelayedOperationProgress } from './operationProgress.js';

export function citationField(label: string, control: HTMLElement): HTMLLabelElement {
  const wrapper = document.createElement('label');
  wrapper.className = 'field';
  const title = document.createElement('span');
  title.textContent = label;
  wrapper.append(title, control);
  return wrapper;
}

function button(label: string, action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.addEventListener('click', action);
  return element;
}

function input(): HTMLInputElement {
  const element = document.createElement('input');
  element.type = 'text';
  return element;
}

const COMMON_FIELDS = ['title', 'author', 'year', 'journal', 'booktitle', 'publisher', 'doi', 'url'];

export function createBibliographyForm(options: {
  save: (old: BibEntry | null, entry: BibEntry | null) => void;
  lookup: (id: string) => Promise<BibEntry>;
  error: (message: string) => void;
}): {
  element: HTMLElement;
  show: (entries: BibEntry[], key: string) => void;
} {
  const element = document.createElement('section');
  element.className = 'bibliography-form';
  const select = document.createElement('select');
  const key = input();
  key.placeholder = 'e.g. smith2025';
  const type = input();
  type.setAttribute('list', 'bibliography-entry-types');
  const types = document.createElement('datalist');
  types.id = 'bibliography-entry-types';
  types.append(...['article', 'book', 'inproceedings', 'incollection', 'online', 'report', 'thesis', 'misc']
    .map((entryType) => new Option(entryType)));
  const rows = document.createElement('div');
  rows.className = 'bibliography-fields';
  const lookupRow = document.createElement('div');
  lookupRow.className = 'bibliography-lookup';
  const identifier = input();
  identifier.placeholder = 'e.g. 10.1038/nature14539 or 2303.08774';
  identifier.spellcheck = false;
  const lookup = button('Look up', () => void fetchSource());
  const lookupStatus = document.createElement('div');
  lookupStatus.setAttribute('role', 'status');
  lookupStatus.className = 'citation-library-status';
  const progress = new DelayedOperationProgress(({ busy, message }) => {
    if (busy) lookupStatus.textContent = message;
  });
  lookupRow.append(citationField('DOI or arXiv ID', identifier), lookup, lookupStatus);

  let entries: BibEntry[] = [];
  let generation = 0;
  let edits = 0;
  const current = () => entries.find((item) => item.label === select.value) ?? null;
  const addField = (name = '', value = ''): void => {
    const row = document.createElement('div');
    row.className = 'bibliography-field-row field';
    const field = input();
    field.placeholder = 'Field';
    field.setAttribute('aria-label', 'Field name');
    field.value = name;
    const content = document.createElement('textarea');
    content.rows = 1;
    content.placeholder = name === 'author' ? 'Family, Given and Family, Given' : 'Value';
    content.setAttribute('aria-label', name || 'Field value');
    content.value = value;
    const remove = button('Remove', () => {
      edits++;
      row.remove();
    });
    remove.setAttribute('aria-label', name ? `Remove ${name}` : 'Remove field');
    row.append(field, content, remove);
    rows.append(row);
    if (!name) field.focus();
  };

  const removeSource = button('Remove source', () => {
    options.save(current(), null);
  });
  const fill = (entry: BibEntry | null): void => {
    key.value = entry?.label ?? '';
    type.value = entry?.type ?? 'article';
    rows.replaceChildren();
    const fields = entry?.properties ?? {};
    for (const name of [...new Set([...COMMON_FIELDS, ...Object.keys(fields)])]) addField(name, fields[name]);
  };

  const choose = (): void => {
    generation++;
    const entry = current();
    lookupRow.hidden = !!entry;
    removeSource.hidden = !entry;
    lookupStatus.textContent = '';
    fill(entry);
  };

  async function fetchSource(): Promise<void> {
    const id = identifier.value.trim();
    if (!id || lookup.disabled) return;
    const parsed = sourceIdentifier(id);
    if (!parsed) {
      lookupStatus.textContent = BIBLIOGRAPHY_IDENTIFIER_HINT;
      return;
    }
    const duplicate = entries.find(({ properties }) => {
      const candidates = [properties.doi, properties.url];
      if (properties.archiveprefix?.toLowerCase() === 'arxiv') candidates.push(properties.eprint);
      return candidates.some((value) => {
        const candidate = value ? sourceIdentifier(value) : null;
        return candidate?.kind === parsed.kind && candidate.value === parsed.value;
      });
    });
    if (duplicate) {
      select.value = duplicate.label;
      choose();
      options.error(`This source is already in your bibliography as “${duplicate.label}”.`);
      return;
    }
    const active = generation;
    const before = edits;
    lookup.disabled = identifier.disabled = true;
    lookupStatus.textContent = '';
    const operation = progress.begin('Looking up source metadata…');
    try {
      const entry = await options.lookup(id);
      if (active !== generation || element.hidden || !element.isConnected) return;
      if (before !== edits) {
        lookupStatus.textContent = 'The form changed during lookup. Look up the source again to fill it.';
        return;
      }
      const suggested = entry.label;
      let suffix = 2;
      while (entries.some((existing) => existing.label === entry.label)) entry.label = `${suggested}-${suffix++}`;
      fill(entry);
      lookupStatus.textContent = 'Metadata loaded. Review the fields and save the source.';
    } catch (error) {
      if (active === generation && !element.hidden) lookupStatus.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      operation.finish();
      lookup.disabled = identifier.disabled = false;
    }
  }
  identifier.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void fetchSource();
  });
  element.addEventListener('input', (event) => {
    if (event.target !== identifier) edits++;
  });
  const save = button('Save source', () => {
    const properties = Object.create(null) as Record<string, string>;
    for (const row of rows.children) {
      const name = row.querySelector('input')?.value.trim().toLowerCase() ?? '';
      const value = row.querySelector('textarea')?.value.trim() ?? '';
      if (!value) continue;
      if (!name || Object.hasOwn(properties, name)) {
        options.error(name ? `Duplicate field: ${name}` : 'Name each field that has a value.');
        return;
      }
      properties[name] = value;
    }
    options.save(current(), { type: type.value.trim(), label: key.value.trim(), properties });
  });
  save.className = 'primary';
  select.addEventListener('change', choose);
  const actions = document.createElement('div');
  actions.className = 'workflow-actions';
  actions.append(button('Add field', () => {
    edits++;
    addField();
  }), removeSource, save);
  const identity = document.createElement('div');
  identity.className = 'field-grid bibliography-identity';
  identity.append(citationField('BibTeX key', key), citationField('Entry type', type));
  element.append(citationField('Source to edit', select), lookupRow, identity, types, rows, actions);
  return {
    element,
    show(next, selectedKey) {
      entries = next;
      select.replaceChildren(new Option('New source', ''), ...entries.map(({ label, properties }) =>
        new Option(properties.title ? `${label} · ${properties.title}` : label, label)));
      select.value = entries.some((entry) => entry.label === selectedKey) ? selectedKey : '';
      choose();
    },
  };
}
