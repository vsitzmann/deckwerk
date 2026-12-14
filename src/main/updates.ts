import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserWindow, Menu, MenuItem, app, ipcMain, net, shell } from 'electron';
import type { IpcMainEvent, WebContents } from 'electron';
import type { AppUpdater, UpdateInfo } from 'electron-updater';
import {
  AUTO_CHECK_DELAY_MS,
  AUTO_CHECK_INTERVAL_MS,
  UPDATE_IPC,
  isNewerVersion,
  parseReleaseManifest,
  releasePageFeedUrl,
  releaseNotesText,
  releasePageUrl,
  restartBlocker,
  updateMode,
  type UpdateCheckResult,
  type UpdateDownloadResult,
  type UpdateFlushReply,
  type UpdateInstallResult,
  type UpdateMode,
  type UpdateRelease,
  type UpdateState,
} from '@shared/updates.js';

/**
 * Updating the installed app from GitHub Releases through electron-updater.
 *
 * The app looks for a newer release by itself, 15 s after launch and then
 * once a day, unless the person turned that off (DeckWerk menu → Check
 * Automatically, kept in userData/updates.json). A check only reads the
 * release manifest; when it finds something newer, the editor shows a small
 * notice and nothing more. Downloading still waits for the person's Update,
 * and installing for their Restart (updateDialog.ts drives every step, so
 * the dialog that shows the release notes owns the buttons). A download that
 * is never restarted into is never installed. Installs that do not replace
 * themselves (.deb, tar.gz, Flatpak) read the Linux manifest of the latest
 * release to tell whether one is newer, and offer its page. This module holds the one
 * updater for the app, answers those requests, and before restarting asks
 * every editor window to save, refusing while anything is unsaved,
 * presenting or shared.
 *
 * electron-updater is imported only once a check is asked for on an install
 * that updates itself, so a development run, an unpackaged checkout and the
 * test suites never load it. `DECKWERK_UPDATE_FEED` points the updater at a
 * generic feed (a folder of latest*.yml and installers served over HTTP)
 * instead of GitHub, and lets an unpackaged run check against it: the
 * integration test uses it, and docs/RELEASING.md uses it to try an update
 * end to end from a dry-run release.
 */

export interface UpdateDeps {
  /** Editor windows that must confirm their deck is saved before a restart. */
  editorWindows: () => BrowserWindow[];
  /** A presentation is on screen. */
  presenting: () => boolean;
  /** People are connected to a deck this app hosts; a restart would cut them off. */
  sharing: () => boolean;
}

const FLUSH_TIMEOUT_MS = 20_000;

const feedOverride = process.env['DECKWERK_UPDATE_FEED'] || undefined;
/** `0` turns the automatic check off for this run, whatever the setting says (test suites). */
const autoCheckEnv = process.env['DECKWERK_UPDATE_AUTO_CHECK'];
const autoCheckDelayMs = Number(process.env['DECKWERK_UPDATE_AUTO_CHECK_DELAY_MS']) || AUTO_CHECK_DELAY_MS;

let autoCheck = true;
/** The release the automatic check last announced, so a day later it is not announced again. */
let announcedVersion: string | null = null;

let mode: UpdateMode = { kind: 'none', reason: 'development' };
let updater: Promise<AppUpdater> | null = null;
let available: UpdateRelease | null = null;
let availableInfo: UpdateInfo | null = null;
let downloading: Promise<UpdateDownloadResult> | null = null;
let downloaded = false;
const pendingFlushes = new Map<string, (reply: UpdateFlushReply) => void>();

function currentState(): UpdateState {
  return {
    currentVersion: app.getVersion(),
    mode,
    available,
    downloading: downloading !== null,
    downloaded,
    autoCheck,
  };
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'updates.json');
}

function loadSettings(): void {
  try {
    const saved = JSON.parse(readFileSync(settingsPath(), 'utf8')) as { autoCheck?: unknown };
    if (typeof saved.autoCheck === 'boolean') autoCheck = saved.autoCheck;
  } catch {
    // No settings yet, or unreadable: check automatically.
  }
}

async function setAutoCheck(on: boolean): Promise<void> {
  autoCheck = on;
  try {
    await writeFile(settingsPath(), `${JSON.stringify({ autoCheck: on }, null, 2)}\n`);
  } catch {
    // The choice still holds for this run.
  }
}

