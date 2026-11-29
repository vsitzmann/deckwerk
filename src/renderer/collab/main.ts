import { mountVariantScopeBar } from '../editor/variantScopeBar.js';
import { variantOptions } from '@shared/deckVariants.js';
import { createVariantControl } from '../editor/variantControls.js';
import '../player/player.css';
import '../appChrome.css';
import '../editor/editor.css';
import './collab.css';
import '../lightTheme.css';
import { applyUiTheme } from '../uiTheme.js';
import { applyUiScale } from '../uiScale.js';
import { emptyDeck } from '@shared/deck.js';
import { setIdSuffix } from '@shared/geometry.js';
import { CANVAS_NOTICE_EVENT, EditorCanvas } from '../editor/canvas.js';
import { SpeakerNotesDrawer } from '../editor/speakerNotesDrawer.js';
import { CanvasRulers } from '../editor/rulers.js';
import { createDeckWerkButton } from '../editor/aboutDialog.js';
import { setCommentAuthor, setCommentLinks } from '../editor/comments.js';
import { findComment } from '@shared/comments.js';
import { CssEditor } from '../editor/cssEditor.js';
import {
  createToolbarPicker,
  createToolbarSplitButton,
  type ToolbarPickerEntry,
} from '../editor/exportPicker.js';
import { showWebExportDialog } from '../editor/webExportDialog.js';
import { showPdfExportDialog } from '../editor/pdfExportDialog.js';
import { HistoryPanel } from '../editor/historyPanel.js';
import { LightTable } from '../editor/lightTable.js';
import { MediaPanel, installMediaDrop } from '../editor/mediaPanel.js';
import { createHistoryButton, createMediaButton, popoverPanelHost } from '../editor/toolbarPanels.js';
import { ObjectList } from '../editor/objectList.js';
import {
  createPenButton,
  createShapeInsertPicker,
  createTableInsertPicker,
  insertText,
} from '../editor/elementCreation.js';
import { insertCode } from '../editor/codeInspector.js';
import { Inspector } from '../editor/inspector.js';
import {
  barButton,
  createTextInsertPicker,
  bindEditorKeys,
  createClipboardActions,
  makeContextActions,
  wireCanvasInspector,
  type ShellDeps,
} from '../editor/shellWiring.js';
import { SlideRail } from '../editor/slideRail.js';
import { EditorStore } from '../editor/store.js';
import { createThemePanel } from '../editor/themePanel.js';
import { BuildPreview } from '../editor/buildPreview.js';
import { TimelinePanel } from '../editor/timelinePanel.js';
import { CollabBridge } from './collabBridge.js';
import { createConnectionNotice } from './connectionNotice.js';
import { createDeckOnServer, folderOf, importKeynoteToServer, importPowerPointToServer, showDeckPicker, showShareDialog } from './deckPicker.js';
import { downloadOriginalAsset, installNetApi } from './netApi.js';
import { installWindowApiPosterProvider } from '../player/previewPosterProvider.js';
import { installEditorVideoMemory } from './editorVideoMemory.js';
import { OfflineCopy } from './offlineCopy.js';
import { KEPT_HEADER } from './offlineShared.js';
import { offlineWorker, registerOfflineShell } from './offlineShell.js';
import {
  isMediaPending,
  mediaVariantsSnapshot,
  pendingMediaSnapshot,
  setMediaVariants,
  setPendingMedia,
} from './mediaVariants.js';
import { gatedLoadsPending } from '../player/mediaLoadGate.js';
import { mediaStackReusesBytes } from '../player/videoMemory.js';
import { PresenceOverlay } from './presenceOverlay.js';
import { PresenceBar, isAgentPeer } from './presenceBar.js';
import { ChatPanel } from './chatPanel.js';
import { createAgentPanelApi, type AgentPanelBrowserApi } from './agentPanelApi.js';
import { openEndCollaborationPopover } from './endCollaborationPopover.js';
import { captureEditorView, decodeEditorView, encodeEditorView, restoreEditorView } from '@shared/editorView.js';
import { createDeckNameField, type DeckNameField } from './deckNameField.js';
import { AgentPanel } from '../editor/agentPanel.js';
import { agentConnectPrompt } from './agentPrompt.js';
import { RemoteReceiver } from './remoteControl.js';
import { fitViewportToDevice, isPhone, rememberShell, shellUrl, wantsMobileShell } from './mobileShell.js';
import { isPresenting, startPresenting } from './presentOverlay.js';
import { rangeForSlideSelection } from '@shared/presentationRange.js';
import { setRenderInvariantChecks } from '../editor/renderInvariants.js';
import { setSelectionInvariantChecks } from '../editor/selectionInvariants.js';
import { trackPreviewFrameRecovery } from '../player/previewFrameRecovery.js';
import { trackVideoLoading } from '../player/videoLoadingProgress.js';
import { DelayedOperationProgress } from '../editor/operationProgress.js';
import { DesignWorkspace } from '../editor/designWorkspace.js';
import { installResponsiveToolbar } from '../editor/responsiveToolbar.js';
import { setSlideColorSource } from '../editor/colorPicker.js';
import { slideColors } from '@shared/slideColors.js';
import { askAgentPrompt, type ServerTutorialInfo } from '@shared/tutorial.js';
import { openServerTutorial, tutorialUrl } from './tutorialBar.js';

applyUiTheme();
applyUiScale();

/**
 * Browser collaboration shell: the same canvas, rail, inspector, theme
 * gallery, timeline and history panels as the desktop app, wired to a collab
 * server over WebSocket instead of an Electron preload. Persistence, asset
 * storage, ffprobe, and presentation import live on the server; edits leave here
 * as element-level transactions and arrive from everyone else the same way.
 */

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
};

/* --- identity ------------------------------------------------------------ */

function userName(): string {
  const fromQuery = new URLSearchParams(location.search).get('name');
  if (fromQuery) {
    localStorage.setItem('collab-name', fromQuery);
    return fromQuery;
  }
  return localStorage.getItem('collab-name') ?? '';
}

/**
 * Ask a first-time visitor for their name — over the deck, never in front of
 * it. This used to be a `prompt()`, which is synchronous: it froze the page
 * before the WebSocket had been opened, so nothing was ever asked for and
 * nothing arrived. A browser that suppresses the dialog — Chromium does for
 * one raised during load, without a user gesture, or in a background tab —
 * left the visitor looking at an empty presentation for as long as they cared
 * to wait. The session now connects first (the server names an unintroduced
 * peer "Guest N") and the answer renames them in place.
 */
function askUserName(onName: (name: string) => void): void {
  const form = document.createElement('form');
  form.id = 'collab-name-prompt';
  form.innerHTML = '<label for="collab-name-input">Your name for this session</label>';
  const input = document.createElement('input');
  input.id = 'collab-name-input';
  input.autocomplete = 'name';
  input.maxLength = 80;
  input.placeholder = 'Name';
  const join = document.createElement('button');
  join.type = 'submit';
  join.textContent = 'Join';
  form.append(input, join);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = input.value.trim();
    form.remove();
    if (name) onName(name);
  });
  // A bar of its own above the toolbar, not a floating panel: anything that
  // hovers over the deck sits on top of the buttons underneath it.
  el('app').prepend(form);
  input.focus();
}

/* --- server session config --------------------------------------------------- */

/**
 * A hosted session is the desktop app sharing the one deck it has open: the
 * server pins that deck, so joiners get no New/Open/Import — they land
 * straight in the shared presentation.
 */
