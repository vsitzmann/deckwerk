import { DATE_FORMATS, emptyDeck, type DateFormat, type Deck, type Slide, type SlideElement } from '@shared/deck.js';
import { defaultLayoutMasters, detachSlideLayout, isBuiltinLayout, layoutChoices, syncDeckWithLayoutMasters } from '@shared/layoutMasters.js';
import { formatTemplateDate, hasTemplateFields, slideWithTemplateFields, VARIABLE_NAME } from '@shared/templateFields.js';
import { makeId } from '@shared/geometry.js';
import { showConfirmDialog } from './confirmDialog.js';
import { createToolbarPicker, type ToolbarPickerEntry } from './exportPicker.js';
import { ROLE_TYPE_SCALE_PROPERTIES, deckTheme, themeCss, type ThemePreset } from '@shared/themes.js';
import { renderSlide } from '../player/render.js';
import {
  applyThemeInline,
  previewSlide,
  sizeLayoutPreview,
  revealPlaceholders,
} from './layoutPreview.js';
import { EditorCanvas } from './canvas.js';
import { createShapeInsertPicker, insertText } from './elementCreation.js';
import { Inspector } from './inspector.js';
import { barButton, wireCanvasInspector } from './shellWiring.js';
import { EditorStore } from './store.js';

export interface DesignWorkspaceDeps {
  canvasHost: HTMLElement;
  store: EditorStore;
  save: () => Promise<void> | void;
  setStatusMessage: (text: string) => void;
}

/**
 * Read-only theme preview and the editor for built-in and custom layouts.
 * Previewing owns no deck state: it renders clones under a temporary stylesheet.
 */
export class DesignWorkspace {
  private deps: DesignWorkspaceDeps;
  private preview: HTMLElement;
  private previewGrid: HTMLElement;
  private previewStyle: HTMLStyleElement;
  private theme: ThemePreset | null = null;
  private editingOverlay: HTMLElement | null = null;
  private closeLayoutEditor: ((save: boolean) => void) | null = null;
  private previewObservers: ResizeObserver[] = [];
  private layoutSummaryObserver: ResizeObserver | null = null;

  constructor(deps: DesignWorkspaceDeps) {
    this.deps = deps;
    this.preview = document.createElement('section');
    this.preview.className = 'design-preview-workspace';
    this.preview.hidden = true;
    const header = document.createElement('header');
    const copy = document.createElement('div');
    const eyebrow = document.createElement('span');
    eyebrow.textContent = 'Design preview';
    const title = document.createElement('h2');
    title.textContent = 'Theme × layouts';
    const note = document.createElement('p');
    note.textContent = 'Theme choices preview here without changing slide content.';
    copy.append(eyebrow, title, note);
    const edit = barButton('Edit layouts…', () => this.openLayoutEditor(
      this.deps.store.slide?.layout ?? 'freeform',
    ));
    header.append(copy, edit);
    this.previewGrid = document.createElement('div');
    this.previewGrid.className = 'design-preview-grid';
    this.preview.append(header, this.previewGrid);
    this.deps.canvasHost.appendChild(this.preview);

    this.previewStyle = document.createElement('style');
    this.previewStyle.dataset.designThemePreview = 'true';
    document.head.appendChild(this.previewStyle);
  }

  openImportedSettings(): void {
    if (hasTemplateFields(this.deps.store.get().deck)) void this.openVariables();
  }

  async openVariables(): Promise<void> {
    const { store, save } = this.deps;
    const initial = store.get();
    const current = initial.deck;
    const settings = await editVariables(current);
    if (!settings || store.get().dir !== initial.dir) return;
    const names = new Set([...Object.keys(current.templateVariables), ...Object.keys(settings.templateVariables)]);
    store.commit((deck) => {
      if (current.dateFormat !== settings.dateFormat) deck.dateFormat = settings.dateFormat;
      if (current.firstSlideNumber !== settings.firstSlideNumber) deck.firstSlideNumber = settings.firstSlideNumber;
      for (const name of names) {
        if (current.templateVariables[name] === settings.templateVariables[name]) continue;
        if (Object.hasOwn(settings.templateVariables, name)) deck.templateVariables[name] = settings.templateVariables[name];
        else delete deck.templateVariables[name];
      }
    }, { label: 'Edit template variables' });
    await save();
  }