async function loadUpdater(): Promise<AppUpdater> {
  updater ??= (async () => {
    // A CommonJS package whose `autoUpdater` is a lazy getter: reach it
    // through the module object rather than a named ESM import.
    const module = await import('electron-updater');
    const instance = (module.default ?? module).autoUpdater;
    // The dialog asks before downloading, and installing waits for Restart:
    // quitting the app does not install a downloaded update. (On macOS this
    // also keeps Squirrel from fetching it until Restart is chosen.)
    instance.autoDownload = false;
    instance.autoInstallOnAppQuit = false;
    instance.allowDowngrade = false;
    // The promise each call returns carries the failure to the dialog; the
    // event would otherwise reach EventEmitter's unhandled-error throw.
    instance.on('error', () => {});
    if (feedOverride) {
      instance.forceDevUpdateConfig = true;
      instance.setFeedURL({ provider: 'generic', url: feedOverride });
    }
    return instance;
  })();
  return updater;
}

function releaseFrom(info: UpdateInfo): UpdateRelease {
  return {
    version: info.version,
    notes: releaseNotesText(info.releaseNotes),
    releaseDate: info.releaseDate ?? null,
    pageUrl: releasePageUrl(info.version),
  };
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // electron-updater's network errors carry the whole response; the first
  // line says what happened.
  return message.split('\n')[0].slice(0, 300) || 'Unknown error';
}

async function check(): Promise<UpdateCheckResult> {
  if (mode.kind === 'none') return { kind: 'disabled' };
  if (mode.kind === 'release-page') return checkReleasePage();
  // Asking again while a found release downloads or waits for a restart
  // must not lose it: the dialog shows it again with its current state.
  if (available && (downloading || downloaded)) return { kind: 'available', release: available };
  try {
    const instance = await loadUpdater();
    const result = await instance.checkForUpdates();
    const current = app.getVersion();
    if (!result || !isNewerVersion(result.updateInfo.version, current)) {
      available = null;
      availableInfo = null;
      return { kind: 'latest', currentVersion: current };
    }
    availableInfo = result.updateInfo;
    available = releaseFrom(result.updateInfo);
    return { kind: 'available', release: available };
  } catch (error) {
    return { kind: 'error', message: errorMessage(error) };
  }
}

/**
 * A .deb, tar.gz or Flatpak: read the latest release's Linux manifest to
 * say whether it is newer. If the manifest cannot be read, fall back to
 * opening the release page, as before.
 */
async function checkReleasePage(): Promise<UpdateCheckResult> {
  try {
    const response = await net.fetch(releasePageFeedUrl(feedOverride), { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = parseReleaseManifest(await response.text());
    if (!manifest) throw new Error('No version in the release manifest');
    const current = app.getVersion();
    if (!isNewerVersion(manifest.version, current)) {
      available = null;
      return { kind: 'latest', currentVersion: current };
    }
    available = {
      version: manifest.version,
      notes: manifest.notes,
      releaseDate: manifest.releaseDate,
      pageUrl: releasePageUrl(manifest.version),
    };
    return { kind: 'available', release: available };
  } catch {
    return { kind: 'release-page', url: releasePageUrl(null) };
  }
}

/**
 * The automatic check: quiet unless it finds a release it has not announced
 * yet, which it hands to one editor window to show. Failures (offline,
 * GitHub down) say nothing; the next day tries again.
 */
async function autoCheckOnce(deps: UpdateDeps): Promise<void> {
  if (!autoCheck || mode.kind === 'none' || downloading || downloaded) return;
  const result = await check();
  if (result.kind !== 'available' || result.release.version === announcedVersion) return;
  const target = menuTarget(deps);
  if (!target) return;
  announcedVersion = result.release.version;
  target.webContents.send(UPDATE_IPC.available, result.release);
}

function scheduleAutoCheck(deps: UpdateDeps): void {
  if (autoCheckEnv === '0' || mode.kind === 'none') return;
  const run = (): void => { void autoCheckOnce(deps).catch(() => {}); };
  setTimeout(() => {
    run();
    setInterval(run, AUTO_CHECK_INTERVAL_MS);
  }, autoCheckDelayMs);
}

function download(sender: WebContents): Promise<UpdateDownloadResult> {
  if (downloaded) return Promise.resolve({ ok: true });
  if (downloading) return downloading;
  if (mode.kind !== 'auto' || !available || !availableInfo) {
    return Promise.resolve({ ok: false, message: 'There is no update to download. Check for updates first.' });
  }
  const run = (async (): Promise<UpdateDownloadResult> => {
    const instance = await loadUpdater();
    const onProgress = (progress: { percent: number }): void => {
      if (!sender.isDestroyed()) sender.send(UPDATE_IPC.progress, progress.percent / 100);
    };
    instance.on('download-progress', onProgress);
    try {
      await instance.downloadUpdate();
      downloaded = true;
      return { ok: true };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    } finally {
      instance.off('download-progress', onProgress);
      downloading = null;
    }
  })();
  downloading = run;
  return run;
}

/** Ask one editor window to save everything now; null if it never answers. */
function flushWindow(win: BrowserWindow): Promise<UpdateFlushReply | null> {
  if (win.isDestroyed()) return Promise.resolve({ token: '', clean: true });
  const token = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingFlushes.delete(token);
      resolve(null);
    }, FLUSH_TIMEOUT_MS);
    pendingFlushes.set(token, (reply) => {
      clearTimeout(timer);
      pendingFlushes.delete(token);
      resolve(reply);
    });
    win.webContents.send(UPDATE_IPC.flush, token);
  });
}

