/**
 * A yes/no question in the app's own workflow-dialog chrome (the same
 * overlay, panel and buttons as the paste-theme and export dialogs), never
 * the browser's native `confirm()`.
 *
 * Return confirms and Escape cancels wherever focus is inside the dialog;
 * Return on the focused Cancel button cancels, as a button press would. The
 * confirm button starts focused. A click on the backdrop cancels. Focus goes
 * back to `returnFocus` (by default whatever had it when the dialog opened)
 * when the dialog closes either way.
 */
export interface ConfirmDialogOptions {
  title: string;
  description: string;
  confirmLabel: string;
  /** `null` leaves only the confirm button: a message to acknowledge, not a question. */
  cancelLabel?: string | null;
  /** Things the action touches, each named on its own line in a scrolling list. */
  items?: string[];
  /** Paint the confirm button as destructive (`button.danger`). */
  destructive?: boolean;
  /** More content under the description, such as release notes. */
  body?: HTMLElement;
  /** Extra class names for the dialog panel, to size or style one kind of dialog. */
  className?: string;
  returnFocus?: HTMLElement | null;
}

export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return showDialog(options).then((choice) => choice === 'confirm');
}

export interface ChoiceDialogOptions extends ConfirmDialogOptions {
  /** A second way to go ahead, between Cancel and the confirm button. */
  alternateLabel: string;
}

export type DialogChoice = 'confirm' | 'alternate' | 'cancel';

/**
 * The same dialog with two ways forward, such as "Only this one" and
 * "Everywhere". The confirm button starts focused and is what Return picks;
 * Return on the focused alternate picks it, as a button press would.
 */
export function showChoiceDialog(options: ChoiceDialogOptions): Promise<DialogChoice> {
  return showDialog(options);
}

function showDialog(options: ConfirmDialogOptions & { alternateLabel?: string }): Promise<DialogChoice> {
  return new Promise((resolve) => {
    const returnFocus = options.returnFocus
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const overlay = document.createElement('div');
    overlay.className = 'workflow-overlay';
    // Asked from inside a toolbar popover (Media's Replace…): sit at the
    // popover's level, and after it in the page, so the question is on top.
    if (document.querySelector('.panel-popover')) overlay.classList.add('over-panel-popover');

    const dialog = document.createElement('section');
    dialog.className = `workflow-dialog confirm-dialog${options.className ? ` ${options.className}` : ''}`;
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'confirm-dialog-title');
    dialog.setAttribute('aria-describedby', 'confirm-dialog-description');

    const title = document.createElement('h2');
    title.id = 'confirm-dialog-title';
    title.textContent = options.title;
    const description = document.createElement('p');
    description.id = 'confirm-dialog-description';
    description.className = 'confirm-dialog-description';
    description.textContent = options.description;

    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = options.cancelLabel ?? 'Cancel';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = options.destructive ? 'danger' : 'primary';
    confirm.textContent = options.confirmLabel;
    let alternate: HTMLButtonElement | null = null;
    if (options.alternateLabel) {
      alternate = document.createElement('button');
      alternate.type = 'button';
      alternate.textContent = options.alternateLabel;
    }
    if (options.cancelLabel !== null) actions.append(cancel);
    if (alternate) actions.append(alternate);
    actions.append(confirm);

    let finished = false;
    const finish = (choice: DialogChoice): void => {
      if (finished) return;
      finished = true;
      overlay.remove();
      if (returnFocus?.isConnected) returnFocus.focus();
      resolve(choice);
    };
    cancel.addEventListener('click', () => finish('cancel'));
    confirm.addEventListener('click', () => finish('confirm'));
    alternate?.addEventListener('click', () => finish('alternate'));
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) finish('cancel');
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish('cancel');
        return;
      }
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        finish(event.target === cancel ? 'cancel' : alternate && event.target === alternate ? 'alternate' : 'confirm');
        return;
      }
      // Nothing else typed here may reach the shortcuts behind the dialog:
      // a held Backspace must not delete again underneath it.
      if (event.key !== 'Tab') event.stopPropagation();
    });

    dialog.append(title, description);
    if (options.body) dialog.appendChild(options.body);
    if (options.items && options.items.length > 0) {
      const list = document.createElement('ul');
      list.className = 'confirm-dialog-items';
      for (const item of options.items) {
        const row = document.createElement('li');
        row.textContent = item;
        list.appendChild(row);
      }
      dialog.appendChild(list);
    }
    dialog.append(actions);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    confirm.focus();
  });
}