  show(theme: ThemePreset | null): void {
    this.theme = theme;
    this.preview.hidden = false;
    this.deps.canvasHost.classList.add('design-preview-active');
    this.render();
  }

  hide(): void {
    if (this.editingOverlay) return;
    this.preview.hidden = true;
    this.deps.canvasHost.classList.remove('design-preview-active');
    this.previewStyle.textContent = '';
  }

  /** Leave the foremost design mode. Layout edits are cancelled on Escape. */
  escape(): 'layout' | 'theme' | null {
    if (this.closeLayoutEditor) {
      this.closeLayoutEditor(false);
      return 'layout';
    }
    if (this.preview.hidden) return null;
    this.hide();
    return 'theme';
  }

  setTheme(theme: ThemePreset | null): void {
    this.theme = theme;
    if (!this.preview.hidden || this.editingOverlay) this.render();
  }

  /**
   * The theme the master surfaces render under.
   *
   * The layout editor opens from places that never went through a preview
   * session — the sidebar summary, the inspector — so fall back to the deck's
   * chosen theme rather than showing masters in a voice the deck is not using.
   */
  private effectiveTheme(): ThemePreset | null {
    return this.theme ?? deckTheme(this.deps.store.get().deck);
  }

  /** The compact Title + Body master shown in the sidebar's Layouts section. */
  createLayoutSummary(theme: ThemePreset | null, onActivate: () => void): HTMLElement {
    this.layoutSummaryObserver?.disconnect();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-layout-summary';
    button.setAttribute('aria-label', 'Edit Title + Body layout');
    const frame = document.createElement('span');
    frame.className = 'design-preview-frame';
    const canvas = this.deps.store.get().deck.canvas;
    sizeLayoutPreview(frame, canvas);
    const master = this.deps.store.get().deck.layoutMasters?.standard ?? defaultLayoutMasters().standard;
    const slide = previewSlide('standard', master);
    slide.elements = slide.elements.filter((element) => element.id !== 'preview-standard-caption');
    const active = theme ?? deckTheme(this.deps.store.get().deck);
    if (active) applyThemeInline(slide, active);
    frame.appendChild(renderSlide(slide, {
      resolveSrc: (src) => window.api.assetUrl(src),
      mediaPreload: 'metadata',
    }));
    const label = document.createElement('span');
    label.className = 'theme-layout-summary-label';
    label.innerHTML = '<strong>Title + Body</strong><small>Edit layout…</small>';
    button.append(frame, label);
    button.addEventListener('click', onActivate);
    const observer = new ResizeObserver(([entry]) => {
      frame.style.setProperty('--design-preview-scale', String(entry.contentRect.width / canvas.w));
    });
    observer.observe(frame);
    this.layoutSummaryObserver = observer;
    return button;
  }