async function install(deps: UpdateDeps): Promise<UpdateInstallResult> {
  if (!downloaded) return { ok: false, message: 'The update has not finished downloading.' };
  if (deps.sharing()) {
    return { ok: false, message: 'Stop sharing before restarting to update: people editing this deck would be disconnected.' };
  }
  const replies = await Promise.all(deps.editorWindows().map(flushWindow));
  const blocker = restartBlocker(replies, deps.presenting());
  if (blocker) return { ok: false, message: blocker };
  const instance = await loadUpdater();
  // Silent: the NSIS installer is assisted, and without this it would walk
  // the person through the install pages again. Run after: reopen DeckWerk.
  setImmediate(() => instance.quitAndInstall(true, true));
  return { ok: true };
}

/** The window that answers the native menu: the focused editor, else any. */
function menuTarget(deps: UpdateDeps): BrowserWindow | null {
  const windows = deps.editorWindows().filter((win) => !win.isDestroyed());
  const focused = BrowserWindow.getFocusedWindow();
  return windows.find((win) => win === focused) ?? windows[0] ?? null;
}

/**
 * macOS: "Check for Updates…" under About in the app menu. The app keeps
 * Electron's default menu (Edit's roles are what make copy and paste work in
 * every text field), so the item is slipped into it rather than replacing it.
 * Windows and Linux hide the menu bar; there the DeckWerk menu in the toolbar
 * is the app menu, and it carries the same item.
 */
function installMenuItem(deps: UpdateDeps): void {
  if (process.platform !== 'darwin') return;
  const menu = Menu.getApplicationMenu();
  const appMenu = menu?.items[0]?.submenu;
  if (!menu || !appMenu) return;
  const aboutIndex = appMenu.items.findIndex((item) => item.role?.toLowerCase() === 'about');
  appMenu.insert(aboutIndex + 1, new MenuItem({
    id: 'deckwerk-check-for-updates',
    label: 'Check for Updates…',
    click: () => {
      const target = menuTarget(deps);
      if (!target) return;
      if (target.isMinimized()) target.restore();
      target.focus();
      target.webContents.send(UPDATE_IPC.menuCheck);
    },
  }));
  // A menu edited after it was set is only redrawn once it is set again.
  Menu.setApplicationMenu(menu);
}

/** Wire updating up; call once from `whenReady`, after the app menu exists. */
export function registerUpdates(deps: UpdateDeps): void {
  mode = updateMode({
    platform: process.platform,
    isPackaged: app.isPackaged,
    appImage: process.env['APPIMAGE'],
    flatpakId: process.env['FLATPAK_ID'],
    feedOverride,
  });

  ipcMain.handle(UPDATE_IPC.state, (): UpdateState => currentState());
  ipcMain.handle(UPDATE_IPC.check, (): Promise<UpdateCheckResult> => check());
  ipcMain.handle(UPDATE_IPC.download, (event): Promise<UpdateDownloadResult> => download(event.sender));
  ipcMain.handle(UPDATE_IPC.install, (): Promise<UpdateInstallResult> => install(deps));
  ipcMain.handle(UPDATE_IPC.openReleasePage, async (_event, version?: string): Promise<void> => {
    await shell.openExternal(releasePageUrl(typeof version === 'string' ? version : null));
  });
  ipcMain.handle(UPDATE_IPC.setAutoCheck, async (_event, on: unknown): Promise<UpdateState> => {
    await setAutoCheck(on === true);
    return currentState();
  });
  ipcMain.on(UPDATE_IPC.flushed, (_event: IpcMainEvent, reply: UpdateFlushReply) => {
    if (reply && typeof reply.token === 'string') pendingFlushes.get(reply.token)?.(reply);
  });

  installMenuItem(deps);
  loadSettings();
  scheduleAutoCheck(deps);
}
