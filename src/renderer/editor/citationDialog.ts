import {
  BIBLIOGRAPHY_FILE, citationStyle, deckCitationKeys, formatCitationGroup,
  type BibliographyAppearance, type CitationAppearance, type CitationLibrary, type CitationReference,
} from '@shared/citations.js';
import { CITATION_TEMPLATE_FIELDS, citationTemplateError, DEFAULT_CITATION_TEMPLATE } from '@shared/citationTemplate.js';
import { bibliographyImport, editBibEntry, parseCitationLibrary, readBibEntries } from '@shared/citationLibrary.js';
import { clamp, rectsIntersect, rotatedBounds, type Rect } from '@shared/geometry.js';
import { citationField, createBibliographyForm } from './bibliographyForm.js';
import {
  bibliographyAppearance, bibliographyExists, bibliographyShowsSlideNumbers,
  citationIn, existingCustomStyle, refreshCitations, updateBibliography,
} from './citationDocument.js';
import { showBibliographyCheck } from './citationChecks.js';
import { insertText } from './elementCreation.js';
import { DelayedOperationProgress } from './operationProgress.js';
import type { EditorStore } from './store.js';
import type { EditorCanvas } from './canvas.js';
import type { Deck, SlideElement } from '@shared/deck.js';

type CitationChoice =
  | { kind: 'citation'; markup: string; library: CitationLibrary; pickPosition: boolean;
    captionSide?: SlideElement['citationCaptionSide'] }
  | { kind: 'bibliography'; library: CitationLibrary; showSlideNumbers: boolean; appearance: BibliographyAppearance }
  | { kind: 'remove-caption'; library: CitationLibrary }
  | { kind: 'refresh'; library: CitationLibrary }
  | { kind: 'style'; appearance: CitationAppearance; library: CitationLibrary };

function refreshDocument(deck: Deck, library: CitationLibrary): void {
  const missing = refreshCitations(deck, library);
  if (!missing.length && bibliographyExists(deck)) updateBibliography(deck, library);
}

function canAttachCitation(element: SlideElement): boolean {
  return element.type === 'image' || element.type === 'video' || element.type === 'html'
    || element.type === 'web' || (element.type === 'text' && !!element.table);
}

function newCitationBox(store: EditorStore, point: { x: number; y: number } | null): Rect {
  const canvas = store.get().deck.canvas;
  const margin = Math.round(Math.min(canvas.w, canvas.h) * 0.04);
  const w = Math.max(1, Math.round(canvas.w * 0.55));
  const h = Math.min(60, Math.max(1, Math.round(canvas.h * 0.1)));
  if (point) {
    const width = clamp(Math.floor(canvas.w - point.x), Math.max(1, Math.round(canvas.w * 0.2)), w);
    return positionCitationBox({ w: width, h }, point, canvas);
  }
  const box = { x: margin, y: canvas.h - margin - h, w, h };
  const citations = store.slide?.elements.filter((element) => element.class.includes('citation-box')) ?? [];
  // Start in the footer and leave room for any other citations already there.
  while (box.y - h - 8 >= margin && citations.some((element) => rectsIntersect(box, element))) {
    box.y -= h + 8;
  }
  return box;
}

function positionCitationBox(
  size: Pick<Rect, 'w' | 'h'>, point: { x: number; y: number }, canvas: Deck['canvas'],
): Rect {
  return {
    x: Math.round(clamp(point.x, 0, Math.max(0, canvas.w - size.w))),
    y: Math.round(clamp(point.y, 0, Math.max(0, canvas.h - size.h))),
    w: size.w, h: size.h,
  };
}

