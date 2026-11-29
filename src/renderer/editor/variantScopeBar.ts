import { BASE_VARIANT, variantsUsingSlide } from '@shared/deckVariants.js';
import { showConfirmDialog } from './confirmDialog.js';
import type { EditorStore } from './store.js';

export function mountVariantScopeBar(store: EditorStore, body: HTMLElement, finishEditing: () => void): void {
  const bar = document.createElement('section');
  bar.className = 'variant-scope-bar';
  bar.setAttribute('aria-label', 'Variant editing scope');
  const description = document.createElement('span');
  description.className = 'variant-scope-summary';
  const field = document.createElement('label');
  field.className = 'variant-scope-field';
  const caption = document.createElement('span');
  caption.textContent = 'Text edits';
  const select = document.createElement('select');
  select.className = 'panel-action-select';
  const local = new Option('This variant only', 'local');
  select.append(local, new Option('Shared text', 'shared'));
  field.append(caption, select);
  const badge = document.createElement('span');
  badge.className = 'variant-scope-local';
  const restore = document.createElement('button');
  restore.type = 'button';
  restore.textContent = 'Restore shared text';
  const detach = document.createElement('button');
  detach.type = 'button';
  detach.textContent = 'Make slide independent';
  bar.append(description, field, badge, restore, detach);
  body.before(bar);

  let targets: string[] = [];
  let selectionOnly = false;
  const update = (): void => {
    const slide = store.slide;
    const id = store.activeVariantId;
    const doc = store.document;
    const members = slide ? variantsUsingSlide(doc, slide.id) : [];
    const variant = doc.variants?.find((item) => item.id === id);
    const name = variant?.name ?? doc.baseVariantName ?? 'Base';
    const others = members.filter((item) => item.id !== id);
    const onSlide = new Set(slide?.elements.map((element) => element.id));
    const overridden = variant?.textOverrides?.filter((item) => onSlide.has(item.elementId)) ?? [];
    const selected = store.get().selection;
    selectionOnly = selected.size > 0;
    targets = overridden.filter((item) => !selectionOnly || selected.has(item.elementId)).map((item) => item.elementId);
    bar.hidden = !store.get().dir || !slide || (others.length === 0 && !overridden.length);
    if (bar.hidden) return;

    const linked = others.map((item) => item.name).join(', ');
    description.textContent = others.length ? `Layout and objects shared with ${linked}` : `${name} · Independent slide`;
    local.textContent = `${name} only`;
    field.hidden = id === BASE_VARIANT || others.length === 0;
    select.value = store.editingSharedText ? 'shared' : 'local';
    caption.textContent = store.editingSharedText ? 'Editing shared text' : 'Text edits';
    if (store.editingSharedText && others.length) {
      const selectedText = selected.size === 1 ? [...selected][0] : undefined;
      const retainsLocalText = selectedText ? (doc.variants ?? []).filter((item) =>
        members.some((member) => member.id === item.id)
        && item.textOverrides?.some((override) => override.elementId === selectedText)) : [];
      if (retainsLocalText.length) {
        description.textContent += ` · Local text stays in ${retainsLocalText.map((item) => item.name).join(', ')}`;
      } else if (id === BASE_VARIANT) {
        description.textContent += ' · Editing shared text';
      }
    }
    description.title = description.textContent;
    const localCount = overridden.length;
    const count = selectionOnly ? targets.length : localCount;
    badge.hidden = count === 0;
    badge.textContent = count === 1 ? 'Local text' : `${count} local texts`;
    badge.title = 'This text differs from the shared version.';
    restore.hidden = targets.length === 0;
    restore.textContent = targets.length > 1 ? `Restore ${targets.length} shared texts` : 'Restore shared text';
    restore.disabled = Boolean(store.editLocked);
    detach.hidden = others.length === 0;
    detach.disabled = Boolean(store.editLocked);
    detach.title = `Make layout and objects editable in ${name} only`;
  };

  select.addEventListener('change', () => {
    const shared = select.value === 'shared';
    finishEditing();
    store.setSharedTextEditing(shared);
  });
  restore.addEventListener('click', async () => {
    finishEditing();
    const elements = [...targets];
    const active = store.activeVariantId;
    const slide = store.slide?.id;
    if (!elements.length) return;
    if (!selectionOnly && elements.length > 1 && !await showConfirmDialog({
      title: 'Restore shared texts?',
      description: 'The text boxes on this slide will use the shared text again in this variant.',
      confirmLabel: 'Restore shared texts',
      returnFocus: restore,
    })) return;
    if (store.activeVariantId === active && store.slide?.id === slide) store.resetVariantText(elements);
  });
  detach.addEventListener('click', () => {
    finishEditing();
    store.detachVariantSlides(true);
  });

  store.subscribe(update);
  update();
}