  private render(): void {
    const theme = this.effectiveTheme();
    this.previewStyle.textContent = theme ? themeCss(theme) : '';
    if (this.preview.hidden) return;
    this.previewObservers.forEach((observer) => observer.disconnect());
    this.previewObservers = [];
    this.previewGrid.replaceChildren();
    const deck = this.deps.store.get().deck;
    const { canvas } = deck;
    const masters = deck.layoutMasters ?? defaultLayoutMasters();
    for (const [layout, name] of layoutChoices(masters)) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `design-preview-item design-preview-${layout}`;
      item.setAttribute('aria-label', `Edit ${name} layout`);
      const frame = document.createElement('span');
      frame.className = 'design-preview-frame';
      sizeLayoutPreview(frame, canvas);
      const slide = previewSlide(layout, masters[layout]);
      frame.appendChild(renderSlide(slideWithTemplateFields({ ...deck, slides: [slide] }, slide), {
        resolveSrc: (src) => window.api.assetUrl(src),
        mediaPreload: 'metadata',
      }));
      const observer = new ResizeObserver(([entry]) => {
        frame.style.setProperty('--design-preview-scale', String(entry.contentRect.width / canvas.w));
      });
      observer.observe(frame);
      this.previewObservers.push(observer);
      const label = document.createElement('span');
      label.className = 'design-preview-label';
      const placeholders = masters[layout].elements.filter((element) => (
        element.type === 'text' && element.layoutPlaceholder
      )).length;
      const nameNode = document.createElement('strong');
      nameNode.textContent = name;
      const count = document.createElement('small');
      count.textContent = `${placeholders} placeholder${placeholders === 1 ? '' : 's'}`;
      label.append(nameNode, count);
      item.append(frame, label);
      item.addEventListener('click', () => this.openLayoutEditor(layout));
      this.previewGrid.appendChild(item);
    }
  }

  /**
   * Show `slide` on the canvas in place of the real one, or clear the preview.
   *
   * Hover previews from the Props layout picker and the Design tab's Apply
   * render a dry-run clone inside the scaled stage, over the live slide and
   * under the selection overlay, so the author sees the result at the real
   * size without anything being committed. A banner names what is shown.
   */
  previewSlideOnCanvas(slide: Slide | null, label = ''): void {
    const stage = this.deps.canvasHost.querySelector<HTMLElement>(':scope > .stage');
    const existing = this.deps.canvasHost.querySelector<HTMLElement>('.design-slide-preview');
    const banner = this.deps.canvasHost.querySelector<HTMLElement>('.design-slide-preview-banner');
    existing?.remove();
    banner?.remove();
    this.deps.canvasHost.classList.toggle('design-slide-previewing', Boolean(slide));
    if (!slide || !stage) return;
    const layer = document.createElement('div');
    layer.className = 'design-slide-preview';
    const clone = structuredClone(slide);
    layer.appendChild(renderSlide(slideWithTemplateFields(this.deps.store.get().deck, clone), {
      resolveSrc: (src) => window.api.assetUrl(src),
      mediaPreload: 'metadata',
    }));
    stage.appendChild(layer);
    const note = document.createElement('div');
    note.className = 'design-slide-preview-banner';
    note.textContent = label ? `Preview · ${label}` : 'Preview';
    this.deps.canvasHost.appendChild(note);
  }

  /**
   * Preview a theme draft: theme.css for `theme` is laid over the editor so
   * every box that follows the stylesheet shows the draft. Boxes carrying
   * their own values stay put, which is exactly what Done would do to them.
   */
  previewThemeDraft(theme: ThemePreset | null): void {
    this.previewStyle.textContent = theme ? themeCss(theme) : '';
    this.deps.canvasHost.classList.toggle('design-theme-previewing', Boolean(theme));
  }

  openLayoutEditor(initialLayout: string): void {
    if (this.editingOverlay) return;
    const sourceDeck = this.deps.store.get().deck;
    const masters = structuredClone(sourceDeck.layoutMasters ?? defaultLayoutMasters());
    const masterDeck = masterEditingDeck(sourceDeck, masters);
    const masterStore = new EditorStore(masterDeck);
    masterStore.selectSlide(Math.max(0, masterDeck.slides.findIndex(({ id }) => id === initialLayout)));

    const overlay = document.createElement('div');
    overlay.className = 'layout-editor-overlay';
    const top = document.createElement('header');
    top.className = 'layout-editor-header';
    const heading = document.createElement('div');
    const kicker = document.createElement('span');
    kicker.textContent = 'Design';
    const title = document.createElement('strong');
    title.textContent = 'Editing layouts';
    heading.append(kicker, title);
    const tools = document.createElement('div');
    tools.className = 'layout-editor-tools';
    const insertTemplateText = (text: string, placeholder?: string): void => {
      const element = insertText(masterStore, {
        html: text, layoutPlaceholder: placeholder, autoSize: !placeholder,
        class: placeholder ? ['placeholder'] : [],
      });
      if (!placeholder) masterCanvas.beginTextEdit(element.id);
    };
    const fields: ToolbarPickerEntry[] = [];
    const fieldPicker = createToolbarPicker('Field', fields);
    const updateFields = (variables: Deck['templateVariables']): void => {
      fields.splice(0, fields.length, ...[
        ['Slide number', '{{slideNumber}}'],
        ['Date', '{{date}}'],
        ['Section', '{{section}}'],
        ...Object.keys(variables).map((name) => [name, `{{var:${name}}}`]),
      ].map(([label, token]) => ({ label, action: () => insertTemplateText(token) })));
    };
    updateFields(masterDeck.templateVariables);
    tools.append(
      barButton('Text', () => masterCanvas.beginTextEdit(insertText(masterStore).id)),
      barButton('Placeholder', () => insertTemplateText('Placeholder text', makeId('slot'))),
      fieldPicker,
      barButton('Variables…', async () => {
        const settings = await editVariables(masterStore.get().deck);
        if (settings && this.editingOverlay === overlay) {
          masterStore.commit((deck) => { Object.assign(deck, settings); });
          updateFields(settings.templateVariables);
        }
      }),
      createShapeInsertPicker(masterStore, { drawPath: () => masterCanvas.startPen() }),
      barButton('Duplicate', () => duplicateUnlocked(masterStore)),
      barButton('Delete', () => deleteUnlocked(masterStore)),
    );
    const actions = document.createElement('div');
    actions.className = 'layout-editor-actions';
    actions.append(
      barButton('Cancel', () => close(false)),
      barButton('Done', () => close(true), 'primary'),
    );
    top.append(heading, tools, actions);

    const body = document.createElement('div');
    body.className = 'layout-editor-body';
    const rail = document.createElement('aside');
    rail.className = 'layout-editor-rail';
    const canvasHost = document.createElement('main');
    canvasHost.className = 'layout-editor-canvas';
    const inspectorHost = document.createElement('aside');
    inspectorHost.className = 'layout-editor-inspector';
    body.append(rail, canvasHost, inspectorHost);
    overlay.append(top, body);
    document.body.appendChild(overlay);
    this.editingOverlay = overlay;
    const overlayTheme = this.effectiveTheme();
    this.previewStyle.textContent = overlayTheme ? themeCss(overlayTheme) : '';

    const masterCanvas = new EditorCanvas(canvasHost, masterStore, true);
    const masterInspector = new Inspector(inspectorHost, masterStore);
    masterInspector.editsLayoutMasters = true;
    wireCanvasInspector(masterCanvas, masterInspector);

    const renderRail = (): void => {
      const state = masterStore.get();
      rail.replaceChildren();
      rail.append(createToolbarPicker('Add layout', [
        { label: 'Blank layout', action: () => addLayout(masterStore, false) },
        { label: 'Duplicate current layout', action: () => addLayout(masterStore, true) },
      ]));
      const options = document.createElement('div');
      options.className = 'layout-editor-rail-options';
      rail.append(options);
      for (const [index, layout] of state.deck.slides.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-current', String(state.slideIndex === index));
        button.className = `layout-editor-rail-item${state.slideIndex === index ? ' active' : ''}`;
        const thumb = document.createElement('span');
        thumb.className = 'layout-editor-rail-thumb';
        sizeLayoutPreview(thumb, state.deck.canvas);
        const railSlide = structuredClone(layout);
        revealPlaceholders(railSlide.elements);
        thumb.appendChild(renderSlide(railSlide, {
          resolveSrc: (src) => window.api.assetUrl(src),
          mediaPreload: 'metadata',
        }));
        const label = document.createElement('span');
        label.textContent = layout.name;
        button.append(thumb, label);
        button.addEventListener('click', () => masterStore.selectSlide(index));
        rail.appendChild(button);
      }
      const active = masterStore.slide;
      if (!active) return;
      if (!isBuiltinLayout(active.id)) {
        const name = textInput('Layout name', active.name);
        name.input.addEventListener('change', () => {
          const next = name.input.value.trim();
          if (next) masterStore.commit((deck) => {
            const layout = deck.slides.find(({ id }) => id === active.id);
            if (layout) layout.name = next;
          });
          else name.input.value = active.name;
        });
        options.append(name.field);
      }
      const sectionField = document.createElement('label');
      sectionField.className = 'field field-check';
      const sectionToggle = document.createElement('input');
      sectionToggle.type = 'checkbox';
      sectionToggle.checked = active.sectionStart !== undefined;
      sectionToggle.addEventListener('change', () => {
        masterStore.commit((deck) => {
          const layout = deck.slides.find(({ id }) => id === active.id);
          if (layout) layout.sectionStart = sectionToggle.checked ? '' : undefined;
        });
      });
      const sectionLabel = document.createElement('span');
      sectionLabel.textContent = 'Start section from slide title';
      sectionField.append(sectionToggle, sectionLabel);
      options.append(sectionField);
      if (!isBuiltinLayout(active.id)) {
        options.append(barButton('Delete layout…', async () => {
          const confirmed = await showConfirmDialog({
            title: 'Delete layout',
            description: `Slides using “${active.name}” will keep their objects and switch to Freeform.`,
            confirmLabel: 'Delete layout',
            destructive: true,
          });
          if (!confirmed || this.editingOverlay !== overlay) return;
          masterStore.commit((deck) => { deck.slides = deck.slides.filter(({ id }) => id !== active.id); });
          masterStore.selectSlide(0);
        }));
      }
    };
    masterStore.subscribe(renderRail);
    renderRail();

    const close = (save: boolean): void => {
      masterCanvas.endTextEditing(save);
      if (save) {
        if (document.activeElement instanceof HTMLElement && overlay.contains(document.activeElement)) {
          document.activeElement.blur();
        }
        const draft = masterStore.get().deck;
        const edited = mastersFromEditingDeck(draft);
        const changed = new Set([...Object.keys(masters), ...Object.keys(edited)]
          .filter((id) => JSON.stringify(masters[id]) !== JSON.stringify(edited[id])));
        const variables = new Set([...Object.keys(sourceDeck.templateVariables), ...Object.keys(draft.templateVariables)]
          .filter((name) => sourceDeck.templateVariables[name] !== draft.templateVariables[name]));
        const numberChanged = sourceDeck.firstSlideNumber !== draft.firstSlideNumber;
        const dateChanged = sourceDeck.dateFormat !== draft.dateFormat;
        if (changed.size || variables.size || numberChanged || dateChanged) {
          this.deps.store.commit((deck) => {
            if (changed.size) deck.layoutMasters ??= defaultLayoutMasters();
            for (const id of changed) {
              if (Object.hasOwn(edited, id)) deck.layoutMasters![id] = edited[id];
              else {
                delete deck.layoutMasters![id];
                for (const slide of deck.slides.filter((candidate) => candidate.layout === id)) {
                  detachSlideLayout(slide);
                }
              }
            }
            syncDeckWithLayoutMasters(deck, changed, masters);
            if (dateChanged) deck.dateFormat = draft.dateFormat;
            if (numberChanged) deck.firstSlideNumber = draft.firstSlideNumber;
            for (const name of variables) {
              if (Object.hasOwn(draft.templateVariables, name)) deck.templateVariables[name] = draft.templateVariables[name];
              else delete deck.templateVariables[name];
            }
          }, { label: 'Edit layouts and variables' });
          void this.deps.save();
          this.deps.setStatusMessage('Updated layouts and variables.');
        }
      }
      overlay.remove();
      this.editingOverlay = null;
      this.closeLayoutEditor = null;
      if (!this.preview.hidden) this.render();
      else this.previewStyle.textContent = '';
    };
    this.closeLayoutEditor = close;
  }
}

