import { isPdfImageQuality, type PdfImageQuality } from '@shared/pdfImageQuality.js';

export interface PdfExportChoice {
  includeEachBuildStage: boolean;
  /** Present only where the dialog offered it (the desktop app). */
  imageQuality?: PdfImageQuality;
}

export interface PdfExportDialogOptions {
  /**
   * Offer the picture size. The desktop app shrinks pictures in its print
   * window; the browser client prints through the browser and cannot yet.
   */
  imageQuality?: boolean;
}

const QUALITIES: Array<{ value: PdfImageQuality; label: string; detail: string }> = [
  {
    value: 'original',
    label: 'Original — pictures as they are',
    detail: 'Every picture goes in at its full size. A phone photo can add over 15 MB to its page.',
  },
  {
    value: 'balanced',
    label: 'Balanced — sharp in print',
    detail: 'Pictures are re-encoded as JPEG at twice their size on the page, up to 2560 px: about 300 dpi '
      + 'on A4. The deck itself is not changed.',
  },
  {
    value: 'compact',
    label: 'Compact — smallest file',
    detail: 'Pictures at 1.25 times their size on the page, up to 1600 px. Right for screens and email, '
      + 'slightly softer in print.',
  },
];

const STORAGE_KEY = 'deckwerk.pdfExport.imageQuality';

/** Ask for the PDF-specific options without leaving the editor's UI. */
export function showPdfExportDialog(options: PdfExportDialogOptions = {}): Promise<PdfExportChoice | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'workflow-overlay';

    const dialog = document.createElement('section');
    dialog.className = 'workflow-dialog pdf-export-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'pdf-export-title');

    const title = document.createElement('h2');
    title.id = 'pdf-export-title';
    title.textContent = 'Export PDF';

    let select: HTMLSelectElement | null = null;
    const quality: HTMLElement[] = [];
    if (options.imageQuality) {
      const field = document.createElement('label');
      field.className = 'field web-export-quality pdf-export-quality';
      const caption = document.createElement('span');
      caption.textContent = 'Image quality';
      select = document.createElement('select');
      for (const option of QUALITIES) {
        const node = document.createElement('option');
        node.value = option.value;
        node.textContent = option.label;
        select.appendChild(node);
      }
      select.value = rememberedQuality();
      field.append(caption, select);

      const detail = document.createElement('p');
      detail.className = 'web-export-detail';
      const describe = (): void => {
        detail.textContent = QUALITIES.find((q) => q.value === select!.value)?.detail ?? '';
      };
      describe();
      select.addEventListener('change', describe);
      quality.push(field, detail);
    }

    const option = document.createElement('label');
    option.className = 'field-check pdf-export-builds';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const optionText = document.createElement('span');
    optionText.textContent = 'Include each stage of builds';
    option.append(checkbox, optionText);

    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'primary';
    submit.textContent = 'Export';
    actions.append(cancel, submit);

    let finished = false;
    const finish = (choice: PdfExportChoice | null): void => {
      if (finished) return;
      finished = true;
      overlay.remove();
      resolve(choice);
    };
    cancel.addEventListener('click', () => finish(null));
    submit.addEventListener('click', () => {
      const choice: PdfExportChoice = { includeEachBuildStage: checkbox.checked };
      if (select && isPdfImageQuality(select.value)) {
        choice.imageQuality = select.value;
        try {
          localStorage.setItem(STORAGE_KEY, select.value);
        } catch {
          // Storage can be unavailable; the choice simply is not remembered.
        }
      }
      finish(choice);
    });
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) finish(null);
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') finish(null);
      if (event.key === 'Enter' && select && event.target === select) submit.click();
    });

    dialog.append(title, ...quality, option, actions);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    (select ?? checkbox).focus();
  });
}

function rememberedQuality(): PdfImageQuality {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isPdfImageQuality(stored)) return stored;
  } catch {
    // Fall through to the default.
  }
  return 'original';
}
