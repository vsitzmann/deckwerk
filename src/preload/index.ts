import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { Deck } from '@shared/deck.js';
import type { DeckHistoryDocument } from '@shared/deckHistory.js';
import type { ClipboardReadResult, ClipboardWriteRequest } from '@shared/clipboard.js';
import type { ClipboardImageSource } from '@shared/clipboardImages.js';
import { IPC } from '@shared/ipc.js';
import { DECK_ASSET_IPC, type DeckAssetListing, type DeckAssetTrashResult } from '@shared/mediaIndex.js';
import {
  UPDATE_IPC,
  type UpdateCheckResult,
  type UpdateDownloadResult,
  type UpdateFlushReply,
  type UpdateInstallResult,
  type UpdateRelease,
  type UpdateState,
} from '@shared/updates.js';
import type {
  AgentContextDraft,
  AgentPanelState,
  AgentSessionConnection,
  AgentSessionState,
  AgentRequest,
  AssetImportProgress,
  AgentResponse,
  AuthoredHtmlFile,
  CollabStartRequest,
  DeckSession,
  DeckSessionSnapshot,
  DeckHistorySession,
  ImportedAsset,
  PresentationImportResult,
  MediaInfo,
  OperationProgress,
  PdfExportRequest,
  PresentationCommand,
  PresentationState,
  PresentOptions,
  RasterResult,
  RecentDeckEntry,
  RemoteDeckBinding,
  RemoteListingResult,
  RemoteLocalCopy,
  RemoteServerEntry,
  RemoteServerInfo,
  RemoteUploadRequest,
  RemoteUploadResult,
  RasterSaveRequest,
  RasterTarget,
  DisplayInfo,
  TrimProgress,
  TrimRequest,
  TrimResult,
  VideoPosterRequest,
  VideoPosterResult,
  WebExportRequest,
  ImportedMeshPage,
  ShowSlideRequest,
  TutorialInfo,
} from '@shared/ipc.js';

/**
 * Which deck this window's `deck://` asset URLs resolve to.
 *
 * Several presentations can be open at once, and an asset request carries no
 * window identity, so the URL itself has to name the deck. The key is fetched
 * synchronously here — `assetUrl` is called during the first render — and
 * refreshed whenever this window's document changes.
 */
let deckKey: string = (() => {
  try {
    return String(ipcRenderer.sendSync(IPC.deckKeyGet) ?? 'no-deck');
  } catch {
    return 'no-deck';
  }
})();
ipcRenderer.on(IPC.deckKey, (_e, key: string) => {
  deckKey = key;
});

/**
 * The renderer's entire view of the outside world. Context isolation is on and
 * nodeIntegration is off, so this surface is deliberately small and explicit.
 */