function masterEditingDeck(source: Deck, masters: NonNullable<Deck['layoutMasters']>): Deck {
  const deck = emptyDeck('Layout masters');
  deck.canvas = structuredClone(source.canvas);
  // The masters are edited under the deck's own theme, so the editing deck has
  // to answer "which theme is this deck wearing" the same way the deck does --
  // `deckTheme` reads the chosen preset out of `themeSelection`, and the
  // inspector's type defaults come from there.
  deck.themePreset = source.themePreset;
  deck.themeStyle = source.themeStyle ? structuredClone(source.themeStyle) : null;
  deck.themeSelection = source.themeSelection ? structuredClone(source.themeSelection) : null;
  deck.customThemes = structuredClone(source.customThemes ?? []);
  deck.templateVariables = structuredClone(source.templateVariables);
  deck.firstSlideNumber = source.firstSlideNumber;
  deck.dateFormat = source.dateFormat;
  deck.slides = layoutChoices(masters).map(([layout, name]) => ({
    id: layout,
    name,
    background: structuredClone(masters[layout].background),
    notes: '',
    ...(masters[layout].startsSection ? { sectionStart: '' } : {}),
    elements: structuredClone(masters[layout].elements),
    timeline: [],
  }));
  return deck;
}

function mastersFromEditingDeck(deck: Deck): NonNullable<Deck['layoutMasters']> {
  const result = defaultLayoutMasters();
  for (const slide of deck.slides) {
    const elements = structuredClone(slide.elements);
    for (const element of elements) {
      delete element.layoutMasterId;
      element.class = element.class.filter((name) => name !== 'layout-master-element');
      if (element.type !== 'text' || !element.layoutPlaceholder) continue;
      if (isBuiltinLayout(slide.id) && (element.layoutPlaceholder === 'title' || element.layoutPlaceholder === 'body')) {
        for (const property of ROLE_TYPE_SCALE_PROPERTIES) {
          delete element.style[property];
          if (element.contentStyle) delete element.contentStyle[property];
        }
      }
    }
    result[slide.id] = {
      ...(isBuiltinLayout(slide.id) ? {} : { name: slide.name }),
      ...(slide.sectionStart === undefined ? {} : { startsSection: true }),
      background: structuredClone(slide.background),
      elements,
    };
  }
  return result;
}

