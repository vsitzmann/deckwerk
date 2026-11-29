interface VariantOption {
  id: string;
  name: string;
}

export interface VariantExportOptions {
  options: VariantOption[];
  activeId: string;
}

/** Optional section shared by the PDF and web export dialogs. */
export function variantExportFields(config: VariantExportOptions | undefined, submit: HTMLButtonElement): {
  element: HTMLElement;
  selected: () => string[];
} {
  const element = document.createElement('div');
  if (!config || config.options.length < 2) return { element, selected: () => [] };

  const { options, activeId } = config;
  element.className = 'variant-export-fields';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Variants to export');
  const heading = document.createElement('div');
  heading.textContent = 'Variants to export';
  element.append(heading);

  const inputs = options.map((option) => {
    const label = document.createElement('label');
    label.className = 'field-check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'variants';
    input.value = option.id;
    input.checked = option.id === activeId;
    const text = document.createElement('span');
    text.textContent = option.name;
    label.append(input, text);
    element.append(label);
    return input;
  });
  // Start with the current variant when it is among the chosen ones.
  const selected = (): string[] => inputs
    .filter((input) => input.checked)
    .map((input) => input.value)
    .sort((a, b) => Number(b === activeId) - Number(a === activeId));
  element.addEventListener('change', () => { submit.disabled = selected().length === 0; });
  return { element, selected };
}