interface ServerConfig {
  hosted: boolean;
  deckId: string | null;
  urls: string[];
  agentPanel: null | {
    enabled: true;
    name: string;
    canManageAccount: boolean;
    personal?: boolean;
    /** Participants connect their own local agents (headless server default). */
    mode?: 'local';
  };
  /**
   * Present when the server runs with --access: who the server says we are,
   * and — asked with ?deck= — what we may do with this deck ('owner' covers
   * the admin, and is what renaming takes).
   */
  access?: null | { user: string; name: string; admin: boolean; deckRole?: 'owner' | 'edit' | 'view' | null };
  /** The server's shared tutorial; absent on servers without one and on older servers. */
  tutorial?: ServerTutorialInfo | null;
}

const CONFIG_TIMEOUT_MS = 5_000;
/** The server did not answer for the config: the deck opens from the offline copy without waiting for the socket. */
let serverUnanswered = false;

let serverConfig: ServerConfig = { hosted: false, deckId: null, urls: [], agentPanel: null, access: null };

async function fetchServerConfig(deck?: string | null): Promise<ServerConfig> {
  const remembered = `deckwerk-config:${deck ?? ''}`;
  try {
    // A server behind a dropped route never answers: the editor must still
    // connect (and fail), so that it can open its offline copy.
    const response = await fetch(deck ? `/api/config?deck=${encodeURIComponent(deck)}` : '/api/config', {
      signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS),
    });
    if (response.ok) {
      const config = await response.json() as ServerConfig;
      // The service worker's kept answer: the server did not answer it.
      if (response.headers.get(KEPT_HEADER)) {
        serverUnanswered = true;
        return config;
      }
      try {
        localStorage.setItem(remembered, JSON.stringify(config));
      } catch {
        // Storage refused: the next offline open asks as a stranger would.
      }
      return config;
    }
    // Refused for this deck (no access): the server-wide answer still says
    // what kind of server this is; the socket will say the rest.
    if (deck) return await fetchServerConfig(null);
  } catch {
    // No server (the offline copy opens with what it said last time), or an
    // older one without /api/config: behave like the multi-deck server.
    serverUnanswered = true;
    try {
      const last = localStorage.getItem(remembered);
      if (last) return JSON.parse(last) as ServerConfig;
    } catch {
      // Nothing remembered.
    }
  }
  return { hosted: false, deckId: null, urls: [], agentPanel: null, access: null };
}

/* --- deck selection -------------------------------------------------------- */

const deckId = new URLSearchParams(location.search).get('deck');
// A phone opens a deck in the phone client, unless its person chose this editor.
if (deckId && wantsMobileShell()) {
  location.replace(shellUrl('mobile'));
  throw new Error('a phone — opening the phone client');
}
const initialView = decodeEditorView(new URLSearchParams(location.search).get('view'));
let initialViewPending = initialView !== null;

const PRESENT_NEEDS_SERVER = 'Presenting needs the server — waiting to reconnect.';
let statusMessage = '';
let statusBusy = false;
let agentPanel: AgentPanel | null = null;
let agentPanelBrowserApi: AgentPanelBrowserApi | null = null;
function setStatusMessage(text: string): void {
  statusMessage = text;
  statusBusy = false;
  renderStatus();
}

const operationProgress = new DelayedOperationProgress(({ message, busy }) => {
  statusMessage = message;
  statusBusy = busy;
  renderStatus();
});

async function runOperation<T>(message: string, action: () => Promise<T>): Promise<T> {
  const operation = operationProgress.begin(message);
  try {
    return await action();
  } finally {
    operation.finish();
  }
}

if (!deckId) {
  // Only the deck list shows, and on a phone it lays out for the phone.
  if (isPhone() || wantsMobileShell()) fitViewportToDevice();
  el('status').textContent = 'Connecting…';
  void fetchServerConfig().then((config) => {
    if (config.hosted && config.deckId) {
      // Hosted session: there is exactly one deck — join it, no picker.
      const params = new URLSearchParams(location.search);
      params.set('deck', config.deckId);
      location.search = params.toString();
      return;
    }
    el('status').textContent = 'Choose a presentation to start.';
    // Module init stops right below this block (`throw`), so the editor store
    // never exists here: status goes straight to the DOM, not renderStatus().
    showDeckPicker({
      dismissable: false,
      onStatus: (text) => { el('status').textContent = text; },
      access: config.access ?? null,
      // The phone client's "All presentations" opens the list in its deck's folder.
      folder: new URLSearchParams(location.search).get('folder') ?? undefined,
    });
  });
  throw new Error('no deck selected — showing picker');
}

/* --- boot ----------------------------------------------------------------- */

installNetApi({ deckId, saveTheme: (css) => bridge.sendTheme(css) });
// Thumbnails get server-cut stills instead of loading the clips they show.
installWindowApiPosterProvider();
// Safari re-downloads a clip for every element that opens it: the canvas
// reads clips from memory there (editorVideoMemory.ts).
const videoMemory = installEditorVideoMemory(deckId);

const store = new EditorStore(emptyDeck('Connecting…'));
/** The offline copy (offlineCopy.ts), once the deck is open; null where none can be kept. */
let offline: OfflineCopy | null = null;
// The colour picker offers the colours already on the slide being edited.
setSlideColorSource(() => slideColors(store.slide));
// Development builds verify after every in-place patch that the canvas DOM
// still matches a fresh render of the deck, and report any property the two
// paths disagree about. See renderInvariants.ts. The test builds turn it on
// too (VITE_RENDER_INVARIANTS), so the fuzz walks fail on what it reports.
setRenderInvariantChecks(import.meta.env.DEV || import.meta.env.VITE_RENDER_INVARIANTS === '1');
setSelectionInvariantChecks(import.meta.env.DEV);
const canvas = new EditorCanvas(el('canvas'), store);
el('canvas').addEventListener(CANVAS_NOTICE_EVENT, (event) => {
  setStatusMessage((event as CustomEvent<string>).detail);
});
// Remote sessions fetch video bytes over the wire; until a frame decodes each
// video is a black box, so overlay loading progress on the editing canvas.
trackVideoLoading(el('canvas'));
// Presenting hides this page, and a hidden page's media buffers are Chromium's
// to reclaim: come back from Present and canvas, rail and Morph previews
// can all be black with nothing in flight. Re-queue them on the way back.
trackPreviewFrameRecovery(el('canvas'), document.body);
// Peers should watch each other type, not just see the result on blur.
canvas.liveTextSync = true;
// Speaker notes edit like any other slide field and reach peers through the
// same store; the file behind them lives on the server, so there is nothing
// local to open here.
new SpeakerNotesDrawer(el('canvas'), store, {
  onInsetChange: (px) => canvas.setBottomInset(px),
  onStatus: setStatusMessage,
});
// The toggle only: Cmd/Ctrl+R, the desktop app's shortcut, is the browser's
// reload here, and a page that swallowed it would surprise more than help.
new CanvasRulers(el('canvas'), canvas, store);
new LightTable(el('canvas'), canvas, store);
const inspector = new Inspector(el('inspector'), store);
// Pointing at a build lights up its object on the slide, and pointing at an
// object lights up its builds.
const buildPanel = new TimelinePanel(
  el('timeline'), store, new BuildPreview(canvas, store), (ids) => canvas.setBuildHighlight(ids),
);
canvas.onBuildHover = (id) => buildPanel.highlightBuildsOf(id);
// History opens beside the deck name and Media from the Insert bar, as in the
// desktop app (toolbarPanels.ts).
const historyHost = popoverPanelHost('history');
new HistoryPanel(historyHost, store);
const mediaHost = popoverPanelHost('media');
const mediaPanel = new MediaPanel(mediaHost, store, {
  setStatusMessage,
  beginOperation: (message) => operationProgress.begin(message),
});
installMediaDrop(el('canvas'), store, mediaPanel);
const rail = new SlideRail(el('rail'), store);
mountVariantScopeBar(store, el('body'), () => canvas.endTextEditing());
rail.onStatus = setStatusMessage;
const objectsDrawer = document.createElement('div');
objectsDrawer.id = 'objects';
objectsDrawer.className = 'objects-drawer';
const objectList = new ObjectList(objectsDrawer, store);
objectList.toggle.classList.add('objects-toggle');
el('canvas').append(objectList.toggle, objectsDrawer);
// The CSS buffer backs the Theme panel and live theme sync. Like the desktop
// app it has no sidebar tab of its own — theme.css is edited on disk or
// through theme adoption, not in this UI.
const cssHost = document.createElement('div');
cssHost.hidden = true;
document.body.appendChild(cssHost);
const cssEditor = new CssEditor(cssHost);
// See the desktop shell: the inspector reads theme values off the live
// stylesheet, so it has to be rebuilt whenever that stylesheet changes.
cssEditor.onChange = () => {
  canvas.refitAutoText();
  inspector.noteThemeChanged();
  offline?.deckChanged();
};

