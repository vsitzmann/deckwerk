import katex from 'katex';
import { compileMathPreamble, type DeckMath } from '@shared/mathPreamble.js';

/**
 * Edit the deck's maths macros as a LaTeX preamble. Shows each macro as it
 * draws and any error as you type; Save calls `onSave` with the new text.
 */
export function showMathPreambleDialog(preamble: string, onSave: (preamble: string) => void): void {
  const overlay = document.createElement('div');
  overlay.className = 'workflow-overlay';
  const dialog = document.createElement('section');
  dialog.className = 'workflow-dialog math-preamble-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Maths macros');

  const title = document.createElement('h2');
  title.textContent = 'Maths macros';
  const hint = document.createElement('p');
  hint.className = 'math-preamble-hint';
  hint.textContent = '\\newcommand, \\renewcommand, \\def and \\DeclareMathOperator definitions every equation can use.';

  const source = document.createElement('textarea');
  source.className = 'math-preamble-source';
  source.value = preamble;
  source.placeholder = '\\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}';
  source.spellcheck = false;
  source.rows = 8;
  source.setAttribute('aria-label', 'Maths preamble');

  const status = document.createElement('p');
  status.className = 'math-preamble-status';
  const preview = document.createElement('ul');
  preview.className = 'math-preamble-preview';

  const actions = document.createElement('div');
  actions.className = 'workflow-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'primary';
  save.textContent = 'Save';
  actions.append(cancel, save);

  const refresh = (): void => {
    const math = compileMathPreamble(source.value);
    status.textContent = math.error ?? `${math.defined.length} macro${math.defined.length === 1 ? '' : 's'}`;
    status.classList.toggle('math-preamble-error', Boolean(math.error));
    renderPreview(preview, math);
    save.disabled = source.value === preamble;
  };
  source.addEventListener('input', refresh);

  const close = (): void => overlay.remove();
  cancel.addEventListener('click', close);
  save.addEventListener('click', () => {
    close();
    onSave(source.value);
  });
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  dialog.append(title, hint, source, status, preview, actions);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  refresh();
  source.focus();
}

/** Each macro beside what it draws: `\norm{x}` → ‖x‖. */
function renderPreview(list: HTMLElement, math: DeckMath): void {
  list.replaceChildren();
  list.hidden = math.defined.length === 0;
  for (const { name, args } of math.defined) {
    const call = name + ['{x}', '{y}', '{z}'].slice(0, args).join('') + (args > 3 ? '{…}'.repeat(args - 3) : '');
    const item = document.createElement('li');
    const code = document.createElement('code');
    code.textContent = call;
    const drawn = document.createElement('span');
    katex.render(call, drawn, { macros: { ...math.macros } as katex.KatexOptions['macros'], throwOnError: false });
    item.append(code, drawn);
    list.appendChild(item);
  }
}