const api = {
  /** Zoom this window's chrome: DeckWerk menu → Interface size (uiScale.ts). */
  setUiScale: (factor: number): void => {
    if (Number.isFinite(factor) && factor > 0) webFrame.setZoomFactor(factor);
  },
  /** A PNG data URL of this window as it looks now; null if it could not be read. */
  captureWindow: (): Promise<string | null> => ipcRenderer.invoke(IPC.windowCapture),
  /**
   * Null when the author cancelled, and also when the deck opened in a window
   * of its own because this window already held a presentation. Either way
   * this window keeps what it has.
   */
  newDeck: (operationId?: string): Promise<DeckSession | null> =>
    ipcRenderer.invoke(IPC.deckNew, operationId),
  openDeck: (operationId?: string): Promise<DeckSession | null> =>
    ipcRenderer.invoke(IPC.deckOpen, operationId),
  getDeck: (): Promise<DeckSession | null> => ipcRenderer.invoke(IPC.deckGet),
  /** Null when the tutorial opened in a window of its own (or was already open there). */
  openTutorial: (operationId?: string, slideId?: string): Promise<DeckSession | null> =>
    ipcRenderer.invoke(IPC.tutorialOpen, operationId, slideId),
  tutorialInfo: (): Promise<TutorialInfo> => ipcRenderer.invoke(IPC.tutorialInfo),
  /** Null when this installation has no tutorial to point an agent at. */
  tutorialPrompt: (): Promise<string | null> => ipcRenderer.invoke(IPC.tutorialPrompt),
  tutorialShippedDeck: (): Promise<Deck> => ipcRenderer.invoke(IPC.tutorialShippedDeck),
  /** The slide a tutorial link asked this deck to open on, if any; asked once per open. */
  takeShowSlide: (dir: string): Promise<string | null> => ipcRenderer.invoke(IPC.deckTakeShowSlide, dir),
  /** Null when the deck went to a window of its own instead of this one. */
  openDeckPath: (dir: string): Promise<DeckSession | null> =>
    ipcRenderer.invoke(IPC.deckOpenPath, dir),
  saveDeck: (dir: string, deck: Deck): Promise<void> =>
    ipcRenderer.invoke(IPC.deckSave, dir, deck),
  syncDeckSnapshot: (snapshot: DeckSessionSnapshot): Promise<void> =>
    ipcRenderer.invoke(IPC.deckSyncSnapshot, snapshot),
  saveDeckAs: (operationId?: string): Promise<DeckSession | null> =>
    ipcRenderer.invoke(IPC.deckSaveAs, operationId),
  loadDeckHistory: (dir: string): Promise<DeckHistorySession> =>
    ipcRenderer.invoke(IPC.deckHistoryLoad, dir),
  saveDeckHistory: (dir: string, history: DeckHistoryDocument): Promise<void> =>
    ipcRenderer.invoke(IPC.deckHistorySave, dir, history),

  loadTheme: (): Promise<string> => ipcRenderer.invoke(IPC.deckLoadTheme),
  saveTheme: (css: string): Promise<void> => ipcRenderer.invoke(IPC.deckSaveTheme, css),

  /**
   * The element/slide clipboard rides the OS pasteboard under a private
   * format, which is what lets copy/paste cross into another running instance
   * of this app. Write attaches asset paths; read re-imports them.
   */
  writeClipboard: (request: ClipboardWriteRequest): Promise<void> =>
    ipcRenderer.invoke(IPC.clipboardWrite, request),
  readClipboard: (): Promise<ClipboardReadResult | null> =>
    ipcRenderer.invoke(IPC.clipboardRead),

  importAssets: (paths: string[], progressToken?: string): Promise<ImportedAsset[]> =>
    ipcRenderer.invoke(IPC.assetImport, paths, progressToken),
  /**
   * Import dropped Files. Electron resolves them to filesystem paths; the
   * browser collab client replaces this whole api object with one that
   * uploads the bytes instead — the drop handler prefers this method so both
   * environments share one code path. `progressToken` keys the progress
   * events pushed back over onAssetImportProgress.
   */
  importAssetFiles: (files: File[], progressToken?: string): Promise<ImportedAsset[]> =>
    ipcRenderer.invoke(
      IPC.assetImport,
      files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
      progressToken,
    ),
  /**
   * Turn dropped 3D models (.glb, .gltf, .obj) into one interactive page in
   * the deck, ready for a web element. The browser collab client uploads the
   * bytes instead (netApi.ts).
   */
  importMeshFiles: (files: File[]): Promise<ImportedMeshPage> =>
    ipcRenderer.invoke(
      IPC.meshImport,
      files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
    ),
  /**
   * Import an image that a drag or a paste only pointed at — a remote URL or
   * an inline `data:` payload. The renderer cannot fetch cross-origin bytes
   * itself, so the main process goes and gets them.
   */
  importImageUrl: (source: ClipboardImageSource): Promise<ImportedAsset | null> =>
    ipcRenderer.invoke(IPC.assetImportUrl, source),
  onAssetImportProgress: (fn: (p: AssetImportProgress) => void): (() => void) =>
    on(IPC.assetImportProgress, fn),
  probeAsset: (src: string): Promise<MediaInfo> =>
    ipcRenderer.invoke(IPC.assetProbe, src),
  /**
   * Save the untouched file behind an image or video src where the author
   * picks; the saved path, or null when they cancel the panel.
   */
  saveOriginalAsset: (src: string, operationId?: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.assetSaveOriginal, src, operationId),
  /**
   * One frame of a deck video as an image URL, cut in the main process, so a
   * thumbnail never has to open a video pipeline in this window.
   */
  videoPoster: (req: VideoPosterRequest): Promise<VideoPosterResult> =>
    ipcRenderer.invoke(IPC.videoPoster, req),
  /** The Media panel: every file in the deck's assets/ and what refers to it. */
  listDeckAssets: (): Promise<DeckAssetListing> => ipcRenderer.invoke(DECK_ASSET_IPC.list),
  /** Move unused asset files to the system Trash, rechecked against `deck` and the saved deck. */
  trashDeckAssets: (files: string[], deck: Deck): Promise<DeckAssetTrashResult> =>
    ipcRenderer.invoke(DECK_ASSET_IPC.trash, files, deck),

  /**
   * A dropped File carries no usable path once context isolation is on;
   * `webUtils.getPathForFile` is the supported way to recover it, and it must
   * be called here in the preload where the Electron module exists.
   */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),

  importKeynote: (operationId?: string): Promise<PresentationImportResult | null> =>
    ipcRenderer.invoke(IPC.keynoteImport, operationId),
  importPowerPoint: (operationId?: string): Promise<PresentationImportResult | null> =>
    ipcRenderer.invoke(IPC.pptxImport, operationId),
  exportBundle: (request: WebExportRequest = {}, operationId?: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.exportBundle, request, operationId),
  exportPdf: (request: PdfExportRequest = {}, operationId?: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.exportPdf, request, operationId),
  onOperationProgress: (fn: (p: OperationProgress) => void): (() => void) =>
    on(IPC.operationProgress, fn),
  pdfReady: (jobId: string): void => ipcRenderer.send(IPC.exportPdfReady, jobId),
  exportHtml: (slideIds: string[]): Promise<string> => ipcRenderer.invoke(IPC.htmlExport, slideIds),
  publishAgentContext: (context: AgentContextDraft): Promise<void> =>
    ipcRenderer.invoke(IPC.agentContextPublish, context),
  respondAgentRequest: (response: AgentResponse): void =>
    ipcRenderer.send(IPC.agentResponse, response),
  getAgentPanelState: (): Promise<AgentPanelState> =>
    ipcRenderer.invoke(IPC.agentPanelGetState),

  /** Deck servers (remoteDecks.ts): the list, the decks on one, opening one as a mirror. */
  remoteServers: (): Promise<RemoteServerEntry[]> => ipcRenderer.invoke(IPC.remoteServers),
  addRemoteServer: (url: string, name?: string): Promise<RemoteServerEntry & { info: RemoteServerInfo }> =>
    ipcRenderer.invoke(IPC.remoteServerAdd, url, name),
  removeRemoteServer: (id: string): Promise<void> => ipcRenderer.invoke(IPC.remoteServerRemove, id),
  remoteServerInfo: (serverId: string): Promise<RemoteServerInfo> => ipcRenderer.invoke(IPC.remoteServerInfo, serverId),
  remoteListing: (serverId: string): Promise<RemoteListingResult> => ipcRenderer.invoke(IPC.remoteListing, serverId),
  /** Put the open deck (`dir`) on a server; its folder then mirrors the server deck. */
  uploadDeckToServer: (dir: string, request: RemoteUploadRequest, operationId?: string): Promise<RemoteUploadResult> =>
    ipcRenderer.invoke(IPC.remoteUpload, dir, request, operationId),
  /** The decks opened last, newest first. */
  recentDecks: (): Promise<RecentDeckEntry[]> => ipcRenderer.invoke(IPC.recentDecks),
  openRemoteDeck: (
    serverId: string,
    deckId: string,
    operationId?: string,
    options?: { offline?: boolean },
  ): Promise<DeckSession | null> => ipcRenderer.invoke(IPC.remoteOpen, serverId, deckId, operationId, options),
  remoteLocalCopies: (serverId: string): Promise<RemoteLocalCopy[]> => ipcRenderer.invoke(IPC.remoteLocalCopies, serverId),
  remoteBinding: (dir: string): Promise<RemoteDeckBinding | null> => ipcRenderer.invoke(IPC.remoteBinding, dir),
  saveRemoteBaseline: (dir: string, baseline: { deck: Deck; themeCss: string; seq: number }): Promise<void> =>
    ipcRenderer.invoke(IPC.remoteBaselineSave, dir, baseline),
  syncRemoteFiles: (dir: string): Promise<void> => ipcRenderer.invoke(IPC.remoteFilesSync, dir),
  fetchRemoteAssets: (dir: string, deck: Deck): Promise<string[]> => ipcRenderer.invoke(IPC.remoteAssetsFetch, dir, deck),

  /** Start sharing while keeping this native editor connected as the host. */
  startCollab: (opts: CollabStartRequest): Promise<AgentSessionConnection> =>
    ipcRenderer.invoke(IPC.collabStart, opts),
  /** Keep this native editor visible while it joins the agent's live session. */
  startAgentSession: (view: CollabStartRequest): Promise<AgentSessionConnection> =>
    ipcRenderer.invoke(IPC.agentSessionStart, view),
  endAgentSession: (): Promise<void> => ipcRenderer.invoke(IPC.agentSessionEnd),
  onAgentSessionState: (fn: (state: AgentSessionState) => void): (() => void) =>
    on(IPC.agentSessionState, fn),

  listDisplays: (): Promise<DisplayInfo[]> => ipcRenderer.invoke(IPC.displayList),
  present: (slideIndex: number, options?: PresentOptions): Promise<void> =>
    ipcRenderer.invoke(IPC.presentOpen, slideIndex, options),
  sendPresentCommand: (command: PresentationCommand): void =>
    ipcRenderer.send(IPC.presentCommand, command),
  publishPresentState: (state: PresentationState): void =>
    ipcRenderer.send(IPC.presentState, state),
  onPresentCommand: (fn: (command: PresentationCommand) => void): (() => void) =>
    on(IPC.presentCommand, fn),
  onPresentState: (fn: (state: PresentationState) => void): (() => void) =>
    on(IPC.presentState, fn),
  editPresentNotes: (slideId: string, notes: string): void =>
    ipcRenderer.send(IPC.presentNotesEdit, { slideId, notes }),
  onPresentNotesEdit: (fn: (edit: { slideId: string; notes: string }) => void): (() => void) =>
    on(IPC.presentNotesEdit, fn),
  onPresentEnded: (fn: (slideIndex: number) => void): (() => void) =>
    on(IPC.presentEnded, fn),

  openTrim: (payload: { src: string; elementId: string }): Promise<void> =>
    ipcRenderer.invoke(IPC.trimOpen, payload),
  runTrim: (req: TrimRequest): Promise<TrimResult> =>
    ipcRenderer.invoke(IPC.trimRun, req),
  openRaster: (payload: RasterTarget): Promise<void> =>
    ipcRenderer.invoke(IPC.rasterOpen, payload),
  saveRaster: (req: RasterSaveRequest): Promise<RasterResult> =>
    ipcRenderer.invoke(IPC.rasterSave, req),

  /** Deck-relative asset path -> a URL this window can load. */
  assetUrl: (src: string): string =>
    `deck://${deckKey}/${src.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`,

  onDeckState: (fn: (s: DeckSession) => void): (() => void) =>
    on(IPC.deckState, fn),
  onShowSlide: (fn: (request: ShowSlideRequest) => void): (() => void) =>
    on(IPC.deckShowSlide, fn),
  onThemeCss: (fn: (css: string) => void): (() => void) => on(IPC.themeCss, fn),
  onAgentRequest: (fn: (request: AgentRequest) => void): (() => void) =>
    on(IPC.agentRequest, fn),
  onAgentPanelState: (fn: (state: AgentPanelState) => void): (() => void) =>
    on(IPC.agentPanelState, fn),
  /** A file under the deck's `edit/` folder was saved and wants compiling. */
  onHtmlEdit: (fn: (file: AuthoredHtmlFile) => void): (() => void) =>
    on(IPC.htmlEdit, fn),
  /**
   * Write compile-assigned slide ids back into an authoring file — but only
   * if the file still holds `expected`, so a save that raced the compile is
   * never overwritten with a stamped copy of older contents.
   */
  htmlAdopt: (path: string, contents: string, expected: string): Promise<void> =>
    ipcRenderer.invoke(IPC.htmlAdopt, path, contents, expected),
  /** The deck's `notes.md` was saved outside the editor. */
  onSpeakerNotesEdit: (fn: (contents: string) => void): (() => void) =>
    on(IPC.speakerNotesEdit, fn),
  /** Write `notes.md` if it is missing and open it in the system's editor. */
  openSpeakerNotes: (): Promise<string> => ipcRenderer.invoke(IPC.speakerNotesOpen),
  onTrimTarget: (fn: (p: { src: string; elementId: string }) => void): (() => void) =>
    on(IPC.trimOpen, fn),
  onTrimProgress: (fn: (p: TrimProgress) => void): (() => void) =>
    on(IPC.trimProgress, fn),
  onTrimDone: (fn: (r: TrimResult) => void): (() => void) => on(IPC.trimDone, fn),
  onRasterTarget: (fn: (target: RasterTarget) => void): (() => void) =>
    on(IPC.rasterOpen, fn),
  onRasterDone: (fn: (result: RasterResult) => void): (() => void) =>
    on(IPC.rasterDone, fn),

  /**
   * Updating the installed app (src/main/updates.ts). Only the desktop app
   * has this; the browser editor's api leaves it out, and so does its menu.
   */
  updates: {
    state: (): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.state),
    check: (): Promise<UpdateCheckResult> => ipcRenderer.invoke(UPDATE_IPC.check),
    download: (): Promise<UpdateDownloadResult> => ipcRenderer.invoke(UPDATE_IPC.download),
    install: (): Promise<UpdateInstallResult> => ipcRenderer.invoke(UPDATE_IPC.install),
    openReleasePage: (version?: string): Promise<void> =>
      ipcRenderer.invoke(UPDATE_IPC.openReleasePage, version),
    onProgress: (fn: (ratio: number) => void): (() => void) => on(UPDATE_IPC.progress, fn),
    setAutoCheck: (on: boolean): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.setAutoCheck, on),
    /** The automatic check found a newer release. */
    onAvailable: (fn: (release: UpdateRelease) => void): (() => void) => on(UPDATE_IPC.available, fn),
    /** The native app menu's "Check for Updates…". */
    onMenuCheck: (fn: () => void): (() => void) => on(UPDATE_IPC.menuCheck, fn),
    /**
     * Before restarting into an update, the main process asks every editor
     * to save; `fn` saves and says whether it is clean now.
     */
    onFlushRequest: (fn: () => Promise<{ clean: boolean; deckName?: string }>): (() => void) =>
      on<string>(UPDATE_IPC.flush, (token) => {
        void fn()
          .catch(() => ({ clean: false }))
          .then((result) => {
            const reply: UpdateFlushReply = { token, ...result };
            ipcRenderer.send(UPDATE_IPC.flushed, reply);
          });
      }),
  },
};

/** Subscribe to a main-process push, returning an unsubscribe function. */
function on<T>(channel: string, fn: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
}

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
