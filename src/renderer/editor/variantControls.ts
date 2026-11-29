import { BASE_VARIANT, variantOptions } from '@shared/deckVariants.js';
import { showConfirmDialog } from './confirmDialog.js';
import { openVariantComparison } from './variantCompareDialog.js';
import { createToolbarPicker, type ToolbarPickerEntry } from './exportPicker.js';
import type { EditorStore } from './store.js';
import type { SlideRail } from './slideRail.js';

export function createVariantControl(store: EditorStore, finishEditing: () => void, rail: SlideRail): HTMLElement {
  const editName = async (rename: boolean): Promise<void> => {
    const id = store.activeVariantId;
    const before = variantOptions(store.document).find((variant) => variant.id === id)?.name ?? '';
    const title = rename ? 'Rename variant' : 'New variant';
    const field = document.createElement('label');
    field.className = 'field';
    const label = document.createElement('span');
    label.textContent = 'Variant name';
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 80;
    input.value = rename ? before : '';
    field.append(label, input);
    const confirmed = showConfirmDialog({
      title,
      description: rename ? 'Choose a name for this variant.'
        : 'Starts with the current slide order and text. On linked slides, text edits in the new variant stay local by default.',
      confirmLabel: rename ? 'Rename' : 'Create variant',
      body: field,
      returnFocus: control.querySelector('button'),
    });
    const button = field.closest('.workflow-dialog')!.querySelector<HTMLButtonElement>('button.primary')!;
    const validate = (): void => {
      const name = input.value.trim().toLowerCase();
      button.disabled = !name || variantOptions(store.document).some((variant) =>
        (!rename || variant.id !== id) && variant.name.toLowerCase() === name);
    };
    input.addEventListener('input', validate);
    validate();
    input.focus();
    input.select();
    if (await confirmed && !button.disabled) {
      if (rename) store.renameVariant(id, input.value.trim());
      else store.createVariant(input.value.trim());
    }
  };
  const remove = async (): Promise<void> => {
    const id = store.activeVariantId;
    const variant = store.document.variants?.find((item) => item.id === id);
    if (!variant) return;
    if (await showConfirmDialog({
      title: `Delete “${variant.name}”?`,
      description: 'This removes the variant and slides used only by it. You can undo the deletion.',
      confirmLabel: 'Delete variant',
      destructive: true,
      returnFocus: control.querySelector('button'),
    })) store.removeVariant(id);
  };

  const entries = (): ToolbarPickerEntry[] => {
    const options = variantOptions(store.document);
    const canManage = !store.editLocked;
    return [
      {
        label: 'Variants',
        options: options.map(({ id, name }) => ({
          label: name,
          action: () => {
            finishEditing();
            store.switchVariant(id);
          },
          checked: () => store.activeVariantId === id,
        })),
      },
      {
        label: 'Manage variants',
        options: [
          { label: 'Compare variants…', hidden: () => options.length < 2, action: () => {
            finishEditing();
            openVariantComparison(store, trigger);
          } },
          { label: rail.isComparing ? 'Close sidebar comparison' : 'Compare in sidebar', hidden: () => options.length < 2, action: () => {
            finishEditing();
            rail.toggleComparison(finishEditing);
          } },
          { label: 'New variant…', hidden: () => Boolean(store.editLocked), action: () => {
            finishEditing();
            void editName(false);
          } },
          { label: 'Rename current variant…', hidden: () => !canManage, action: () => void editName(true) },
          { label: 'Delete current variant…', hidden: () => !canManage || store.activeVariantId === BASE_VARIANT, action: () => void remove() },
        ].filter((item) => !item.hidden()),
      },
    ].filter((section) => section.options.length > 0);
  };
  const control = createToolbarPicker('Variants', entries, { deckOnly: true, escapeClipping: true });
  const trigger = control.querySelector('button')!;
  const label = trigger.querySelector('span')!;
  const update = (): void => {
    const deck = store.document;
    const name = variantOptions(deck).find(({ id }) => id === store.activeVariantId)?.name ?? 'Base';
    const caption = deck.variants?.length || deck.baseVariantName ? name : 'Variants';
    if (label.textContent !== caption) label.textContent = caption;
    const title = `Variants · ${name}`;
    if (trigger.title !== title) {
      trigger.title = title;
      trigger.setAttribute('aria-label', title);
    }
  };
  control.classList.add('variant-picker');
  store.subscribe(update);
  update();
  return control;
}

export async function showSlideTransfer(store: EditorStore, copy: boolean): Promise<string | null> {
  const destinations = variantOptions(store.document).filter(({ id }) => id !== store.activeVariantId);
  if (!destinations.length) return null;
  const body = document.createElement('label');
  body.className = 'field';
  const label = document.createElement('span');
  label.textContent = 'Destination variant';
  const select = document.createElement('select');
  for (const destination of destinations) {
    const option = document.createElement('option');
    option.value = destination.id;
    option.textContent = destination.name;
    select.append(option);
  }
  body.append(label, select);
  const confirm = showConfirmDialog({
    title: copy ? 'Copy to variant' : 'Share with variant',
    description: copy ? 'Append independent copies with the text shown in this variant.'
      : 'Link the selected slides in the destination. It will use the common layout, objects and text. Local text stays in its own variant.',
    confirmLabel: copy ? 'Copy slides' : 'Share slides',
    body,
  });
  select.focus();
  return await confirm ? select.value : null;
}