/* --- offline copy ------------------------------------------------------------ */

/**
 * Whether the editor is fetching what it shows, or presenting. The offline
 * copy downloads only while it is not, so it never competes with the slide
 * somebody is looking at.
 */
function editorFetching(): boolean {
  if (isPresenting() || gatedLoadsPending() || videoMemory?.transferring()) return true;
  for (const video of el('canvas').querySelectorAll('video')) {
    if (video.networkState === HTMLMediaElement.NETWORK_LOADING && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return true;
  }
  for (const image of el('canvas').querySelectorAll('img')) if (!image.complete) return true;
  return false;
}

if (OfflineCopy.supported()) {
  offline = new OfflineCopy({
    deckId,
    deck: () => store.document,
    variantId: () => store.activeVariantId,
    slideIndex: () => store.get().slideIndex,
    themeCss: () => cssEditor.getValue(),
    mediaVariants: mediaVariantsSnapshot,
    pendingMedia: pendingMediaSnapshot,
    resolveSrc: (src) => window.api.assetUrl(src),
    isPending: isMediaPending,
    busy: editorFetching,
    borrow: videoMemory ? (url) => videoMemory.objectUrl(url) : undefined,
    rangeReuse: mediaStackReusesBytes(),
    onChange: () => renderStatus(),
    storage: navigator.storage,
    worker: offlineWorker,
  });
  // The presentation this tab embeds, and the video memory, fetch through it
  // (present.ts, editorVideoMemory.ts), so a file is never downloaded twice.
  window.deckwerkOffline = offline;
}

// The worker took charge of this page: downloads read back through it can start.
navigator.serviceWorker?.addEventListener('controllerchange', () => offline?.resume());

// A snapshot due in a moment is written now if the page goes away: a deck
// closed right after an edit still opens without the server as it was.
window.addEventListener('pagehide', () => offline?.flushSnapshot());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') offline?.flushSnapshot();
});

let offlineStarted = false;
/** 'pending' while the worker is being installed, 'retry' once an attempt failed. */
let shellInstall: 'idle' | 'pending' | 'retry' | 'done' = 'idle';
/** The deck is open: keep a copy of it, and install the worker that answers from it. */
function startOffline(): void {
  if (!offline || offlineStarted) return;
  offlineStarted = true;
  offline.start();
  // A worker already controls this page (it loaded the page, perhaps without
  // a server): the shell is there now, and registering again only updates it.
  if (navigator.serviceWorker?.controller) offline.setShellReady(true);
  installShell();
}

/**
 * Install (or update) the worker. An attempt the connection cut short is
 * tried again when the editor reconnects: without it, a deck opened just
 * before the link dropped could never be presented offline that session.
 */
function installShell(): void {
  if (!offline || shellInstall === 'pending' || shellInstall === 'done') return;
  shellInstall = 'pending';
  void registerOfflineShell(editorFetching).then((result) => {
    shellInstall = result === 'failed' ? 'retry' : 'done';
    if (result === 'failed') return;
    if (result === 'ready' || !navigator.serviceWorker?.controller) offline?.setShellReady(result === 'ready');
  });
}

/**
 * Opened without a server: show the deck as it was last seen here. Edits
 * made now are kept on screen and dropped when the server answers, exactly
 * as edits made during any disconnection are (collabBridge.ts).
 */
const READ_ONLY_COPY = 'Read-only: editing comes back when the server answers, since changes made to this copy could not be saved.';

/**
 * The deck on screen is the copy kept in this browser: anything edited in it
 * would be discarded when the server answers (the bridge drops unconfirmed
 * edits on reconnect). So it is read-only until then: the store refuses
 * every edit and says why, the canvas and the side panels take no input
 * (`inert`), and the rail hides its edit buttons. The rail still moves
 * between slides, and Present still works.
 */
function lockOfflineCopy(on: boolean): void {
  store.setEditLock(on ? READ_ONLY_COPY : null);
  el('canvas').inert = on;
  el('side').inert = on;
  if (on) document.documentElement.dataset.readOnlyCopy = 'true';
  else delete document.documentElement.dataset.readOnlyCopy;
  // The banner names what still works; say it again in the new terms.
  if (connectionNotice.state() === 'disconnected') connectionNotice.showDisconnected();
}
store.onEditRefused = (reason) => {
  if (!statusMessage.endsWith(reason)) setStatusMessage(reason);
};

/**
 * A server that has not even accepted the connection by now is as good as
 * gone for opening the deck: show the offline copy rather than "Connecting…"
 * for as long as an unanswered handshake takes. At once without a network.
 */
const OFFLINE_OPEN_DELAY_MS = 4_000;
setTimeout(() => {
  if (!welcomed && !bridge.open) void openOfflineCopy();
}, navigator.onLine === false ? 0 : OFFLINE_OPEN_DELAY_MS);

async function openOfflineCopy(): Promise<void> {
  if (!offline || welcomed || shownOffline) return;
  const snapshot = await OfflineCopy.loadSnapshot(deckId!);
  if (!snapshot || welcomed || shownOffline) return;
  shownOffline = true;
  setMediaVariants(snapshot.mediaVariants, true);
  setPendingMedia(snapshot.pendingMedia);
  store.load(snapshot.deck, `(offline) ${deckId}`, { keepView: true });
  if (initialViewPending) {
    restoreEditorView(store, initialView);
    initialViewPending = false;
  }
  cssEditor.setValue(snapshot.themeCss);
  themePanel.noteDeckOpened(snapshot.deck);
  document.documentElement.dataset.offlineDeck = 'true';
  lockOfflineCopy(true);
  setStatusMessage(`Offline: showing the copy kept in this browser (${new Date(snapshot.savedAt).toLocaleString()}). ${READ_ONLY_COPY}`);
  startOffline();
}
// The documented HTML-first surface and visible agent workspace share this
// compiler and the live theme buffer.
const presence = new PresenceOverlay(canvas, store);
rail.presenceForSlide = (slideId) => presence.peersOnSlide(slideId);
const slideIndexOf = (slideId: string): number => store.get().deck.slides.findIndex((slide) => slide.id === slideId);
const presenceBar = new PresenceBar(
  (slideId) => {
    const index = slideIndexOf(slideId);
    return index >= 0 ? `slide ${index + 1}` : null;
  },
  (peer) => {
    const index = peer.activeSlideId ? slideIndexOf(peer.activeSlideId) : -1;
    if (index >= 0) store.selectSlide(index);
  },
);
presence.onPeersChange = () => presenceBar.setPeers(presence.list());

/* --- deck chat ---------------------------------------------------------------- */

