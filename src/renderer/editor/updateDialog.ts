import type { UpdateCheckResult, UpdateMode, UpdateRelease } from '@shared/updates.js';
import { showConfirmDialog } from './confirmDialog.js';
import type { ToolbarPickerEntry } from './exportPicker.js';
import type { OperationHandle } from './operationProgress.js';

/**
 * "Check for Updates…" in the DeckWerk menu, the notice the automatic check
 * raises, and the dialogs between finding a release and restarting into it.
 * The main process checks by itself after launch and once a day (unless
 * Check Automatically is off) and does the installing (src/main/updates.ts);
 * this side decides what to show. An update is downloaded only after the
 * person says Update and installed only when they choose to restart. Only
 * the desktop app has `window.api.updates`, so the browser editor's DeckWerk
 * menu never offers any of it.
 */

export interface UpdateHost {
  /** The shared status-bar activity indicator (DelayedOperationProgress). */
  beginOperation: (message: string) => OperationHandle;
  /** A message left in the status bar once the work is done. */
  setStatus: (message: string) => void;
}

let host: UpdateHost | null = null;
/** Mirrors of the main process's state, for the menu, which asks synchronously. */
let autoCheckOn = false;
let modeKind: UpdateMode['kind'] = 'none';

type UpdatesApi = NonNullable<Window['api']['updates']>;

function updatesApi(): UpdatesApi | null {
  return (window as { api?: { updates?: UpdatesApi } }).api?.updates ?? null;
}

/** The DeckWerk menu's update entries: none outside the desktop app. */
export function updateMenuEntries(): ToolbarPickerEntry[] {
  const api = updatesApi();
  if (!api) return [];
  return [{
    label: 'Updates',
    options: [
      { label: 'Check for Updates…', action: () => void checkForUpdates() },
      {
        label: 'Check Automatically',
        action: () => {
          autoCheckOn = !autoCheckOn;
          void api.setAutoCheck(autoCheckOn).then((state) => { autoCheckOn = state.autoCheck; });
          host?.setStatus(autoCheckOn
            ? 'DeckWerk will look for updates after launch and once a day'
            : 'DeckWerk will look for updates only when you choose Check for Updates…');
        },
        checked: () => autoCheckOn,
        // A source checkout never updates, so there is nothing to automate.
        hidden: () => modeKind === 'none',
      },
    ],
  }];
}

/**
 * Hook this window up: the native app menu's item and the save-before-restart
 * request. `flush` saves everything the window holds and says whether it is
 * clean afterwards.
 */
export function installUpdates(options: UpdateHost & {
  flush: () => Promise<{ clean: boolean; deckName?: string }>;
}): void {
  const api = updatesApi();
  if (!api) return;
  host = { beginOperation: options.beginOperation, setStatus: options.setStatus };
  void api.state().then((state) => {
    autoCheckOn = state.autoCheck;
    modeKind = state.mode.kind;
  }, () => {});
  api.onAvailable((release) => showUpdateNotice(release));
  api.onMenuCheck(() => void checkForUpdates());
  api.onFlushRequest(options.flush);
}

/** The menu item: ask, and say what came back — including "nothing new". */
export async function checkForUpdates(): Promise<void> {
  const api = updatesApi();
  if (!api) return;
  const operation = host?.beginOperation('Checking github.com/vsitzmann/deckwerk for updates');
  let result: UpdateCheckResult;
  try {
    result = await api.check();
  } finally {
    operation?.finish();
  }
  await showCheckResult(result);
}

async function showCheckResult(result: UpdateCheckResult): Promise<void> {
  const api = updatesApi();
  if (!api) return;
  switch (result.kind) {
    case 'available':
      await offerRelease(result.release);
      return;
    case 'latest':
      await showMessage('No update available', `DeckWerk ${result.currentVersion} is the latest version.`);
      return;
    case 'release-page':
      // A .deb or a Flatpak belongs to a package manager, so DeckWerk does
      // not replace itself; the release page has the newest packages.
      await api.openReleasePage();
      host?.setStatus('Opened the DeckWerk releases page in your browser');
      return;
    case 'disabled': {
      const state = await api.state();
      await showMessage(
        'Updates are off in development',
        `This DeckWerk (${state.currentVersion}) runs from a source checkout, which does not update itself.`,
      );
      return;
    }
    case 'error':
      if (await showConfirmDialog({
        title: 'Could not check for updates',
        description: result.message,
        confirmLabel: 'Open Releases Page',
        cancelLabel: 'Close',
      })) await api.openReleasePage();
      return;
  }
}

function showMessage(title: string, description: string): Promise<boolean> {
  return showConfirmDialog({ title, description, confirmLabel: 'OK', cancelLabel: null });
}

/**
 * The automatic check's notice: a small card in the corner that leaves the
 * editor usable. Update starts the download right away (or, for a .deb,
 * tar.gz or Flatpak, opens the release page); What's New shows the notes
 * first; Later closes it until the next launch.
 */
export function showUpdateNotice(release: UpdateRelease): void {
  const api = updatesApi();
  if (!api) return;
  document.querySelector('.update-notice')?.remove();
  void api.state().then((state) => {
    if (state.downloading) return;
    if (state.downloaded) {
      void offerRestart(release);
      return;
    }
    const selfUpdating = state.mode.kind === 'auto';
    const notice = document.createElement('div');
    notice.className = 'update-notice';
    notice.setAttribute('role', 'status');
    const title = document.createElement('div');
    title.className = 'update-notice-title';
    title.textContent = `DeckWerk ${release.version} is available`;
    const detail = document.createElement('div');
    detail.className = 'update-notice-detail';
    detail.textContent = `You have ${state.currentVersion}.`;
    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const button = (label: string, action: () => void, primary = false): HTMLButtonElement => {
      const element = document.createElement('button');
      element.type = 'button';
      element.textContent = label;
      if (primary) element.className = 'primary';
      element.addEventListener('click', () => {
        notice.remove();
        action();
      });
      actions.appendChild(element);
      return element;
    };
    button('What\u2019s New', () => void offerRelease(release));
    button('Later', () => {});
    button(selfUpdating ? 'Update' : 'Download', () => {
      if (selfUpdating) void downloadRelease(release);
      else void openPage(release);
    }, true);
    notice.append(title, detail, actions);
    document.body.appendChild(notice);
  }, () => {});
}

