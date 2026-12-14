import { videoBadgesMenuOption } from '../editorPreferences.js';
import { appearanceMenuSection } from '../uiTheme.js';
import { interfaceSizeMenuSection } from '../uiScale.js';
import { createToolbarPicker } from './exportPicker.js';
import { updateMenuEntries } from './updateDialog.js';
import { ASK_AGENT_LABEL, showAskAgentDialog } from './askAgentDialog.js';

const ABOUT_DIALOG_ID = 'deckwerk-about';

/**
 * The product wordmark at the leading edge of editor toolbars. It opens the
 * app menu: Search… (when the editor has a deck to search), About, Check for Updates (desktop only), Question? Ask your agent!
 * (when the host can say where its tutorial is), and the editor chrome's
 * appearance — settings that are set once rather than reached for while
 * editing, so they stay out of the toolbar.
 */
export function createDeckWerkButton(options: {
  /** The prompt for "Question? Ask your agent!"; null when there is no tutorial to point at. */
  askAgentPrompt?: () => Promise<string | null>;
  /** Where the dialog reports that the prompt was copied. */
  onStatus?: (message: string) => void;
  /** Opens the search dialog (Cmd/Ctrl+F); no entry without it. */
  onSearch?: () => void;
} = {}): HTMLElement {
  const button = document.createElement('button');
  button.className = 'brand-button';
  button.textContent = 'DeckWerk';
  button.setAttribute('aria-label', 'DeckWerk menu');
  button.title = 'DeckWerk';
  const updates = updateMenuEntries();
  const { askAgentPrompt, onStatus, onSearch } = options;
  const ask = askAgentPrompt
    ? [{
      label: ASK_AGENT_LABEL,
      action: () => void askAgentPrompt().then(async (prompt) => {
        if (!prompt) {
          onStatus?.('This installation has no tutorial for an agent to read.');
          return;
        }
        if (await showAskAgentDialog(prompt)) onStatus?.('Prompt copied: paste it into your agent, then ask your question.');
      }, (error: unknown) => onStatus?.(`Could not prepare the prompt: ${error instanceof Error ? error.message : error}`)),
    }]
    : [];
  return createToolbarPicker('DeckWerk', [
    ...(onSearch ? [{ label: 'Search…', action: onSearch }] : []),
    { label: 'About DeckWerk', action: showAboutDialog },
    ...updates,
    ...ask,
    appearanceMenuSection(),
    interfaceSizeMenuSection(),
    'separator',
    videoBadgesMenuOption(),
  ], { trigger: button });
}

/** Open the small, renderer-native About dialog. */
export function showAboutDialog(): void {
  if (document.getElementById(ABOUT_DIALOG_ID)) return;

  const previousFocus = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  const overlay = document.createElement('div');
  overlay.id = ABOUT_DIALOG_ID;
  overlay.className = 'workflow-overlay about-overlay';

  const dialog = document.createElement('section');
  dialog.className = 'workflow-dialog about-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'deckwerk-about-title');
  dialog.setAttribute('aria-describedby', 'deckwerk-about-description');

  const identity = document.createElement('div');
  identity.className = 'about-identity';
  const mark = document.createElement('div');
  mark.className = 'about-mark';
  mark.textContent = 'DW';
  mark.setAttribute('aria-hidden', 'true');
  const copy = document.createElement('div');
  const title = document.createElement('h2');
  title.id = 'deckwerk-about-title';
  title.textContent = 'DeckWerk';
  const description = document.createElement('p');
  description.id = 'deckwerk-about-description';
  description.textContent = 'Modern cross-platform slide editor by Vincent Sitzmann';
  copy.append(title, description);
  identity.append(mark, copy);
  // The desktop app knows its own version (the browser editor is whatever
  // the server is running); it is how someone confirms an update landed.
  const updates = (window as { api?: { updates?: Window['api']['updates'] } }).api?.updates;
  if (updates) {
    const version = document.createElement('p');
    version.className = 'about-version';
    copy.appendChild(version);
    void updates.state().then((state) => { version.textContent = `Version ${state.currentVersion}`; }, () => version.remove());
  }

  const actions = document.createElement('div');
  actions.className = 'workflow-actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'primary';
  close.textContent = 'Close';
  actions.appendChild(close);

  let finished = false;
  const dismiss = (): void => {
    if (finished) return;
    finished = true;
    overlay.remove();
    previousFocus?.focus();
  };
  close.addEventListener('click', dismiss);
  overlay.addEventListener('pointerdown', (event) => {
    if (event.target === overlay) dismiss();
  });
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismiss();
  });

  dialog.append(identity, actions);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  close.focus();
}