let chatSelf: { name: string; color: string } | null = null;
const chatPanel = new ChatPanel(el('chat'), {
  deckId,
  send: (post) => bridge.sendChat(post),
  self: () => chatSelf,
  peers: () => presence.list().map((peer) => ({ name: peer.name, color: peer.color, agent: isAgentPeer(peer) })),
  currentSlide: () => {
    const { deck, slideIndex } = store.get();
    const slide = deck.slides[slideIndex];
    return slide ? { id: slide.id, number: slideIndex + 1 } : null;
  },
  slideNumber: (slideId) => {
    const index = slideIndexOf(slideId);
    return index >= 0 ? index + 1 : null;
  },
  slideOfComment: (commentId) => findComment(store.get().deck, commentId)?.target.slideId ?? null,
  openComment: (commentId) => openCommentById(commentId),
  jumpTo: (slideId, elementId) => {
    const index = slideIndexOf(slideId);
    if (index < 0) return;
    store.selectSlide(index);
    if (elementId && store.get().deck.slides[index].elements.some((element) => element.id === elementId)) {
      store.select([elementId]);
    }
  },
  onUnreadChange: (unread, mentions) => setChatBadge(unread, mentions),
});

/* --- comment links ----------------------------------------------------------- */

// A comment's link is this page with `comment=<id>`: anyone who can open the
// presentation lands on its slide with the thread open.
setCommentLinks((commentId) => {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('deck', deckId);
  url.searchParams.set('comment', commentId);
  return url.href;
});
let linkedCommentPending = new URLSearchParams(location.search).get('comment');
/**
 * `slide=<id or 1-based number>`: open on that slide. Agents answering a
 * question link a slide this way (FEATURES.md), and ids survive slides being
 * added where numbers do not.
 */
let linkedSlidePending = new URLSearchParams(location.search).get('slide');

/** The index of the slide a `slide=` parameter names, or -1. */
function linkedSlideIndex(slides: readonly { id: string }[], value: string): number {
  const byId = slides.findIndex((slide) => slide.id === value);
  if (byId >= 0 || !/^\d+$/.test(value)) return byId;
  const number = Number(value);
  return number >= 1 && number <= slides.length ? number - 1 : -1;
}

/** Go to the slide holding a comment, select what it is on, and open its thread. */
function openCommentById(commentId: string): void {
  const found = findComment(store.get().deck, commentId);
  if (!found) {
    setStatusMessage('That comment no longer exists. It may have been deleted.');
    return;
  }
  store.selectSlide(found.slideIndex);
  if (found.target.elementId) store.select([found.target.elementId]);
  else store.clearSelection();
  // The canvas draws the slide on the store's change; anchor on it after.
  requestAnimationFrame(() => canvas.openComments(found.target.elementId ?? null, undefined, { threadId: commentId }));
}

/** The Chat tab's unread count; accented when one of them mentions this person. */
function setChatBadge(unread: number, mentions: number): void {
  const tab = document.querySelector<HTMLButtonElement>('#side-tabs button[data-panel="chat"]');
  if (!tab) return;
  let badge = tab.querySelector<HTMLElement>('.chat-tab-badge');
  if (unread === 0) {
    badge?.remove();
    tab.removeAttribute('aria-description');
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'chat-tab-badge';
    tab.append(badge);
  }
  badge.textContent = unread > 99 ? '99+' : String(unread);
  badge.classList.toggle('is-mention', mentions > 0);
  tab.setAttribute('aria-description', `${unread} unread${mentions > 0 ? `, ${mentions} mentioning you` : ''}`);
}

wireCanvasInspector(canvas, inspector);

const designWorkspace = new DesignWorkspace({
  canvasHost: el('canvas'),
  store,
  save: async () => {},
  setStatusMessage,
});
const themePanel = createThemePanel({
  store,
  cssEditor,
  save: async () => {},
  setStatusMessage,
  saveThemeCss: (css) => bridge.sendTheme(css),
  onThemePreview: (theme) => (theme ? designWorkspace.show(theme) : designWorkspace.hide()),
  onEditLayouts: (layout) => designWorkspace.openLayoutEditor(layout),
  onPreviewSlide: (slide, label) => designWorkspace.previewSlideOnCanvas(slide, label),
  onPreviewThemeDraft: (theme) => designWorkspace.previewThemeDraft(theme),
});
rail.onSlideActivate = () => {
  themePanel.dismiss();
  designWorkspace.hide();
};
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  // Escape in the toolbar's name field cancels the rename, and only that.
  if (deckNameField?.editing()) return;
  const escaped = designWorkspace.escape();
  if (escaped === 'theme') themePanel.dismiss();
  const dismissedThemeEditor = !escaped && themePanel.dismiss();
  if (dismissedThemeEditor) designWorkspace.hide();
  if (escaped || dismissedThemeEditor) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
inspector.onEditLayouts = (layout) => designWorkspace.openLayoutEditor(layout);
inspector.onPreviewSlide = (slide, label) => designWorkspace.previewSlideOnCanvas(slide, label);
el('themePanel').appendChild(themePanel.element);
el('themePanel').classList.add('theme-panel');

let connectionState = 'connecting…';
/** Whether a welcome has already been handled, i.e. later ones are reconnects. */
let welcomed = false;
/** Whether the deck on screen came from the offline copy, the server being unreachable at open. */
let shownOffline = false;
/** Live connection state; gates the actions that need the server (Present, export). */
let connected = false;

// When the server dies mid-session the status-bar text is easy to miss, and
// what the user most needs to know — synced edits are safe, new ones will be
// discarded — is not obvious. The banner says it, and offers a client-side
// backup of the in-memory deck, the only save that works without the server.
const connectionNotice = createConnectionNotice({
  mode: 'editor',
  backup: () => ({
    fileName: `${deckId}-backup.json`,
    text: JSON.stringify(
      { deck: store.document, themeCss: cssEditor.getValue() },
      null,
      2,
    ),
  }),
  presentsOffline: () => offline?.ready() ?? false,
  readOnlyCopy: () => shownOffline,
});