function addLayout(store: EditorStore, duplicate: boolean): void {
  const source = store.slide;
  if (!source) return;
  const layout: Slide = duplicate ? structuredClone(source) : {
    id: '', name: '', background: { color: null, image: null }, notes: '', elements: [], timeline: [],
  };
  layout.id = makeId('layout');
  layout.name = duplicate ? `${source.name} copy` : 'New layout';
  store.commit((deck) => { deck.slides.push(layout); });
  store.selectSlide(store.get().deck.slides.length - 1);
}

function textInput(label: string, value: string): { field: HTMLLabelElement; input: HTMLInputElement } {
  const field = document.createElement('label');
  field.className = 'field';
  const caption = document.createElement('span');
  caption.textContent = label;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value;
  field.append(caption, input);
  return { field, input };
}

type VariableSettings = Pick<Deck, 'firstSlideNumber' | 'templateVariables' | 'dateFormat'>;

async function editVariables(existing: VariableSettings): Promise<VariableSettings | null> {
  const body = document.createElement('div');
  const numbering = textInput('First slide number', String(existing.firstSlideNumber));
  numbering.input.type = 'number';
  numbering.input.required = true;
  const dateField = document.createElement('label');
  dateField.className = 'field';
  const dateLabel = document.createElement('span');
  dateLabel.textContent = 'Date format';
  const dateSelect = document.createElement('select');
  const sample = new Date(2026, 10, 23);
  const labels = { iso: 'ISO', dmy: 'Day.Month.Year', short: 'Short', medium: 'Medium', long: 'Long', full: 'Full' };
  for (const format of DATE_FORMATS) {
    const option = document.createElement('option');
    option.value = format;
    option.textContent = `${labels[format]} · ${formatTemplateDate(sample, format)}`;
    dateSelect.append(option);
  }
  dateSelect.value = existing.dateFormat;
  dateField.append(dateLabel, dateSelect);
  const rows = document.createElement('div');
  const entries = new Map<HTMLElement, { name: HTMLInputElement; value: HTMLInputElement }>();
  const add = (key = '', value = ''): void => {
    const row = document.createElement('div');
    row.className = 'template-variable-row';
    const nameField = textInput('Variable name', key);
    const valueField = textInput('Value', value);
    const remove = barButton('Remove', () => {
      entries.delete(row);
      row.remove();
    });
    row.append(nameField.field, valueField.field, remove);
    entries.set(row, { name: nameField.input, value: valueField.input });
    rows.append(row);
    if (!key) nameField.input.focus();
  };
  for (const [name, value] of Object.entries(existing.templateVariables)) add(name, value);
  body.append(dateField, numbering.field, rows, barButton('Add variable', () => add()));
  if (!entries.size) add();
  let result: VariableSettings | null = null;
  const pending = showConfirmDialog({
    title: 'Template settings',
    description: 'Insert a variable with the Field menu or type {{var:name}} into a text box.',
    confirmLabel: 'Save variables',
    body,
    validate: () => {
      if (!numbering.input.reportValidity()) return false;
      const values = new Map<string, string>();
      for (const { name, value } of entries.values()) {
        const key = name.value.trim();
        if (!key && !value.value) continue;
        const error = !VARIABLE_NAME.test(key) ? 'Start with a letter. Use letters, digits, dots, hyphens or underscores.'
          : values.has(key) ? 'A variable with this name already exists.' : '';
        name.setCustomValidity(error);
        if (!name.reportValidity()) return false;
        values.set(key, value.value);
      }
      result = {
        dateFormat: dateSelect.value as DateFormat,
        firstSlideNumber: numbering.input.valueAsNumber,
        templateVariables: Object.fromEntries(values),
      };
      return true;
    },
  });
  const missing = [...entries.values()].find(({ name, value }) => name.value && !value.value);
  missing?.value.focus();
  const saved = await pending;
  return saved ? result : null;
}

function unlockedSelection(store: EditorStore): SlideElement[] {
  return store.selectedElements().filter((element) => !(
    isBuiltinLayout(store.slide?.id ?? '')
    && element.type === 'text'
    && (element.layoutPlaceholder === 'title' || element.layoutPlaceholder === 'body')
  ));
}

function deleteUnlocked(store: EditorStore): void {
  const ids = new Set(unlockedSelection(store).map((element) => element.id));
  if (ids.size === 0) return;
  store.commit((deck) => {
    const slide = deck.slides[store.get().slideIndex];
    slide.elements = slide.elements.filter((element) => !ids.has(element.id));
  }, { label: ids.size === 1 ? 'Delete master object' : 'Delete master objects' });
  store.clearSelection();
}

function duplicateUnlocked(store: EditorStore): void {
  const allowed = unlockedSelection(store).map((element) => element.id);
  if (allowed.length === 0) return;
  store.select(allowed);
  store.duplicateSelection();
  store.updateSelected((element) => {
    if (element.type === 'text' && element.layoutPlaceholder) {
      element.layoutPlaceholder = makeId('slot');
    }
  });
}