export async function editSlideCitation(
  store: EditorStore, onStatus: (message: string) => void,
  textTarget: ReturnType<EditorCanvas['citationTextTarget']>,
  pickPosition: EditorCanvas['pickCitationPosition'],
): Promise<void> {
  const slideId = store.slide?.id;
  if (!slideId) return;
  const deckId = store.get().dir;
  const sameDeck = () => store.get().dir === deckId;
  const selection = store.selectedElements();
  const element = selection.length === 1 ? selection[0] : null;
  const attached = !textTarget && element !== null && canAttachCitation(element);
  const existing = textTarget ? null : attached ? citationIn(element?.citationCaption ?? '')
    : element?.type === 'text' ? citationIn(element.html) : null;
  const canPickPosition = !attached && !textTarget && (!existing || !!element?.class.includes('role-caption'));
  let captionSide = element?.citationCaptionSide;
  if (attached && !element.citationCaption) {
    const bounds = rotatedBounds(element, element.rot);
    if (bounds.y + bounds.h + 60 > store.get().deck.canvas.h) {
      captionSide = bounds.y >= 60 ? 'above' : 'overlay';
    }
  }
  const result = await showCitationDialog({
    references: existing?.references ?? [],
    caption: attached,
    captionSide,
    canPickPosition,
    inline: !!textTarget,
    readDeck: () => store.get().deck,
    sameDeck,
    onSave(library) {
      const deck = store.get().deck;
      if (sameDeck() && (deckCitationKeys(deck).length || bibliographyExists(deck))) {
        store.commit((draft) => refreshDocument(draft, library), { label: 'Refresh citations' });
      }
    },
  });
  if (!result) return;
  if (!sameDeck() || store.slide?.id !== slideId) {
    onStatus('The active slide changed. Open Citation again on the target slide.');
    return;
  }
  const { library } = result;
  if (result.kind === 'refresh') {
    store.commit((deck) => refreshDocument(deck, library), { label: 'Refresh citations' });
    onStatus('Citations refreshed.');
    return;
  }
  if (result.kind === 'remove-caption') {
    const current = store.slide.elements.find((item) => item.id === element?.id);
    if (!current?.citationCaption
      || JSON.stringify(citationIn(current.citationCaption)?.references) !== JSON.stringify(existing?.references)) {
      onStatus('The source caption changed. Select the object and open Citation again.');
      return;
    }
    store.commit((deck) => {
      const target = deck.slides[store.get().slideIndex]?.elements.find((item) => item.id === current.id);
      if (!target) return;
      delete target.citationCaption;
      delete target.citationCaptionSide;
      refreshDocument(deck, library);
    }, { label: 'Remove source caption' });
    return;
  }
  if (result.kind === 'style') {
    const missing = deckCitationKeys(store.get().deck).filter((key) => !library.has(key));
    if (missing.length) {
      onStatus(`Missing sources: ${missing.join(', ')}`);
      return;
    }
    store.commit((deck) => refreshCitations(deck, library, result.appearance), { label: 'Apply citation style' });
    return;
  }
  if (result.kind === 'bibliography') {
    const keys = deckCitationKeys(store.get().deck);
    const missing = keys.filter((key) => !library.has(key));
    if (missing.length) {
      onStatus(`Missing sources: ${missing.join(', ')}`);
      return;
    }
    let index = -1;
    store.commit((deck) => {
      refreshCitations(deck, library);
      index = updateBibliography(deck, library, result.showSlideNumbers, result.appearance);
    }, { label: 'Update references' });
    if (index >= 0) store.selectSlide(index);
    return;
  }
  if (textTarget || (attached && element)) {
    const id = textTarget?.elementId ?? element?.id;
    const current = store.slide.elements.find((item) => item.id === id);
    if (!current || (textTarget ? current.type !== 'text' : !canAttachCitation(current))
      || (attached && current.citationCaption !== element?.citationCaption
        && JSON.stringify(citationIn(current.citationCaption ?? '')?.references) !== JSON.stringify(existing?.references))) {
      onStatus('The citation target changed. Open Citation again on the target.');
      return;
    }
    store.commit((deck) => {
      const target = deck.slides[store.get().slideIndex]?.elements.find((item) => item.id === id);
      if (!target) return;
      if (textTarget && target.type === 'text') target.html = textTarget.insert(target.html, result.markup);
      else if (attached) {
        target.citationCaption = result.markup;
        if (result.captionSide) target.citationCaptionSide = result.captionSide;
        else delete target.citationCaptionSide;
      }
      refreshDocument(deck, library);
    }, { label: attached ? 'Set source caption' : 'Insert inline citation' });
    return;
  }
  let position: Rect | null = null;
  if (result.pickPosition) {
    onStatus('Click the slide to place the citation. Press Esc to cancel.');
    position = await pickPosition((point) => {
      const current = existing && store.slide?.elements.find((item) => item.id === element?.id);
      return current
        ? positionCitationBox(current, point, store.get().deck.canvas)
        : newCitationBox(store, point);
    });
    if (!position || !sameDeck() || store.slide?.id !== slideId) {
      onStatus('');
      return;
    }
  }
  if (!element || !existing) {
    insertText(store, {
      html: result.markup, label: 'Insert citation', classes: ['role-caption', 'citation-box'],
      box: position ?? newCitationBox(store, null),
      onInsert: (deck) => refreshDocument(deck, library),
    });
    if (position) onStatus('Citation placed.');
    return;
  }

  const rendered = store.slide.elements.find((item) => item.id === element.id);
  const current = rendered?.type === 'text' ? citationIn(rendered.html) : null;
  if (!current || JSON.stringify(current.references) !== JSON.stringify(existing.references)) {
    onStatus('The citation changed. Select it and open Citation again.');
    return;
  }
  const html = current.replace(result.markup);
  store.commit((deck) => {
    const target = deck.slides[store.get().slideIndex]?.elements.find((item) => item.id === element.id);
    if (target?.type === 'text') {
      target.html = html;
      if (position) {
        target.x = position.x;
        target.y = position.y;
      }
    }
    refreshDocument(deck, library);
  }, { label: position ? 'Place citation' : 'Edit citation' });
  if (position) onStatus('Citation placed.');
}