const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?deck=${encodeURIComponent(deckId)}`;
// The hello name is set just before connect(): an access-controlled server
// assigns names from the tailnet identity, so prompting for one would be
// asking a question whose answer the server ignores.
const bridge = new CollabBridge(wsUrl, undefined, {
  onWelcome: (welcome) => {
    // Presence messages are intentionally not queued while disconnected. A
    // reconnect therefore establishes a fresh deduplication epoch: the same
    // still-selected objects must be published to the server again.
    lastPresenceKey = '';
    lastCursorKey = '';
    setIdSuffix(welcome.clientId.slice(0, 4));
    setCommentAuthor(welcome.self.name);
    chatSelf = welcome.self;
    chatPanel.setHistory(welcome.chat ?? []);
    presenceBar.setSelf(welcome.self);
    connectionState = `connected as ${welcome.self.name}`;
    // The first welcome opens the document; every later one is a reconnect of
    // the same session, where the revision log and the selection must survive.
    if (welcomed || shownOffline) store.resyncRemote(welcome.deck, `(collab) ${deckId}`);
    else store.load(welcome.deck, `(collab) ${deckId}`, { keepView: true });
    welcomed = true;
    if (shownOffline) lockOfflineCopy(false);
    shownOffline = false;
    delete document.documentElement.dataset.offlineDeck;
    if (initialViewPending) {
      restoreEditorView(store, initialView);
      initialViewPending = false;
    }
    if (linkedSlidePending) {
      const index = linkedSlideIndex(store.get().deck.slides, linkedSlidePending);
      linkedSlidePending = null;
      if (index >= 0) store.selectSlide(index);
      else setStatusMessage('That slide is not in this presentation any more.');
      // Reloading should open on wherever the person is by then.
      const params = new URLSearchParams(location.search);
      params.delete('slide');
      history.replaceState(history.state, '', `${location.pathname}?${params.toString()}${location.hash}`);
    }
    if (linkedCommentPending) {
      const commentId = linkedCommentPending;
      linkedCommentPending = null;
      openCommentById(commentId);
      // Reloading the page should not open the thread again.
      const params = new URLSearchParams(location.search);
      params.delete('comment');
      history.replaceState(history.state, '', `${location.pathname}?${params.toString()}${location.hash}`);
    }
    cssEditor.setValue(welcome.themeCss);
    themePanel.noteDeckOpened(welcome.deck);
    presence.replaceAll(welcome.peers);
    rail.refreshPresence();
    renderStatus();
    document.documentElement.dataset.collabReady = 'true';
    // Counted, so a test can tell a fresh welcome from a flag never cleared.
    document.documentElement.dataset.collabWelcomes = String(Number(document.documentElement.dataset.collabWelcomes ?? 0) + 1);
    startOffline();
    offline?.deckChanged();
  },
  onDeckReplaced: (deck, label, options) => {
    store.applyRemote(deck, label, options);
  },
  onPeerPresence: (state) => {
    presence.upsert(state);
    rail.refreshPresence();
  },
  onPeerCursor: (clientId, cursor) => presence.moveCursor(clientId, cursor),
  onChat: (message) => chatPanel.receive(message),
  onPeerLeft: (clientId) => {
    presence.remove(clientId);
    rail.refreshPresence();
  },
  onMediaVariants: (srcs) => {
    canvas.refreshMediaSources(srcs);
    offline?.deckChanged();
  },
  onThemeCss: (css) => {
    // Never yank the CodeMirror buffer out from under someone typing in it.
    if (!cssEditor.hasFocus() && css !== cssEditor.getValue()) cssEditor.setValue(css);
  },
  onStatus: (text) => {
    connectionState = text;
    renderStatus();
  },
  onCleanChange: (clean) => {
    if (clean) store.markClean();
  },
  onConnectionChange: (isConnected) => {
    connected = isConnected;
    if (isConnected) {
      connectionNotice.hide();
      offline?.resume();
      if (shellInstall === 'retry') installShell();
      // The refusal is moot once the server is back; don't leave it lingering.
      if (statusMessage.startsWith(PRESENT_NEEDS_SERVER)) setStatusMessage('');
    } else {
      delete document.documentElement.dataset.collabReady;
      connectionNotice.showDisconnected();
      remote.disconnected();
      // Opened while the server is unreachable: show the copy kept here.
      if (!welcomed) void openOfflineCopy();
    }
  },
  onEditsDiscarded: (count) => {
    setStatusMessage(count === 1
      ? 'Reconnected — 1 change made while disconnected could not be saved and was discarded.'
      : `Reconnected — ${count} changes made while disconnected could not be saved and were discarded.`);
  },
  onEnded: () => {
    connected = false;
    connectionState = 'session ended by the host';
    setStatusMessage('The host ended this collaboration.');
    connectionNotice.showEnded('The host ended this collaboration. All synced edits are saved on the host.');
  },
  // Somebody renamed the deck — possibly this tab, from the toolbar.
  onMoved: (moved, unsent) => followDeck(moved.deckId, moved.title, unsent),
  onUnavailable: (reason) => {
    connected = false;
    setStatusMessage(reason);
    connectionNotice.showEnded(reason);
    // Gone, or no longer this person's to open: keep nothing of it here.
    void offline?.forget();
  },
  onAccessRevoked: () => void offline?.forget(),
  onRemote: (message) => remote.handle(message),
});

store.onLocalEdit = bridge.localEdit;

// Somebody presenting can hand this tab their remote (remoteControl.ts).
const remote = new RemoteReceiver({
  send: (message) => bridge.sendRemote(message),
  deck: () => store.document,
  subscribeDeck: (listener) => store.subscribe(listener),
  themeCss: () => cssEditor.getValue(),
  resolveSrc: (src) => window.api.assetUrl(src),
  onStatus: setStatusMessage,
});

/* --- shared shell wiring --------------------------------------------------- */

const shellDeps: ShellDeps = {
  store,
  canvas,
  rail,
  // Persistence is the server's job; Cmd+S just confirms that.
  save: async () => setStatusMessage('Saved automatically — every edit syncs live.'),
  setStatusMessage,
  runOperation,
  currentThemeCss: () => cssEditor.getValue(),
  // The browser's own downloads show progress and where the file went.
  downloadOriginal: { label: 'Download original', run: (element) => downloadOriginalAsset(deckId!, element.src) },
  // Collab undo goes through the bridge, not the store's edit path: refused here.
  undo: () => (store.editLocked ? setStatusMessage(store.editLocked) : bridge.undo(store.document)),
  redo: () => (store.editLocked ? setStatusMessage(store.editLocked) : bridge.redo(store.document)),
};
const clipboard = createClipboardActions(shellDeps);
bindEditorKeys(shellDeps, clipboard);
canvas.contextActions = makeContextActions(shellDeps, clipboard);

/* --- presence sending ------------------------------------------------------ */

// Cursor: rAF-throttled with a 30Hz floor, skipping unmoved samples.
let pendingCursor: { x: number; y: number } | null | undefined;
let lastCursorSent = 0;
let lastCursorKey = '';
let cursorFrame = 0;
let cursorTimer = 0;
const flushCursor = () => {
  cursorFrame = 0;
  const now = performance.now();
  const remaining = 33 - (now - lastCursorSent);
  if (remaining > 0) {
    // Do not drop a lone Safari compatibility-mouse sample merely because it
    // followed another event inside the rate-limit window. Deliver the newest
    // point once the window expires.
    cursorTimer = window.setTimeout(() => {
      cursorTimer = 0;
      cursorFrame = requestAnimationFrame(flushCursor);
    }, remaining);
    return;
  }
  const slide = store.slide;
  const cursor = pendingCursor && slide
    ? { slideId: slide.id, x: Math.round(pendingCursor.x), y: Math.round(pendingCursor.y) }
    : null;
  const key = JSON.stringify(cursor);
  if (key === lastCursorKey) return;
  lastCursorKey = key;
  lastCursorSent = now;
  bridge.sendCursor(cursor);
};
canvas.onPointerSample = (point) => {
  pendingCursor = point;
  if (cursorFrame || cursorTimer) return;
  cursorFrame = requestAnimationFrame(flushCursor);
};
const clearRemoteCursor = () => {
  pendingCursor = null;
  if (cursorFrame) cancelAnimationFrame(cursorFrame);
  if (cursorTimer) clearTimeout(cursorTimer);
  cursorFrame = 0;
  cursorTimer = 0;
  lastCursorKey = 'null';
  bridge.sendCursor(null);
};
el('canvas').addEventListener('pointerleave', clearRemoteCursor);
// WebKit may pair its compatibility mousemove stream with mouseleave rather
// than pointerleave. Sending null twice is safe and prevents a cursor from
// sticking at the canvas edge.
el('canvas').addEventListener('mouseleave', clearRemoteCursor);

// Selection, active slide, editing element: edge-triggered from store changes.
let lastPresenceKey = '';
function publishPresence(): void {
  const { deck, slideIndex, slideSelection, selection } = store.get();
  const state = {
    activeSlideId: deck.slides[slideIndex]?.id ?? null,
    selectedSlideIds: [...slideSelection],
    selectedElementIds: [...selection],
    editingElementId: canvas.editingElementId(),
  };
  const key = JSON.stringify(state);
  if (key === lastPresenceKey) return;
  lastPresenceKey = key;
  bridge.sendPresence(state);
}
let chatDeck = store.get().deck;
let chatSlideIndex = store.get().slideIndex;
store.subscribe(() => {
  publishPresence();
  presenceBar.refresh();
  // Slide numbers in the chat follow the deck; skip the work on selection churn.
  const { deck, slideIndex } = store.get();
  if (deck !== chatDeck || slideIndex !== chatSlideIndex) {
    // The offline copy keeps the deck, and downloads outward from the slide shown.
    if (deck !== chatDeck) offline?.deckChanged();
    else offline?.slideChanged();
    chatDeck = deck;
    chatSlideIndex = slideIndex;
    chatPanel.refresh();
  }
  syncSlideSelectionContext();
  renderStatus();
});
const inspectorRefresh = canvas.onTextEditModeChange;
canvas.onTextEditModeChange = (elementId) => {
  inspectorRefresh?.(elementId);
  publishPresence();
};

/* --- toolbar, tabs, status -------------------------------------------------- */

/**
 * navigator.clipboard only exists in secure contexts; joiners load this page
 * over plain http on the LAN, so fall back to the legacy execCommand path.
 */
/** The Agent prompt for this deck as it is titled now. */
function currentAgentPrompt(): string {
  return agentConnectPrompt({
    origin: location.origin,
    deckId: deckId!,
    title: welcomed ? store.get().deck.title : deckId!,
    participantId: agentPanelBrowserApi?.participantId ?? '',
  });
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const scratch = document.createElement('textarea');
  scratch.value = text;
  scratch.style.position = 'fixed';
  scratch.style.opacity = '0';
  document.body.append(scratch);
  scratch.select();
  const ok = document.execCommand('copy');
  scratch.remove();
  if (!ok) throw new Error('copy rejected');
}

/**
 * Open the print tab for the live deck.
 *
 * The pages are built from `/api/deck`, so the export is whatever every
 * collaborator currently sees — there is nothing local to flush first.
 */
async function exportPdf(): Promise<void> {
  const choice = await showPdfExportDialog({
    options: variantOptions(store.document), activeId: store.activeVariantId,
  });
  if (!choice) return;
  const query = new URLSearchParams({
    deck: deckId!,
    mode: choice.includeEachBuildStage ? 'every' : 'final',
  });
  for (const id of choice.variantIds ?? []) query.append('variant', id);
  const tab = window.open(`./print.html?${query.toString()}`, '_blank');
  if (!tab) {
    setStatusMessage('PDF export needs a new tab — allow pop-ups for this site and try again.');
    return;
  }
  setStatusMessage('Preparing the PDF in a new tab…');
}

/**
 * Present the deck, honouring a multi-slide rail selection as a bounded run
 * exactly as the desktop app does: a selection of two or more slides starts at
 * the first and ends the show after the last.
 */
function startPresentation(speakerView = false): void {
  // present.html and its bundle are served by the collab server; with the
  // server gone the iframe loads them from the offline copy (sw.ts), and the
  // deck's files from there too. Without a complete copy it would show a
  // white overlay, or slides missing their pictures: refuse with the reason.
  if (!connected && !offline?.ready()) {
    // Say what is missing when it is the offline copy, not just the server.
    const copy = offline?.statusText() ?? '';
    setStatusMessage(copy && copy !== 'Available offline'
      ? `${PRESENT_NEEDS_SERVER} This browser does not hold the whole talk (${copy.charAt(0).toLowerCase()}${copy.slice(1)}).`
      : PRESENT_NEEDS_SERVER);
    connectionNotice.showDisconnected();
    return;
  }
  const { deck, slideIndex, slideSelection } = store.get();
  const range = rangeForSlideSelection(deck.slides, slideSelection);
  if (!deck.slides.slice(range?.start, range ? range.end + 1 : undefined).some((slide) => !slide.skipped)) {
    setStatusMessage('Show at least one slide in the current selection before presenting.');
    return;
  }
  const variantId = store.activeVariantId;
  void startPresenting(
    deckId!,
    range?.start ?? slideIndex,
    () => ({ deck: store.document, themeCss: cssEditor.getValue(), hostClientId: bridge.clientId }),
    {
      endSlideIndex: range?.end,
      variantId,
      speakerView,
      onStatus: setStatusMessage,
      // Leave the show where it was, not where it started.
      onEnd: (slideId, presentedVariant) => {
        if (presentedVariant) store.switchVariant(presentedVariant);
        const index = store.get().deck.slides.findIndex((slide) => slide.id === slideId);
        if (index >= 0) store.selectSlide(index);
      },
    },
  );
}

/**
 * The desktop app's self-contained web bundle, built by the server from the
 * live session and delivered as a zip.
 *
 * The bundle is streamed rather than buffered — a deck's video is most of its
 * bytes — so the browser cannot report a failure once the download starts.
 * Hence the probe: the one thing that can go wrong (a server without the built
 * export player) is settled before any bytes move.
 */
async function exportWeb(): Promise<void> {
  const variants = variantOptions(store.document);
  const choice = variants.length > 1
    ? await showWebExportDialog({ options: variants, activeId: store.activeVariantId })
    : undefined;
  if (choice === null) return;
  const query = new URLSearchParams({ deck: deckId! });
  for (const id of choice?.variantIds ?? []) query.append('variant', id);
  if (choice) query.set('quality', choice.quality);
  const refusal = await runOperation('Checking the web export…', async () => {
    const probe = await fetch(`/api/export/web?${query}&probe=1`);
    if (probe.ok) return null;
    const body = await probe.json().catch(() => null) as { error?: string } | null;
    return body?.error ?? `HTTP ${probe.status}`;
  });
  if (refusal !== null) {
    setStatusMessage(`Web export unavailable: ${refusal}`);
    return;
  }
  const link = document.createElement('a');
  link.href = `/api/export/web?${query}`;
  link.download = `${deckId}-web.zip`;
  link.click();
  // A browser download reports its own progress and completion, and nothing
  // here is told when it finishes — so say what is happening and stop there
  // rather than leaving a spinner that could never be cleared.
  setStatusMessage('Building the web export — the download starts when the server is done.');
}

/* --- renaming the open deck -------------------------------------------------- */

let deckNameField: DeckNameField | null = null;

/**
 * Renaming is the deck owner's (or the admin's) call, and never a joiner's in
 * a hosted session, where the desktop app owns the folder. The server checks
 * the same rules; this only decides whether the name invites a click.
 */
function canRenameDeck(): boolean {
  if (serverConfig.hosted) return false;
  if (!serverConfig.access) return true;
  return serverConfig.access.deckRole === 'owner';
}

/**
 * Rename the open presentation: its folder and its title change together
 * (the server keeps them one name). The deck's id is its folder path, so this
 * moves the deck; the server tells every peer in the room — this tab included
 * — where it went, and everyone follows (followDeck). Resolves once the
 * server has done it; rejects with its reason otherwise.
 */
async function renameDeck(name: string): Promise<void> {
  const body = await runOperation(`Renaming the presentation to “${name}”…`, async () => {
    const response = await fetch(
      `/api/decks/rename?deck=${encodeURIComponent(deckId!)}&name=${encodeURIComponent(name)}`,
      { method: 'POST' },
    );
    const answer = await response.json().catch(() => null) as { id?: string; title?: string; error?: string } | null;
    if (!response.ok || !answer?.id) throw new Error(answer?.error ?? `HTTP ${response.status}`);
    return answer as { id: string; title?: string };
  });
  // The socket usually brings the news first; whichever arrives first wins.
  followDeck(body.id, body.title ?? name, 0);
}

/** Carried across the reload to the renamed deck, for its status line. */
const RENAMED_KEY = 'deckwerk.collab-renamed';
let followingDeck = false;

/**
 * Go to the deck's new id. Every deck-scoped route, the socket, the agent
 * panel and the asset URLs are keyed by the id this page loaded with, so the
 * simplest correct move is the deck picker's: load the page again under the
 * new one. The editor view (slide, selection) rides along in `?view=`, and
 * `replace` keeps Back from returning to an id that is gone.
 */
function followDeck(nextId: string, title: string, unsent: number): void {
  if (followingDeck) return;
  if (nextId === deckId) {
    // Only the title changed; that arrives as an ordinary edit.
    setStatusMessage(`Renamed to “${title}”`);
    return;
  }
  followingDeck = true;
  bridge.close();
  const params = new URLSearchParams(location.search);
  params.set('deck', nextId);
  params.set('view', encodeEditorView(captureEditorView(store)));
  try {
    sessionStorage.setItem(RENAMED_KEY, JSON.stringify({ deckId: nextId, title, unsent }));
  } catch {
    // Storage unavailable: the new page simply opens without the note.
  }
  location.replace(`${location.pathname}?${params.toString()}${location.hash}`);
}

/** The note followDeck left for this page, if it is the deck it renamed to. */
function takeRenamedNote(): string | null {
  try {
    const raw = sessionStorage.getItem(RENAMED_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(RENAMED_KEY);
    const note = JSON.parse(raw) as { deckId?: string; title?: string; unsent?: number };
    if (note.deckId !== deckId || typeof note.title !== 'string') return null;
    const lost = note.unsent ?? 0;
    return `Renamed to “${note.title}”`
      + (lost === 1 ? ' — 1 change made during the rename could not be saved.' : '')
      + (lost > 1 ? ` — ${lost} changes made during the rename could not be saved.` : '');
  } catch {
    return null;
  }
}

function buildToolbar(): void {
  const bar = el('toolbar');
  bar.replaceChildren();

  const left = document.createElement('div');
  left.className = 'bar-group';
  const divider = (): HTMLElement => {
    const line = document.createElement('span');
    line.className = 'bar-divider';
    line.setAttribute('aria-hidden', 'true');
    return line;
  };
  deckNameField = createDeckNameField({
    deckId: deckId!,
    editable: canRenameDeck(),
    rename: renameDeck,
    onError: (message) => setStatusMessage(`Rename failed: ${message}`),
  });
  const tutorial = serverConfig.tutorial ?? null;
  const deckWerkButton = createDeckWerkButton(tutorial ? {
    // The person's agent reads the server's feature reference and links the
    // shared tutorial; nothing about this deck goes into the prompt.
    askAgentPrompt: async () => askAgentPrompt({
      kind: 'server',
      origin: location.origin,
      featuresUrl: new URL(tutorial.featuresPath, location.origin).href,
      tutorialUrl: tutorialUrl(),
    }),
    onStatus: setStatusMessage,
  } : {});
  left.append(deckWerkButton, deckNameField.element, createHistoryButton(historyHost), divider());
  const fileActions = document.createElement('span');
  fileActions.className = 'toolbar-expanded-file-actions';
  const compactFileEntries: ToolbarPickerEntry[] = [];
  // In a hosted session the server pins one deck; switching, creating or
  // importing presentations is the host's business, not a joiner's.
  if (!serverConfig.hosted) {
    // New and imported presentations land beside the open one, so working
    // inside a folder keeps working inside it.
    const here = folderOf(deckId ?? '');
    const createDeck = (): void => {
      void createDeckOnServer(here).catch((error) =>
        setStatusMessage(`Create failed: ${error instanceof Error ? error.message : error}`));
    };
    const openDeck = (): void => showDeckPicker({
      dismissable: true,
      onStatus: setStatusMessage,
      access: serverConfig.access ?? null,
    });
    const importEntries = [
      { label: 'Keynote…', action: () => importKeynoteToServer(setStatusMessage, here) },
      { label: 'PowerPoint…', action: () => importPowerPointToServer(setStatusMessage, here) },
    ];
    fileActions.append(
      barButton('New', () => {
        createDeck();
      }),
      tutorial
        ? createToolbarSplitButton('Open', openDeck, [{ label: 'Tutorial', action: openServerTutorial }])
        : barButton('Open', openDeck),
      createToolbarPicker('Import…', importEntries),
    );
    compactFileEntries.push(
      {
        label: 'Presentation',
        options: [
          { label: 'New', action: createDeck },
          { label: 'Open…', action: openDeck },
          ...(tutorial ? [{ label: 'Tutorial', action: openServerTutorial }] : []),
        ],
      },
      { label: 'Import', options: importEntries },
    );
  }
  // In collaboration the deck archive comes straight off the server (which
  // flushes the live session before streaming it), while PDF is produced in a
  // print tab: the headless server has no Chromium of its own, so the
  // browser's own "Save as PDF" stands in for the desktop app's printToPDF.
  const downloadDeck = (): void => {
    const link = document.createElement('a');
    link.href = `/api/download?deck=${encodeURIComponent(deckId!)}`;
    link.download = `${deckId}.zip`;
    link.click();
  };
  const saveEntries: ToolbarPickerEntry[] = [
    {
      label: 'Deck archive (.zip)…',
      action: downloadDeck,
    },
    {
      label: 'Lossy export',
      options: [
        { label: 'PDF…', action: () => void exportPdf() },
        { label: 'Web…', action: () => void exportWeb() },
      ],
    },
  ];
  fileActions.append(createToolbarPicker('Save As…', saveEntries, { deckOnly: true }));
  compactFileEntries.push({
    label: 'Save and export',
    options: [
      {
        label: 'Deck archive (.zip)…',
        action: downloadDeck,
      },
      { label: 'Export PDF…', action: () => void exportPdf() },
      { label: 'Export Web…', action: () => void exportWeb() },
    ],
  });
  const compactFile = createToolbarPicker('File', compactFileEntries, { deckOnly: true });
  compactFile.classList.add('toolbar-compact-file-action');
  left.append(fileActions, compactFile, createVariantControl(store, () => canvas.endTextEditing(), rail));

  const mid = document.createElement('div');
  mid.className = 'bar-group bar-center';
  mid.append(
    // Straight into the new box, its placeholder selected: typing replaces it.
    createTextInsertPicker({
      textBox: () => canvas.beginTextEdit(insertText(store).id),
      // A starter listing, selected, so typing replaces it.
      codeBlock: () => { canvas.beginCodeEdit(insertCode(store).id, 'all'); },
    }),
    createShapeInsertPicker(store),
    createPenButton(canvas),
    createTableInsertPicker(store),
    createMediaButton(mediaHost),
  );

  const right = document.createElement('div');
  right.className = 'bar-group bar-right';
  const secondaryActions = document.createElement('span');
  secondaryActions.className = 'toolbar-expanded-secondary-actions';
  const compactSecondaryEntries: ToolbarPickerEntry[] = [];
  // Access-controlled server: the sharing dialog handles both cases — owners
  // and the admin get controls, everyone else a read-only summary.
  if (serverConfig.access) {
    const share = (): void => showShareDialog(deckId!, setStatusMessage);
    secondaryActions.append(barButton('Share…', share));
    compactSecondaryEntries.push({ label: 'Share…', action: share });
  }
  if (serverConfig.agentPanel?.enabled) {
    const local = serverConfig.agentPanel.personal || serverConfig.agentPanel.mode === 'local';
    // A person's own agent: the click copies the prompt that has the agent
    // connect itself, and opens the panel that shows when it has.
    const toggleAgentPanel = (): void => {
      if (!agentPanel) return;
      if (!local) {
        agentPanel.toggle();
        return;
      }
      if (!agentPanel.element.hidden) {
        agentPanel.hide();
        return;
      }
      agentPanel.setConnectCommand(currentAgentPrompt());
      void agentPanel.copyConnectCommand().then((copied) => setStatusMessage(copied
        ? 'Agent prompt copied — paste it into your agent, and it connects itself to this deck.'
        : 'Could not copy the agent prompt — select it in the Agent panel and copy it from there.'));
    };
    const agentLabel = local ? 'Agent…' : 'Shared Agent';
    const agent = barButton(
      agentLabel,
      toggleAgentPanel,
    );
    agent.id = 'agent-chat-trigger';
    secondaryActions.append(agent);
    compactSecondaryEntries.push({ label: agentLabel, action: toggleAgentPanel });
  }
  if (serverConfig.hosted) {
    const copyInviteLink = (): void => {
      const base = serverConfig.urls.find((u) => !u.includes('127.0.0.1')) ?? serverConfig.urls[0];
      if (!base) {
        setStatusMessage('No invite link available');
        return;
      }
      const link = `${base}?deck=${encodeURIComponent(deckId!)}`;
      void copyText(link).then(
        () => setStatusMessage('Invite link copied'),
        () => setStatusMessage(`Could not copy — invite: ${link}`),
      );
    };
    secondaryActions.append(barButton('Copy Invite Link', copyInviteLink));
    compactSecondaryEntries.push({ label: 'Copy Invite Link', action: copyInviteLink });
  }
  // In a hosted session the desktop app's own window is the only loopback
  // client, so hosted + loopback identifies the host. The server enforces the
  // same rule on /api/end; this only decides whether to show the button.
  const isHost = serverConfig.hosted
    && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
  let compactSecondary: HTMLElement | null = null;
  if (isHost) {
    const requestEndCollaboration = (anchor: HTMLButtonElement): void => {
      openEndCollaborationPopover(anchor, () => {
        void fetch('/api/end', { method: 'POST' }).catch((error) =>
          setStatusMessage(`Could not end the session: ${error instanceof Error ? error.message : error}`));
      });
    };
    const endCollaboration = barButton(
      'End collaboration',
      () => requestEndCollaboration(endCollaboration),
      'danger',
    );
    endCollaboration.id = 'end-collaboration-trigger';
    secondaryActions.append(endCollaboration);
    compactSecondaryEntries.push({
      label: 'End collaboration',
      action: () => requestEndCollaboration(
        compactSecondary?.querySelector<HTMLButtonElement>('.shape-menu-trigger') ?? endCollaboration,
      ),
    });
  }
  // The editor on a phone is a choice somebody made; offer the way back.
  if (isPhone()) {
    compactSecondaryEntries.push({
      label: 'Phone view',
      action: () => {
        rememberShell('mobile');
        location.assign(shellUrl('mobile'));
      },
    });
  }
  if (compactSecondaryEntries.length > 0) {
    compactSecondary = createToolbarPicker('More', compactSecondaryEntries);
    compactSecondary.classList.add('toolbar-compact-secondary-action');
  }
  right.append(
    presenceBar.element,
    divider(),
    secondaryActions,
    ...(compactSecondary ? [compactSecondary] : []),
    createToolbarSplitButton(
      'Present',
      () => startPresentation(),
      [{ label: 'Present in Speaker View', action: () => startPresentation(true) }],
      { variant: 'primary', menuLabel: 'Presentation options' },
    ),
  );

  bar.append(left, mid, right);
  installResponsiveToolbar(bar);
}

const PANELS = [
  { id: 'inspector', label: 'Props' },
  { id: 'themePanel', label: 'Design' },
  { id: 'timeline', label: 'Build' },
  { id: 'chat', label: 'Chat' },
] as const;

/** Tabs that stay open while several slides are selected: they are not about one slide. */
const DECK_LEVEL_PANELS: ReadonlySet<string> = new Set(['themePanel', 'inspector', 'chat']);

let activePanelId = 'inspector';

function buildTabs(): void {
  const tabs = el('side-tabs');
  tabs.replaceChildren();
  for (const panel of PANELS) {
    const b = document.createElement('button');
    b.textContent = panel.label;
    b.dataset.panel = panel.id;
    b.addEventListener('click', () => showPanel(panel.id));
    tabs.appendChild(b);
  }
  showPanel('inspector');
}

function showPanel(id: string): void {
  if (store.get().slideSelection.size > 1 && !DECK_LEVEL_PANELS.has(id)) return;
  activePanelId = id;
  for (const panel of PANELS) el(panel.id).hidden = panel.id !== id;
  for (const b of el('side-tabs').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.panel === id);
  }
  if (id === 'inspector') inspector.render();
  if (id === 'themePanel') el('themePanel').scrollTop = 0;
  if (id !== 'themePanel') designWorkspace.hide();
  rail.setDesignLabels(id === 'themePanel');
  canvas.setBuildBadgesVisible(id === 'timeline');
}

/** Multi-slide selection is a deck-level editing context: Theme and Props apply. */
function syncSlideSelectionContext(): void {
  const count = store.get().slideSelection.size;
  const multiple = count > 1;
  for (const button of el('side-tabs').querySelectorAll<HTMLButtonElement>('button')) {
    button.disabled = multiple && !DECK_LEVEL_PANELS.has(button.dataset.panel ?? '');
  }
  if (multiple && !DECK_LEVEL_PANELS.has(activePanelId)) {
    showPanel('themePanel');
  }
  themePanel.syncScope(count);
}

function renderStatus(): void {
  const { deck, slideIndex, slideSelection, selection, dirty } = store.get();
  const bits = [
    connectionState,
    deck.title,
    `slide ${slideIndex + 1}/${deck.slides.length}`,
  ];
  if (slideSelection.size > 1) bits.push(`${slideSelection.size} slides selected`);
  if (selection.size > 0) bits.push(`${selection.size} selected`);
  if (dirty) bits.push('syncing…');
  const offlineText = offline?.statusText();
  if (offlineText) bits.push(offlineText);
  document.documentElement.dataset.offline = offline?.status().state ?? 'unavailable';
  if (statusMessage) bits.push(statusMessage);
  // In a hosted session, keep the invite address visible so anyone at the
  // machine can read it out — the LAN/tailscale URL, not loopback.
  if (serverConfig.hosted) {
    const invite = serverConfig.urls.find((u) => !u.includes('127.0.0.1')) ?? serverConfig.urls[0];
    if (invite) bits.push(`invite: ${invite}`);
  }
  if (serverConfig.agentPanel?.enabled) bits.push('your filesystem agent can connect from Agent…');
  el('status').textContent = bits.join('  ·  ');
  el('status').dataset.busy = statusBusy ? 'true' : 'false';
  el('status').setAttribute('aria-busy', String(statusBusy));
}

// The toolbar depends on whether this is a hosted session; one round-trip
// before first paint of the buttons keeps New/Open/Import from flashing in.
void fetchServerConfig(deckId).then((config) => {
  serverConfig = config;
  if (serverUnanswered) void openOfflineCopy();
  if (config.agentPanel?.enabled && !agentPanel) {
    agentPanelBrowserApi = createAgentPanelApi(deckId!);
    const local = config.agentPanel.mode === 'local';
    agentPanel = new AgentPanel({
      api: agentPanelBrowserApi.api,
      currentDeckPath: () => deckId,
      title: config.agentPanel.name,
      connectCommand: currentAgentPrompt(),
    });
    // The bridge a person starts from that panel pairs with this browser's
    // selection through the participant id announced in the hello.
    if (local) bridge.setParticipant(agentPanelBrowserApi.participantId);
  }
  buildToolbar();
  renderStatus();
  // Connect only after the config answers whether the server assigns names
  // (access control) or the client supplies one (possibly via a prompt).
  if (!config.access) {
    const name = userName();
    if (name) bridge.setName(name);
    else {
      askUserName((chosen) => {
        localStorage.setItem('collab-name', chosen);
        bridge.rename(chosen);
      });
    }
  }
  bridge.connect();
});
buildTabs();
syncSlideSelectionContext();
renderStatus();
const renamedNote = takeRenamedNote();
if (renamedNote) setStatusMessage(renamedNote);

// Console access for debugging and driving a session from devtools.
Object.assign(window, { store, canvas, rail, bridge });
window.addEventListener('beforeunload', () => agentPanelBrowserApi?.close());