async function openPage(release: UpdateRelease): Promise<void> {
  await updatesApi()?.openReleasePage(release.version);
  host?.setStatus(`Opened the DeckWerk ${release.version} release page in your browser`);
}

/** A newer release: its notes, and the person's go-ahead before anything is downloaded. */
async function offerRelease(release: UpdateRelease): Promise<void> {
  const api = updatesApi();
  if (!api) return;
  const state = await api.state();
  if (state.downloaded) {
    await offerRestart(release);
    return;
  }
  if (state.downloading) {
    host?.setStatus(`DeckWerk ${release.version} is downloading`);
    return;
  }
  const selfUpdating = state.mode.kind === 'auto';
  const update = await showConfirmDialog({
    title: 'Update available',
    description: selfUpdating
      ? `DeckWerk ${release.version} is available. You have ${state.currentVersion}. Update now?`
      : `DeckWerk ${release.version} is available. You have ${state.currentVersion}. This copy is installed by a package, so download the new one from the release page.`,
    body: releaseNotesElement(release.notes),
    className: 'update-dialog',
    confirmLabel: selfUpdating ? 'Update' : 'Open Release Page',
    cancelLabel: 'Not Now',
  });
  if (!update) return;
  if (selfUpdating) await downloadRelease(release);
  else await openPage(release);
}

async function downloadRelease(release: UpdateRelease): Promise<void> {
  const api = updatesApi();
  if (!api) return;
  const label = `Downloading DeckWerk ${release.version}`;
  const operation = host?.beginOperation(label);
  const stop = api.onProgress((ratio) => operation?.update(label, ratio));
  let result: Awaited<ReturnType<UpdatesApi['download']>>;
  try {
    result = await api.download();
  } finally {
    stop();
    operation?.finish();
  }
  if (!result.ok) {
    if (await showConfirmDialog({
      title: 'Download failed',
      description: `DeckWerk ${release.version} could not be downloaded: ${result.message}`,
      confirmLabel: 'Open Release Page',
      cancelLabel: 'Close',
    })) await api.openReleasePage(release.version);
    return;
  }
  await offerRestart(release);
}

/**
 * The download is done; restarting is still the person's call, since it
 * closes every window. Later installs nothing — the next Check for Updates
 * offers the restart again.
 */
async function offerRestart(release: UpdateRelease): Promise<void> {
  const api = updatesApi();
  if (!api) return;
  const restart = await showConfirmDialog({
    title: 'Ready to install',
    description: `DeckWerk ${release.version} is downloaded. Restart DeckWerk to install it? Your decks are saved first.`,
    confirmLabel: 'Restart Now',
    cancelLabel: 'Later',
  });
  if (!restart) {
    host?.setStatus(`DeckWerk ${release.version} is ready: choose Check for Updates… to install it`);
    return;
  }
  const operation = host?.beginOperation('Saving open decks before restarting');
  let result: Awaited<ReturnType<UpdatesApi['install']>>;
  try {
    result = await api.install();
  } finally {
    operation?.finish();
  }
  if (!result.ok) await showMessage('Not restarted', result.message);
}

/** Tags release notes keep; anything else is unwrapped to its text, and its attributes always dropped. */
const NOTE_TAGS: Record<string, string> = {
  P: 'p', UL: 'ul', OL: 'ol', LI: 'li', BR: 'br', PRE: 'pre', CODE: 'code',
  STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', BLOCKQUOTE: 'blockquote',
  H1: 'h3', H2: 'h3', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4',
};
const DROPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'SVG', 'MATH', 'IMG', 'VIDEO', 'AUDIO', 'FORM']);

/**
 * Release notes as inert markup. GitHub gives electron-updater the release
 * body as HTML; it is rebuilt here from a whitelist of structural tags with
 * no attributes at all, so nothing in a release body can run, load or link
 * anywhere from inside the editor. A plain-text body keeps its line breaks.
 */
export function releaseNotesElement(notes: string, doc: Document = document): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'update-notes';
  const trimmed = notes.trim();
  if (!trimmed) {
    box.classList.add('update-notes-empty');
    box.textContent = 'No release notes.';
    return box;
  }
  // HTML only if it uses HTML's own tags: a text body may well mention `<file>`.
  if (!/<\/?(?:p|ul|ol|li|h[1-6]|br|div|span|strong|em|b|i|a|code|pre|blockquote)\b[^>]*>/i.test(trimmed)) {
    box.classList.add('update-notes-text');
    box.textContent = trimmed;
    return box;
  }
  const parsed = new DOMParser().parseFromString(trimmed, 'text/html');
  const copy = (from: Node, to: Node): void => {
    for (const child of Array.from(from.childNodes)) {
      if (child.nodeType === 3) {
        to.appendChild(doc.createTextNode(child.textContent ?? ''));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = (child as Element).tagName.toUpperCase();
      if (DROPPED_TAGS.has(tag)) continue;
      const kept = NOTE_TAGS[tag];
      if (!kept) {
        copy(child, to);
        continue;
      }
      const element = doc.createElement(kept);
      to.appendChild(element);
      copy(child, element);
    }
  };
  copy(parsed.body, box);
  return box;
}