function button(label: string, action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.addEventListener('click', action);
  return element;
}

function showCitationDialog(options: {
  references: CitationReference[];
  caption: boolean;
  captionSide?: SlideElement['citationCaptionSide'];
  canPickPosition: boolean;
  inline: boolean;
  readDeck: () => Deck;
  sameDeck: () => boolean;
  onSave: (library: CitationLibrary) => void;
}): Promise<CitationChoice | null> {
  return new Promise((resolve) => {
    const reference = options.references[0];
    const api = window.api;
    const returnFocus = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'workflow-overlay';
    const dialog = document.createElement('form');
    dialog.className = 'workflow-dialog citation-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'citation-dialog-title');
    const title = document.createElement('h2');
    title.id = 'citation-dialog-title';
    title.textContent = options.caption ? (reference ? 'Edit source caption' : 'Add source caption')
      : reference ? 'Edit citation' : options.inline ? 'Insert inline citation' : 'Insert citation';
    const status = document.createElement('div');
    status.className = 'citation-library-status';
    status.setAttribute('role', 'status');
    const progress = new DelayedOperationProgress(({ busy, message }) => {
      if (busy) status.textContent = message;
    });

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.bib,.json';
    fileInput.hidden = true;
    const open = button('Import bibliography…', () => fileInput.click());
    const key = document.createElement('select');
    const locator = document.createElement('input');
    locator.type = 'text';
    locator.placeholder = 'e.g. p. 2, frame 156, 1:23–1:56';
    locator.value = reference?.locator ?? '';
    const captionSide = document.createElement('select');
    captionSide.add(new Option('Below the object', ''));
    captionSide.add(new Option('Above the object', 'above'));
    captionSide.add(new Option('In the lower corner', 'overlay'));
    captionSide.value = options.captionSide ?? '';
    const moreSources = document.createElement('div');
    moreSources.className = 'citation-group-fields';
    const extraSources: Array<{ key: HTMLSelectElement; locator: HTMLInputElement }> = [];
    const addSource = button('Add another source', () => addSourceRow());
    const style = document.createElement('select');
    style.add(new Option('Author–year', 'author-year'));
    style.add(new Option('Title', 'title'));
    style.add(new Option('Numbered footnote', 'footnote'));
    style.add(new Option('Custom template', 'custom'));
    const saved = reference?.style === 'custom' ? reference : existingCustomStyle(options.readDeck());
    style.value = reference?.style ?? saved?.style ?? 'author-year';
    const template = document.createElement('input');
    template.type = 'text';
    template.spellcheck = false;
    template.value = saved?.template ?? DEFAULT_CITATION_TEMPLATE;
    const superscript = document.createElement('input');
    superscript.type = 'checkbox';
    superscript.checked = saved?.superscript ?? false;
    const link = document.createElement('input');
    link.type = 'checkbox';
    link.checked = saved?.link ?? true;
    const custom = document.createElement('div');
    custom.className = 'citation-custom-style';
    const hint = document.createElement('div');
    hint.className = 'citation-library-status';
    hint.textContent = `${CITATION_TEMPLATE_FIELDS.map((field) => `{${field}}`).join(' ')}. Text in [[double brackets]] is omitted if a field inside is empty.`;
    const toggles = document.createElement('div');
    toggles.className = 'citation-style-toggles';
    for (const [title, input] of [['Superscript', superscript], ['Link to source', link]] as const) {
      const label = document.createElement('label');
      label.append(input, title);
      toggles.append(label);
    }
    custom.append(citationField('Citation template', template), hint, toggles);
    const preview = document.createElement('output');
    const raw = document.createElement('textarea');
    raw.rows = 12;
    raw.spellcheck = false;
    raw.placeholder = 'Paste BibTeX from a paper, or edit references.bib here';
    raw.className = 'bibliography-code';
    const saveRaw = button('Save BibTeX', () => void save(raw.value));
    saveRaw.className = 'primary';
    const rawPanel = document.createElement('section');
    rawPanel.className = 'bibliography-raw';
    rawPanel.append(citationField('BibTeX', raw), saveRaw);
    const citePanel = document.createElement('section');
    citePanel.className = 'citation-fields';
    const showSlideNumbers = document.createElement('input');
    showSlideNumbers.type = 'checkbox';
    showSlideNumbers.checked = bibliographyShowsSlideNumbers(options.readDeck());
    const slideNumberOption = document.createElement('label');
    slideNumberOption.className = 'field-check';
    slideNumberOption.append(showSlideNumbers, 'Show slide numbers in references');
    const referenceOptions = document.createElement('details');
    referenceOptions.className = 'citation-reference-options';
    const referenceSummary = document.createElement('summary');
    referenceSummary.textContent = 'Reference list format';
    const savedReferences = bibliographyAppearance(options.readDeck());
    const referenceOrder = document.createElement('select');
    referenceOrder.add(new Option('First cited', 'citation'));
    referenceOrder.add(new Option('Alphabetical by author', 'alphabetical'));
    referenceOrder.value = savedReferences.order;
    const referenceTemplate = document.createElement('input');
    referenceTemplate.type = 'text';
    referenceTemplate.spellcheck = false;
    referenceTemplate.value = savedReferences.template ?? '';
    referenceTemplate.placeholder = '[{number}] {authors}. {title}[[ ({year})]]';
    const referenceHint = document.createElement('div');
    referenceHint.className = 'citation-library-status';
    referenceOptions.append(referenceSummary, citationField('Sort references', referenceOrder),
      citationField('Reference template (optional)', referenceTemplate), referenceHint);
    citePanel.append(citationField('Source', key), citationField('Locator', locator),
      citationField('Citation style', style), moreSources, addSource, custom, preview, slideNumberOption, referenceOptions);
    if (options.caption) citePanel.insertBefore(citationField('Caption position', captionSide), preview);

    let base: string | null = null;
    let library: CitationLibrary = new Map();
    let busy = false;
    let writing = false;
    let finished = false;
    let mode: 'cite' | 'sources' | 'bibtex' = 'cite';
    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const cancel = button('Close', () => finish(null));
    const bibliography = button('Insert references', () => finish({
      kind: 'bibliography', library, showSlideNumbers: showSlideNumbers.checked,
      appearance: {
        order: referenceOrder.value === 'alphabetical' ? 'alphabetical' : 'citation',
        template: referenceTemplate.value.trim() || undefined,
      },
    }));
    const applyStyle = button('Apply style to deck', () => {
      const appearance = selectedAppearance();
      if (appearance) finish({ kind: 'style', appearance, library });
    });
    const refreshCitationsButton = button('Refresh citations', () => finish({ kind: 'refresh', library }));
    const check = button('Check bibliography', () => {
      void showBibliographyCheck(mode === 'bibtex' ? raw.value : base ?? '');
    });
    const removeCaption = button('Remove source caption', () => finish({ kind: 'remove-caption', library }));
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'primary';
    submit.textContent = options.caption ? 'Save source caption' : reference ? 'Update citation' : 'Insert citation';
    const pick = button('Place on slide…', () => submitCitation(true));
    actions.append(cancel, check, bibliography, refreshCitationsButton, applyStyle, removeCaption, pick, submit);

    const form = createBibliographyForm({
      lookup: api.lookupBibliography,
      save(old, entry) {
        if (base === null || busy) return;
        try {
          void save(editBibEntry(base, old, entry), entry?.label ?? '');
        } catch (error) {
          report(error);
        }
      },
      error: (message) => { status.textContent = message; },
    });
    const tabs = document.createElement('div');
    tabs.className = 'citation-tabs';
    const citeTab = button('Cite', () => void switchMode('cite'));
    const sourcesTab = button('Sources', () => void switchMode('sources'));
    const bibtexTab = button('BibTeX', () => void switchMode('bibtex'));
    tabs.append(citeTab, sourcesTab, bibtexTab, open, fileInput);

    function finish(result: CitationChoice | null): void {
      if (writing || finished) return;
      finished = true;
      overlay.remove();
      if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
      resolve(result);
    }

    function report(error: unknown): void {
      if (!finished) status.textContent = error instanceof Error ? error.message : String(error);
    }

    function selectedAppearance(): CitationAppearance | null {
      const selected = citationStyle.safeParse(style.value);
      if (!selected.success) return null;
      if (selected.data !== 'custom') return { style: selected.data };
      const value = template.value.trim();
      return citationTemplateError(value) ? null : {
        style: 'custom', template: value, superscript: superscript.checked, link: link.checked,
      };
    }

    function selectedCitation(citeKeys: string[]): ReturnType<typeof formatCitationGroup> {
      const appearance = selectedAppearance();
      if (!appearance) return null;
      const ordered = new Set(citeKeys);
      const fields = [{ key, locator }, ...extraSources];
      for (const field of fields) if (field.key.value) ordered.add(field.key.value);
      const order = [...ordered];
      return formatCitationGroup(library, fields.map((field) => ({
        ...appearance, key: field.key.value, locator: field.locator.value.trim(),
        number: order.indexOf(field.key.value) + 1,
      })));
    }

    function fillKeys(select: HTMLSelectElement, preferred: string): void {
      select.replaceChildren(new Option('Choose a citation key', ''), ...[...library.values()]
        .map((source) => new Option(`${source.id} · ${source.title}`, source.id)));
      if (preferred && !library.has(preferred)) select.add(new Option(`${preferred} (missing)`, preferred));
      select.value = preferred;
    }

    function addSourceRow(initial?: CitationReference): void {
      const row = document.createElement('div');
      row.className = 'citation-group-row';
      const fields = { key: document.createElement('select'), locator: document.createElement('input') };
      fields.locator.type = 'text';
      fields.locator.value = initial?.locator ?? '';
      fillKeys(fields.key, initial?.key ?? '');
      extraSources.push(fields);
      const remove = button('Remove', () => {
        extraSources.splice(extraSources.indexOf(fields), 1);
        row.remove();
        refresh();
      });
      row.append(citationField('Source', fields.key), citationField('Locator', fields.locator), remove);
      moreSources.append(row);
      fields.key.addEventListener('change', refresh);
      fields.locator.addEventListener('input', refresh);
      refresh();
      if (!initial) fields.key.focus();
    }

    function refresh(): void {
      const deck = options.readDeck();
      const keys = deckCitationKeys(deck);
      const hasReferences = bibliographyExists(deck);
      const choice = selectedCitation(keys);
      const missing = keys.filter((used) => !library.has(used));
      key.disabled = busy || !library.size;
      addSource.disabled = busy || !library.size;
      for (const field of extraSources) field.key.disabled = busy || !library.size;
      citeTab.disabled = sourcesTab.disabled = bibtexTab.disabled = busy;
      open.disabled = busy || base === null;
      saveRaw.disabled = busy || base === null;
      bibliography.hidden = submit.hidden = mode !== 'cite';
      pick.hidden = mode !== 'cite' || !options.canPickPosition;
      applyStyle.hidden = mode !== 'cite';
      applyStyle.disabled = busy || !keys.length || !!missing.length || !selectedAppearance();
      refreshCitationsButton.hidden = mode !== 'cite' || !keys.length || hasReferences;
      refreshCitationsButton.disabled = busy || !!missing.length;
      check.hidden = mode === 'cite';
      check.disabled = busy || base === null;
      removeCaption.hidden = mode !== 'cite' || !options.caption || !reference;
      removeCaption.disabled = busy;
      custom.hidden = style.value !== 'custom';
      slideNumberOption.hidden = !keys.length && !hasReferences;
      referenceOptions.hidden = slideNumberOption.hidden;
      showSlideNumbers.disabled = busy;
      const referenceError = referenceTemplate.value.trim() ? citationTemplateError(referenceTemplate.value) : null;
      referenceHint.textContent = referenceError ?? 'Use citation fields and [[optional text]]. Reference numbers follow first use.';
      bibliography.textContent = hasReferences ? 'Update references' : 'Insert references';
      bibliography.disabled = busy || (!keys.length && !hasReferences) || !!missing.length || !!referenceError;
      submit.disabled = busy || !choice;
      pick.disabled = submit.disabled;
      cancel.disabled = writing;
      preview.textContent = (!custom.hidden && citationTemplateError(template.value))
        || choice?.text || '';
    }

    function populate(preferred: string): void {
      fillKeys(key, preferred);
      for (const field of extraSources) fillKeys(field.key, field.key.value);
      const missing = deckCitationKeys(options.readDeck()).filter((used) => !library.has(used));
      status.textContent = library.size
        ? `${BIBLIOGRAPHY_FILE} · ${library.size} sources`
        : 'Add a source, paste BibTeX, or import a bibliography.';
      if (missing.length) status.textContent += ` Missing sources: ${missing.join(', ')}.`;
      refresh();
    }

    function showMode(next: typeof mode): void {
      mode = next;
      citePanel.hidden = next !== 'cite';
      form.element.hidden = next !== 'sources';
      rawPanel.hidden = next !== 'bibtex';
      for (const [tab, active] of [[citeTab, next === 'cite'], [sourcesTab, next === 'sources'], [bibtexTab, next === 'bibtex']] as const) {
        tab.setAttribute('aria-pressed', String(active));
      }
      refresh();
    }

    async function switchMode(next: typeof mode): Promise<void> {
      if (busy) return;
      if (next === 'sources') {
        try {
          form.show(await readBibEntries(base ?? ''), key.value);
        } catch (error) {
          report(error);
          showMode('bibtex');
          return;
        }
      }
      if (!finished) showMode(next);
    }

    async function save(text: string, preferred = key.value || reference?.key || ''): Promise<void> {
      if (busy || base === null || !options.sameDeck()) return;
      busy = writing = true;
      refresh();
      const operation = progress.begin(`Saving ${BIBLIOGRAPHY_FILE}…`);
      try {
        const next = await parseCitationLibrary(text, BIBLIOGRAPHY_FILE);
        const entries = mode === 'sources' ? await readBibEntries(text) : null;
        if (!options.sameDeck()) return;
        if (!await api.saveBibliography(base, text)) {
          // Retain the unsaved draft so it can be copied and reconciled with the new file.
          raw.value = text;
          showMode('bibtex');
          throw new Error('The bibliography changed on disk. Copy your BibTeX draft, reopen Citation, and merge your changes.');
        }
        base = text;
        raw.value = text;
        library = next;
        options.onSave(library);
        if (entries) form.show(entries, preferred);
        populate(preferred);
      } catch (error) {
        report(error);
      } finally {
        operation.finish();
        busy = writing = false;
        if (!finished) refresh();
      }
    }

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file || busy || base === null) return;
      busy = true;
      refresh();
      const operation = progress.begin(`Reading ${file.name}…`);
      try {
        const incoming = await bibliographyImport(await file.text(), file.name);
        if (finished) return;
        const text = [base.trimEnd(), incoming.trim()].filter(Boolean).join('\n\n') + '\n';
        raw.value = text;
        raw.value = text;
        busy = false;
        showMode('bibtex');
        await save(text);
        if (base === text) showMode('cite');
      } catch (error) {
        report(error);
      } finally {
        operation.finish();
        busy = false;
        if (!finished) refresh();
      }
    });
    key.addEventListener('change', refresh);
    style.addEventListener('change', refresh);
    template.addEventListener('input', refresh);
    referenceTemplate.addEventListener('input', refresh);
    superscript.addEventListener('change', refresh);
    link.addEventListener('change', refresh);
    locator.addEventListener('input', refresh);
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) finish(null);
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(null);
      }
      event.stopPropagation();
    });
    function submitCitation(pickPosition: boolean): void {
      const choice = selectedCitation(deckCitationKeys(options.readDeck()));
      if (mode === 'cite' && !busy && choice) {
        const side = captionSide.value;
        finish({
          kind: 'citation', markup: choice.html, library, pickPosition,
          captionSide: side === 'above' || side === 'overlay' ? side : undefined,
        });
      }
    }
    dialog.addEventListener('submit', (event) => {
      event.preventDefault();
      submitCitation(false);
    });

    dialog.append(title, tabs, status, citePanel, form.element, rawPanel, actions);
    for (const item of options.references.slice(1)) addSourceRow(item);
    overlay.append(dialog);
    document.body.append(overlay);
    showMode('cite');
    open.focus();
    busy = true;
    refresh();
    const opening = progress.begin(`Opening ${BIBLIOGRAPHY_FILE}…`);
    void api.loadBibliography().then(async (text) => {
      if (finished || !options.sameDeck()) return;
      base = text;
      raw.value = text;
      try {
        library = await parseCitationLibrary(text, BIBLIOGRAPHY_FILE);
        if (!finished) populate(reference?.key ?? '');
      } catch (error) {
        if (!finished) showMode('bibtex');
        report(error);
      }
    }).catch(report).finally(() => {
      opening.finish();
      busy = false;
      if (!finished) {
        refresh();
        if (dialog.contains(document.activeElement) || document.activeElement === document.body) {
          (mode === 'bibtex' ? raw : library.size ? key : open).focus();
        }
      }
    });
  });
}
