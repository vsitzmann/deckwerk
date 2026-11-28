import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, watch, type FSWatcher } from 'node:fs';
import { appendFile, chmod, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AGENT_PROTOCOL_VERSION,
  AgentContextSchema,
  AgentRequestSchema,
  applyAgentTransaction,
  authoredScene,
  type AgentContext,
  type AgentOperation,
  type AgentResponse,
} from '@shared/agent.js';
import {
  COLLAB_CLOSE,
  COLLAB_PROTOCOL_VERSION,
  ServerMessageSchema,
  type ClientMessage,
  type PresenceState,
  type ServerMessage,
} from '@shared/collab.js';
import { applyOpsLenient } from '@shared/collabApply.js';
import { parseDeck, type Deck, type Slide } from '@shared/deck.js';
import { diffDecks } from '@shared/deckDiff.js';
import { BIBLIOGRAPHY_FILE } from '@shared/citations.js';
import { renameRetiredFields } from '@shared/fieldAliases.js';
import { adoptAuthoredIds, describeHtmlSync, insertionAnchor, stampPage, type PageStamp } from '@shared/htmlSlides.js';
import { SPEAKER_NOTES_FILE, applySpeakerNotes, serializeSpeakerNotes } from '@shared/speakerNotes.js';
import { AGENT_GUIDE_FILE, AGENT_GUIDE_MARKER, renderAgentGuide } from '../main/agentGuide.js';
import { agentRuntimePaths, atomicJson, deckRevision, replaceFileAtomically } from '../main/agentRuntime.js';
import deckHelperSource from './deckHelper.mjs?raw';
import { ownStop } from './scratch.js';

/**
 * The bridge behind `deckwerk-connect.mjs` and `slide-agent connect`: your
 * own agent, on your own machine, in a live collaboration session — with
 * nothing installed but Node.
 *
 * The headless server runs nobody's agent. Instead this process turns a
 * folder on the participant's computer into the deck root an agent expects:
 * it downloads the deck, keeps `deck.json`, the theme, `notes.md` and
 * `assets/` current as collaborators edit, and stands in for the desktop
 * editor: the file-based request bridge the `slide-agent` CLI uses, the
 * `edit/` watcher, and the selection the person has in their browser. It
 * writes a `./deck` command into the folder that speaks the CLI's verbs over
 * the server's HTTP API, so the brief reads the same as on the desktop.
 *
 * Every change the agent makes locally travels to the server as an ordinary
 * collaboration transaction, attributed to "<name> · agent" in everyone's
 * History. Saved pages in `edit/` are compiled by the server — the machine
 * that already has the browser — so this process bundles no browser at all.
 *
 * It deliberately does not choose or start an agent unless the person passes
 * `--agent`: the normal flow is to keep this bridge running and point an
 * already-running filesystem agent at the mirrored deck root.
 */

export const MIRROR_MARKER_FILE = '.deckwerk-mirror.json';
export const SELECTION_FILE = '.deckwerk-selection.json';
export const HELPER_FILE = 'deck';
const BRIDGE_LOG_FILE = '.deckwerk-bridge.log';
const CLAUDE_GUIDE_FILE = 'CLAUDE.md';
const DECK_FILE = 'deck.json';
const EDIT_DIR = 'edit';
const APPLY_REQUEST = /^\.deckwerk-apply\.([a-f0-9-]+)\.json$/;
const DECK_PERSIST_DEBOUNCE_MS = 150;
const LOCAL_CHANGE_DEBOUNCE_MS = 200;
const HTML_SAVE_DEBOUNCE_MS = 250;
const ECHO_TIMEOUT_MS = 15_000;
/** Recent writes per file whose contents count as this process's own echo. */
const RECENT_WRITES = 16;
/** Recent written decks an edit in the mirror may have been made from. */
const RECENT_BASES = 3;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 10_000;

export interface SessionTarget {
  origin: string;
  deckId: string;
  participantId: string;
  wsUrl: string;
}

/** Take a `?deck=…&agent=…` session URL apart; the browser panel prints one. */
export function parseSessionUrl(raw: string): SessionTarget {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Not a session URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`A session URL starts with http:// or https://, not ${url.protocol}`);
  }
  const deckId = url.searchParams.get('deck');
  if (!deckId) throw new Error('The session URL names no deck (missing ?deck=…)');
  const participantId = url.searchParams.get('agent')
    ?? url.searchParams.get('agentSession')
    ?? url.searchParams.get('participant');
  if (!participantId || !/^[a-zA-Z0-9_-]{8,80}$/.test(participantId)) {
    throw new Error('The session URL carries no participant id. Copy the command from the Agent panel in your browser.');
  }
  const ws = new URL(url.origin);
  ws.protocol = ws.protocol === 'https:' ? 'wss:' : 'ws:';
  ws.pathname = '/ws';
  ws.searchParams.set('deck', deckId);
  return { origin: url.origin, deckId, participantId, wsUrl: ws.href };
}

/** Where a session is mirrored unless the person says otherwise. */
export function defaultMirrorDir(target: SessionTarget): string {
  const host = new URL(target.origin).host;
  return join(homedir(), '.deckwerk', 'mirrors', sanitize(host), sanitize(target.deckId));
}

export interface BridgeIo {
  out: (text: string) => void;
  err: (text: string) => void;
  cwd: string;
}

export interface ConnectOptions {
  url: string;
  /** Folder to mirror into; defaults under ~/.deckwerk/mirrors. */
  dir?: string;
  /** How this agent introduces itself to the room. */
  name?: string;
  io: BridgeIo;
  /** Where diagnostics go once an interactive agent owns the terminal. */
  quiet?: boolean;
  /** Test hook: the `fetch` to use. */
  fetch?: typeof fetch;
  /** Test hooks: points inside the mirror's own writes a test can stall. */
  hooks?: BridgeTestHooks;
}

export interface BridgeTestHooks {
  /**
   * Called when a new deck.json or notes.md has been written beside the file
   * and is about to replace it — the window a large deck holds open for a
   * while, and a watcher event from the previous write can fall into.
   */
  beforeReplace?: (file: string, contents: string) => Promise<void>;
}

export interface AgentBridge {
  readonly dir: string;
  readonly target: SessionTarget;
  /** Resolves once the deck is mirrored and the file bridge is live. */
  ready: Promise<void>;
  /** Route diagnostics to the log file instead of stderr (an agent has the terminal). */
  quiet(): void;
  close(): Promise<void>;
}

interface PendingTxn {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface SyncResponse {
  status: 'applied' | 'conflict' | 'error';
  applied?: boolean;
  revision?: string;
  changes?: { replaced: string[]; inserted: string[]; deleted: string[]; moved: number };
  slides?: Array<{ id: string; elements: Array<{ id: string; type: string; box: unknown }> }>;
  overflows?: unknown[];
  warnings?: string[];
  stamp?: PageStamp;
  error?: string;
  message?: string;
}

interface ApplyRequest {
  file: string;
  after?: string | null;
  label?: string | null;
}

/** Start the mirror and the file bridge; the caller decides what to run inside. */
export function connectAgentBridge(options: ConnectOptions): AgentBridge {
  if (typeof globalThis.WebSocket === 'undefined') {
    throw new Error(`This needs Node 22 or newer (found ${process.version}): it uses Node's built-in WebSocket.`);
  }
  const target = parseSessionUrl(options.url);
  const dir = resolve(options.io.cwd, options.dir ?? defaultMirrorDir(target));
  const fetchImpl = options.fetch ?? fetch;
  const name = options.name?.trim() || `${userInfo().username}'s agent`;
  const sessionId = randomUUID();
  const paths = agentRuntimePaths(dir);
  const editDir = join(dir, EDIT_DIR);
  let quiet = Boolean(options.quiet);

  let shadow: Deck | null = null;
  let seq = 0;
  let themeFile = 'theme.css';
  let socket: WebSocket | null = null;
  let closed = false;
  let reconnectDelay = RECONNECT_MIN_MS;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const pending = new Map<string, PendingTxn>();
  /** The person's own selection, from their browser's presence. */
  let owner: PresenceState | null = null;

  // What this process last wrote itself, so its own file events are echoes.
  // `null` forces the next persist to write the file even if unchanged.
  let lastWrittenDeckJson: string | null = null;
  let lastWrittenTheme: string | null = null;
  let lastWrittenNotes: string | null = null;
  /**
   * The mirror's own files — deck.json, notes.md, the theme — are written,
   * read back and merged one job at a time. A watcher event that fires while
   * a write is in flight waits for it, so it reads what was written rather
   * than the file the write is about to replace: read mid-write, the old
   * file looked like an agent's edit and went up as one, reverting the
   * newest transactions (an insert came back as a delete).
   */
  let mirrorChain: Promise<void> = Promise.resolve();
  /** Hashes of what this process recently wrote, per file: any of them on disk is an echo. */
  const recentWrites = new Map<string, string[]>();
  /** The stat signature of each file as this process last left it. */
  const ownSignatures = new Map<string, string | null>();
  /**
   * What the last few persists wrote. An agent that rewrites deck.json or
   * notes.md wrote it from one of these; its edit is the difference from
   * that one, not from the deck as it stands now — which would undo every
   * change collaborators made since it read the file.
   */
  const recentBases: Array<{ deckJson: string; notes: string }> = [];
  /** A file contents a problem was reported for, so every persist does not report it again. */
  const reportedProblems = new Map<string, string>();
  const lastWrittenHtml = new Map<string, string>();
  /** The last page contents synced per file, with what the server said. */
  const lastSync = new Map<string, {
    contents: string;
    result: SyncResponse;
    /**
     * A page of new slides the watcher synced on its own, so they went last:
     * no `apply --after` has said where they go yet.
     */
    unplaced?: string[];
  }>();
  /** One sync at a time per file: a second save waits, then re-reads. */
  const htmlQueues = new Map<string, Promise<void>>();
  /** Asset names present locally, whether downloaded or already uploaded. */
  const knownAssets = new Set<string>();
  const watchers: FSWatcher[] = [];
  let persistTimer: NodeJS.Timeout | null = null;
  const localTimers = new Map<string, NodeJS.Timeout>();
  const inboxProcessing = new Set<string>();

  let markReady!: () => void;
  let failReady!: (error: Error) => void;
  const ready = new Promise<void>((resolvePromise, reject) => {
    markReady = resolvePromise;
    failReady = reject;
  });
  let readySettled = false;

  const log = (line: string): void => {
    const stamped = `${new Date().toISOString()} ${line}`;
    void appendFile(join(dir, BRIDGE_LOG_FILE), `${stamped}\n`).catch(() => undefined);
    if (!quiet) options.io.err(line);
  };

  const send = (message: ClientMessage): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };
  const report = (text: string, extra: { busy?: boolean; error?: boolean } = {}): void => {
    log(text);
    send({ kind: 'agentEvent', text, ...extra });
  };

  /** Marks this process's own traffic, so the server does not read it as a
   * second, HTTP-only agent standing behind the same participant. */
  const BRIDGE_HEADERS = { 'x-deckwerk-bridge': '1' };

  const apiUrl = (path: string, params: Record<string, string> = {}): string => {
    const url = new URL(path, target.origin);
    url.searchParams.set('deck', target.deckId);
    url.searchParams.set('agentSession', target.participantId);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.href;
  };

  /* --- the mirror ---------------------------------------------------------- */

  async function prepareFolder(): Promise<void> {
    await mkdir(dir, { recursive: true });
    const marker = join(dir, MIRROR_MARKER_FILE);
    if (existsSync(join(dir, DECK_FILE)) && !existsSync(marker)) {
      throw new Error(`${dir} already holds a deck that is not a mirror of a session. `
        + 'Choose another folder with --dir.');
    }
    if (existsSync(marker)) {
      const previous = JSON.parse(await readFile(marker, 'utf8')) as { origin?: string; deckId?: string };
      if (previous.origin !== target.origin || previous.deckId !== target.deckId) {
        throw new Error(`${dir} mirrors ${previous.origin}/?deck=${previous.deckId}, not this session. `
          + 'Choose another folder with --dir.');
      }
    }
    await mkdir(editDir, { recursive: true });
    await mkdir(join(dir, 'assets'), { recursive: true });
    await mkdir(paths.inbox, { recursive: true });
    await mkdir(paths.responses, { recursive: true });
    await writeMarker();
    // The agent's command: generated, executable, always the server's version.
    const helper = join(dir, HELPER_FILE);
    await writeFile(helper, deckHelperSource, 'utf8');
    await chmod(helper, 0o755);
  }

  /** The marker is also where `./deck` reads which session (and deck id) this is. */
  async function writeMarker(): Promise<void> {
    await atomicJson(join(dir, MIRROR_MARKER_FILE), {
      origin: target.origin,
      deckId: target.deckId,
      participantId: target.participantId,
      connectedAt: new Date().toISOString(),
    });
  }

  async function syncFiles(): Promise<void> {
    const response = await fetchImpl(apiUrl('/api/agent-mirror/files'), { headers: BRIDGE_HEADERS });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`The server refused to list the deck folder (${response.status}). `
        + `${body.slice(0, 200)}`.trim()
        + (response.status === 404 ? ' Is this server running with local agents enabled?' : ''));
    }
    const { files } = await response.json() as { files: Array<{ path: string; size: number; sha256: string }> };
    let fetched = 0;
    for (const file of files) {
      const local = join(dir, file.path);
      if (existsSync(local)) {
        if ((await sha256File(local)) === file.sha256) {
          rememberAsset(file.path);
          continue;
        }
        if (file.path === BIBLIOGRAPHY_FILE) {
          log(`kept the local ${BIBLIOGRAPHY_FILE}; it differs from the server`);
          continue;
        }
      }
      await downloadFile(file.path);
      fetched += 1;
    }
    if (fetched > 0) log(`mirrored ${fetched} file${fetched === 1 ? '' : 's'} from the server`);
  }

  async function downloadFile(relative: string): Promise<void> {
    const response = await fetchImpl(apiUrl('/api/agent-mirror/file', { path: relative }), { headers: BRIDGE_HEADERS });
    if (!response.ok || !response.body) throw new Error(`could not download ${relative} (${response.status})`);
    const local = join(dir, relative);
    await mkdir(dirname(local), { recursive: true });
    const temporary = `${local}.${randomUUID()}.tmp`;
    rememberAsset(relative);
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(temporary));
    await rename(temporary, local);
  }

  function rememberAsset(relative: string): void {
    if (relative.startsWith('assets/')) knownAssets.add(relative.slice('assets/'.length));
  }

  /** Media a peer just added arrives as a reference first; fetch what is missing. */
  async function fetchReferencedAssets(deck: Deck): Promise<void> {
    const wanted = new Set<string>();
    for (const slide of deck.slides) {
      if (slide.background.image) wanted.add(slide.background.image);
      for (const element of slide.elements) {
        if (element.type === 'image' || element.type === 'video' || element.type === 'web') {
          wanted.add(element.src);
          if ((element.type === 'video' || element.type === 'web') && element.poster) wanted.add(element.poster);
        }
      }
    }
    for (const src of wanted) {
      if (!src.startsWith('assets/') || src.includes('..')) continue;
      if (existsSync(join(dir, src))) {
        rememberAsset(src);
        continue;
      }
      try {
        await downloadFile(src);
        log(`fetched ${src}`);
      } catch (error) {
        log(`could not fetch ${src}: ${message(error)}`);
      }
    }
  }

  async function writeGuides(): Promise<void> {
    // The mirror owns its brief: it describes this folder and its `./deck`
    // command, and the desktop's marker convention does not apply — notes
    // about the talk belong in notes.md, which travels with the deck.
    const guidePath = join(dir, AGENT_GUIDE_FILE);
    const current = existsSync(guidePath) ? await readFile(guidePath, 'utf8') : null;
    const next = mirrorAgentGuide(target);
    if (current !== next) await atomicText(guidePath, next);
    // Claude Code reads CLAUDE.md, not AGENTS.md; a one-line import makes the
    // same brief load there. Left alone if the person keeps their own.
    const claudePath = join(dir, CLAUDE_GUIDE_FILE);
    if (!existsSync(claudePath)) {
      await writeFile(claudePath, `${AGENT_GUIDE_MARKER}\n@${AGENT_GUIDE_FILE}\n`, 'utf8');
    }
  }

  /** Run a job on the mirror's own files once every earlier one has finished. */
  function exclusive(job: () => Promise<void>): Promise<void> {
    const run = mirrorChain.then(job, job);
    mirrorChain = run.catch(() => undefined);
    return run;
  }

  function rememberWrite(file: string, contents: string): void {
    const hashes = recentWrites.get(file) ?? [];
    hashes.push(sha256Text(contents));
    if (hashes.length > RECENT_WRITES) hashes.shift();
    recentWrites.set(file, hashes);
  }

  /**
   * Write one of the mirror's files beside it and rename it into place —
   * unless somebody else changed the file while ours was being written
   * (`expected` is its signature from before), in which case theirs stays
   * and the caller takes it in first. Returns whether ours landed.
   */
  async function writeMirrorFile(file: string, contents: string, expected: string | null): Promise<boolean> {
    const path = join(dir, file);
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, contents, 'utf8');
    await options.hooks?.beforeReplace?.(file, contents);
    if ((await statSignature(path)) !== expected) {
      await unlink(temporary).catch(() => undefined);
      return false;
    }
    // Taken from the file before it moves: a rename keeps inode, size and
    // mtime, and nothing can slip in between the rename and a later stat.
    const signature = await statSignature(temporary);
    rememberWrite(file, contents);
    await rename(temporary, path);
    ownSignatures.set(file, signature);
    return true;
  }

  /**
   * Take in an edit somebody made to deck.json or notes.md in the mirror,
   * if there is one this process has not seen. The edit is the difference
   * from the version it was written from — whichever recent write it differs
   * from least — and only that travels, as one transaction the server
   * applies leniently against the deck as it stands now: a slide a
   * collaborator added after the agent read the file stays.
   *
   * `clean`: nothing new on disk. `rewrite`: the file differs from what the
   * mirror should hold (it was merged, or is stale) and is to be written
   * again. `keep`: leave the file alone for now — it is not a deck, or the
   * change could not be sent, and writing over it would lose it.
   */
  async function absorbLocal(file: string): Promise<'clean' | 'rewrite' | 'keep'> {
    if (!shadow) return 'clean';
    const path = join(dir, file);
    const signature = await statSignature(path);
    // Deleted: write the session's copy back.
    if (signature === null) return ownSignatures.has(file) ? 'rewrite' : 'clean';
    if (signature === ownSignatures.get(file)) return 'clean';
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return 'clean';
    }
    const hash = sha256Text(raw);
    const problem = (text: string): 'keep' => {
      if (reportedProblems.get(file) !== hash) report(text, { error: true });
      reportedProblems.set(file, hash);
      return 'keep';
    };
    const hashes = recentWrites.get(file) ?? [];
    if (hashes.includes(hash)) {
      // Something this process wrote: the latest (touched, or copied back),
      // or an older one put back, which the next write replaces.
      if (hash !== hashes.at(-1)) return 'rewrite';
      ownSignatures.set(file, signature);
      return 'clean';
    }
    // Nothing written yet to merge against (a mirror left by an earlier
    // run): the deck the server holds replaces it.
    if (recentBases.length === 0) return 'rewrite';
    if (closed) return 'keep';
    const isDeck = file === DECK_FILE;
    let local: Deck | null = null;
    if (isDeck) {
      try {
        local = parseDeck(renameRetiredFields(JSON.parse(raw)));
      } catch (error) {
        return problem(`${DECK_FILE} is not a valid deck right now (${message(error)}); `
          + 'fix it, or delete it to get the session\'s copy back');
      }
    }
    let ops: AgentOperation[] | null = null;
    for (const base of [...recentBases].reverse()) {
      const before = parseDeck(JSON.parse(base.deckJson));
      const candidate = diffDecks(before, local ?? applySpeakerNotes(before, raw).deck);
      if (ops === null || candidate.length < ops.length) ops = candidate;
      if (ops.length === 0) break;
    }
    if (!ops || ops.length === 0) return 'rewrite';
    try {
      await sendTransaction(isDeck ? `Update ${DECK_FILE}` : 'Edit speaker notes', ops);
    } catch (error) {
      return problem(`could not send the edit to ${file}: ${message(error)}`);
    }
    report(isDeck
      ? `sent a direct ${DECK_FILE} edit (${ops.length} operation${ops.length === 1 ? '' : 's'})`
      : `updated speaker notes from ${SPEAKER_NOTES_FILE}`);
    return 'rewrite';
  }

  function persistDeck(): Promise<void> {
    return exclusive(async () => {
      try {
        // Rarely more than once: only when somebody wrote a file while ours
        // was being written, and theirs has to be taken in first.
        for (let attempt = 0; attempt < 3 && shadow; attempt++) {
          // An edit made in the mirror and not yet taken in goes up first:
          // writing over it would lose it.
          const deckState = await absorbLocal(DECK_FILE);
          const notesState = await absorbLocal(SPEAKER_NOTES_FILE);
          if (deckState === 'rewrite') lastWrittenDeckJson = null;
          if (notesState === 'rewrite') lastWrittenNotes = null;
          const json = serializeDeck(shadow);
          const notes = serializeSpeakerNotes(shadow);
          let raced = false;
          if (json !== lastWrittenDeckJson && deckState !== 'keep') {
            if (await writeMirrorFile(DECK_FILE, json, await statSignature(join(dir, DECK_FILE)))) {
              lastWrittenDeckJson = json;
            } else {
              raced = true;
            }
          }
          if (notes !== lastWrittenNotes && notesState !== 'keep') {
            const notesPath = join(dir, SPEAKER_NOTES_FILE);
            const expected = await statSignature(notesPath);
            if ((await readFile(notesPath, 'utf8').catch(() => null)) === notes) {
              // Already says exactly this: leave the file an author may have open alone.
              rememberWrite(SPEAKER_NOTES_FILE, notes);
              ownSignatures.set(SPEAKER_NOTES_FILE, expected);
              lastWrittenNotes = notes;
            } else if (await writeMirrorFile(SPEAKER_NOTES_FILE, notes, expected)) {
              lastWrittenNotes = notes;
            } else {
              raced = true;
            }
          }
          if (lastWrittenDeckJson === json && recentBases.at(-1)?.deckJson !== json) {
            recentBases.push({ deckJson: json, notes });
            if (recentBases.length > RECENT_BASES) recentBases.shift();
          }
          if (!raced) break;
        }
        await publishContext();
      } catch (error) {
        log(`could not write the mirrored deck: ${message(error)}`);
      }
    });
  }

  function schedulePersist(): void {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void persistDeck();
    }, DECK_PERSIST_DEBOUNCE_MS);
  }

  function writeTheme(css: string): Promise<void> {
    return exclusive(async () => {
      if (css === lastWrittenTheme) return;
      if (await writeMirrorFile(themeFile, css, await statSignature(join(dir, themeFile)))) lastWrittenTheme = css;
    });
  }

  /* --- the file bridge the CLI talks to -------------------------------------- */

  /** The sidecar write in flight, which `close` waits out before marking it not live. */
  let contextWrite: Promise<void> = Promise.resolve();

  async function publishContext(): Promise<void> {
    if (!shadow || closed) return;
    const selectedSlideIds = new Set(
      (owner?.selectedSlideIds ?? []).filter((id) => shadow!.slides.some((slide) => slide.id === id)),
    );
    const selectedElementIds = new Set(owner?.selectedElementIds ?? []);
    const activeSlideId = owner?.activeSlideId && shadow.slides.some((slide) => slide.id === owner?.activeSlideId)
      ? owner.activeSlideId
      : shadow.slides[0]?.id ?? null;
    const context: AgentContext = AgentContextSchema.parse({
      version: AGENT_PROTOCOL_VERSION,
      live: true,
      sessionId,
      pid: process.pid,
      updatedAt: new Date().toISOString(),
      deckPath: dir,
      deckRevision: deckRevision(shadow),
      activeSlideId,
      activeSlideIndex: Math.max(0, shadow.slides.findIndex((slide) => slide.id === activeSlideId)),
      selectedSlideIds: [...selectedSlideIds],
      selectedElementIds: [...selectedElementIds],
      scenes: shadow.slides.map((slide, index) =>
        authoredScene(shadow!, slide, index, selectedSlideIds, selectedElementIds, activeSlideId)),
    });
    // A write that lands after `close` marked the sidecar not live would
    // report a disconnected bridge as live, so writes are chained and none
    // starts once closed.
    contextWrite = contextWrite.catch(() => undefined)
      .then(() => (closed ? undefined : atomicJson(paths.context, context)));
    await contextWrite;
    // The same selection for `./deck`, which has no runtime sidecar to read.
    await atomicJson(join(dir, SELECTION_FILE), {
      activeSlideId,
      selectedSlideIds: [...selectedSlideIds],
      selectedElementIds: [...selectedElementIds],
      updatedAt: context.updatedAt,
    });
  }

  async function respond(response: AgentResponse): Promise<void> {
    await atomicJson(join(paths.responses, `${response.id}.json`), response);
  }

  async function drainInbox(): Promise<void> {
    const names = (await readdir(paths.inbox).catch(() => [])).filter((entry) => entry.endsWith('.json'));
    for (const entry of names) {
      if (inboxProcessing.has(entry)) continue;
      inboxProcessing.add(entry);
      const path = join(paths.inbox, entry);
      try {
        const request = AgentRequestSchema.parse(renameRetiredFields(JSON.parse(await readFile(path, 'utf8'))));
        await unlink(path).catch(() => undefined);
        await handleRequest(request);
      } catch (error) {
        await unlink(path).catch(() => undefined);
        await respond({
          version: AGENT_PROTOCOL_VERSION, id: entry.replace(/\.json$/, ''), status: 'error', revision: '',
          message: message(error),
        }).catch(() => undefined);
      } finally {
        inboxProcessing.delete(entry);
      }
    }
  }

  async function handleRequest(request: ReturnType<typeof AgentRequestSchema.parse>): Promise<void> {
    if (!shadow) {
      await respond({ version: 1, id: request.id, status: 'error', revision: '', message: 'The session is not connected yet' });
      return;
    }
    if (request.kind === 'dom') {
      await respond({
        version: 1, id: request.id, status: 'error', revision: deckRevision(shadow),
        message: 'The live DOM is only available in the desktop editor. Use plain inspect, or render a PNG.',
      });
      return;
    }
    if (request.kind === 'htmlSync') {
      await respond({
        version: 1, id: request.id, status: 'error', revision: deckRevision(shadow),
        message: 'On a hosted deck the mirror syncs edit/*.html when you save it; there is nothing to apply separately.',
      });
      return;
    }
    const current = deckRevision(shadow);
    if (request.transaction.expectedRevision !== current) {
      await respond({
        version: 1, id: request.id, status: 'conflict', revision: current,
        message: 'The deck changed since that revision was read; re-read it and try again.',
      });
      return;
    }
    try {
      // Strict validation first, as the desktop editor does; the server
      // applies the same operations leniently and echoes them back.
      applyAgentTransaction(shadow, request.transaction);
      await sendTransaction(request.transaction.label, request.transaction.operations);
      report(`applied "${request.transaction.label}"`);
      await respond({ version: 1, id: request.id, status: 'applied', revision: deckRevision(shadow) });
    } catch (error) {
      await respond({ version: 1, id: request.id, status: 'error', revision: deckRevision(shadow), message: message(error) });
    }
  }

  /** Send ops as this peer's transaction and wait for the server's echo. */
  function sendTransaction(label: string, ops: AgentOperation[]): Promise<void> {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected to the session right now; the change was not sent.'));
    }
    const txnId = `agent-${randomUUID()}`;
    return new Promise<void>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        pending.delete(txnId);
        reject(new Error('The server did not confirm the change in time. Check `./deck context` before retrying.'));
      }, ECHO_TIMEOUT_MS);
      pending.set(txnId, { resolve: resolvePromise, reject, timer });
      send({ kind: 'txn', txnId, baseSeq: seq, label: label.slice(0, 200), ops });
    });
  }

  /* --- local edits the agent makes ------------------------------------------- */

  function debounceLocal(key: string, ms: number, action: () => Promise<void>): void {
    const previous = localTimers.get(key);
    if (previous) clearTimeout(previous);
    localTimers.set(key, setTimeout(() => {
      localTimers.delete(key);
      void action().catch((error) => log(`${key}: ${message(error)}`));
    }, ms));
  }

  /**
   * Somebody wrote deck.json or notes.md in the mirror — a script, a
   * checkout, an agent. The server is authoritative, so the edit travels up
   * as one transaction rather than replacing anyone's work wholesale.
   */
  function onLocalMirrorFile(file: string): Promise<void> {
    return exclusive(async () => {
      if (await absorbLocal(file) !== 'rewrite') return;
      // Merged (its echo is on its way) or stale: either way the mirror
      // writes what the session holds once that settles.
      if (file === DECK_FILE) lastWrittenDeckJson = null;
      else lastWrittenNotes = null;
      schedulePersist();
    });
  }

  function onLocalTheme(): Promise<void> {
    return exclusive(async () => {
      const path = join(dir, themeFile);
      const signature = await statSignature(path);
      if (signature === null || signature === ownSignatures.get(themeFile)) return;
      let css: string;
      try {
        css = await readFile(path, 'utf8');
      } catch {
        return;
      }
      ownSignatures.set(themeFile, signature);
      // Something this process wrote, or already sent.
      if ((recentWrites.get(themeFile) ?? []).includes(sha256Text(css))) return;
      rememberWrite(themeFile, css);
      lastWrittenTheme = css;
      send({ kind: 'theme', css });
      report(`updated ${themeFile}`);
    });
  }

  async function onLocalAsset(fileName: string): Promise<void> {
    if (knownAssets.has(fileName) || fileName.startsWith('.') || fileName.endsWith('.tmp')) return;
    const path = join(dir, 'assets', fileName);
    let info;
    try {
      info = await stat(path);
    } catch {
      return; // Removed again, or a rename in progress.
    }
    if (!info.isFile()) return;
    // Wait for the writer to finish: the size has to hold still.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, LOCAL_CHANGE_DEBOUNCE_MS));
    const again = await stat(path).catch(() => null);
    if (!again || again.size !== info.size) {
      debounceLocal(`asset:${fileName}`, LOCAL_CHANGE_DEBOUNCE_MS, () => onLocalAsset(fileName));
      return;
    }
    knownAssets.add(fileName);
    const response = await fetchImpl(apiUrl('/api/agent-mirror/file', { path: `assets/${fileName}` }), {
      method: 'PUT',
      headers: BRIDGE_HEADERS,
      body: await readFile(path),
    });
    if (!response.ok) {
      knownAssets.delete(fileName);
      report(`could not upload assets/${fileName} (${response.status}): ${errorText(await responseBody(response))}`, { error: true });
      return;
    }
    report(`uploaded assets/${fileName}`);
  }

  /**
   * A saved authoring page: the server compiles and applies it with the
   * desktop watcher's semantics and answers with what changed. Ids come back
   * stamped into the file so the next save replaces instead of inserting.
   * An explicit `./deck apply` arrives as a request file and gets the same
   * treatment, plus a result file to read.
   */
  function onLocalHtml(path: string, request?: { after?: string | null; label?: string | null; resultPath: string }): Promise<void> {
    // A shell redirect fires several events for one file and the last one
    // may arrive while an earlier compile is still running; run them in
    // order, so the second sees the stamped file and does nothing.
    const previous = htmlQueues.get(path) ?? Promise.resolve();
    const next = previous.then(() => syncLocalHtml(path, request)).catch((error) => log(`${path}: ${message(error)}`));
    htmlQueues.set(path, next);
    return next;
  }

  async function syncLocalHtml(path: string, request?: { after?: string | null; label?: string | null; resultPath: string }): Promise<void> {
    const file = `${EDIT_DIR}/${basename(path)}`;
    const finish = async (result: SyncResponse): Promise<void> => {
      if (request) await atomicJson(request.resultPath, result);
    };
    if (!shadow) {
      await finish({ status: 'error', error: 'The session is not connected yet' });
      return;
    }
    let authored: string;
    try {
      authored = await readSettled(path);
    } catch {
      await finish({ status: 'error', error: `${file} could not be read` });
      return;
    }
    // `./deck inspect --html > edit/work.html` creates the file empty before
    // the export lands in it; that first event is not a save.
    if (authored.trim() === '') {
      await finish({ status: 'error', error: `${file} is empty` });
      return;
    }
    // `./deck new > edit/add.html` lands a starter page whose sections are
    // untouched placeholders. Syncing that would add "Title" slides the
    // moment the file exists; it becomes a save once one section is edited.
    if (isUntouchedBlankPage(authored)) {
      log(`${file}: blank starter page, waiting for it to be edited`);
      await finish({ status: 'error', error: `${file} is an untouched blank page; edit a section first` });
      return;
    }
    const previous = lastSync.get(path);
    if (authored === lastWrittenHtml.get(path) || (previous && previous.contents === authored)) {
      // Our own id stamp, or the watcher already synced exactly this page.
      if (!request) return;
      // An agent writes a page with one tool and runs `apply --after` with
      // the next, by which time the watcher has synced the save — at the end,
      // where a save puts new slides. The apply still says where they go.
      if (request.after && previous?.unplaced) {
        await finish(await placeSynced(file, previous, request.after));
        return;
      }
      await finish({ ...(previous?.result ?? { status: 'applied', applied: false }), idempotent: true } as SyncResponse);
      return;
    }
    report(`compiling ${file}…`, { busy: true });
    const params: Record<string, string> = {};
    if (request?.label) params.label = request.label;
    if (request?.after) params.after = request.after;
    let result: SyncResponse;
    try {
      const response = await fetchImpl(apiUrl('/api/agent-mirror/sync-html', params), {
        method: 'POST',
        headers: { ...BRIDGE_HEADERS, 'content-type': 'text/html; charset=utf-8' },
        body: authored,
      });
      const body = await responseBody(response) as SyncResponse;
      result = response.ok
        ? { ...body, status: 'applied' }
        : {
          status: response.status === 409 ? 'conflict' : 'error',
          // A 4xx is about the page and says so; a 5xx is the server's own
          // failure, and the status is part of what the admin needs to know.
          error: response.status >= 500 ? `sync failed (${response.status}): ${errorText(body)}` : errorText(body),
        };
    } catch (error) {
      result = { status: 'error', error: message(error) };
    }
    if (result.status !== 'applied') {
      report(`${file}: ${result.error}`, { error: true });
      await finish(result);
      return;
    }
    // Stamp the assigned ids back so the next save replaces rather than
    // inserts — unless the author saved again meanwhile.
    // The fingerprints too: the next save is compared with what the deck
    // holds now, not with what the page was first exported from.
    // Replaced, never written in place: the agent reads its page as soon as
    // the save is reported, and an in-place write shows it an empty file.
    let stamped = authored;
    const current = await readFile(path, 'utf8').catch(() => null);
    if (current === authored && result.slides) {
      const adopted = adoptAuthoredIds(authored, result.slides as unknown as Slide[]) ?? authored;
      const based = result.stamp ? stampPage(adopted, result.stamp) : adopted;
      if (based !== authored) {
        stamped = based;
        lastWrittenHtml.set(path, based);
        await replaceFileAtomically(path, based);
      }
    }
    const inserted = result.applied && result.changes ? result.changes : null;
    lastSync.set(path, {
      contents: stamped,
      result,
      ...(!request && inserted && inserted.inserted.length > 0 && inserted.replaced.length === 0
        && inserted.deleted.length === 0 ? { unplaced: inserted.inserted } : {}),
    });
    // Reported once the page is stamped: "saved" means the file now names
    // the slides it made, so a save of it right away replaces, not inserts.
    report(result.applied && result.changes
      ? `saved ${file}: ${describeHtmlSync(result.changes)}`
      : `${file}: no change`);
    await finish(result);
  }

  /**
   * Move the slides a watcher sync added at the end to where an apply that
   * arrived after it says they go, as the apply would have put them had it
   * come first. Numbers count the deck without those slides, as they did
   * when the agent chose one.
   */
  async function placeSynced(
    file: string,
    synced: { result: SyncResponse; unplaced?: string[] },
    after: string,
  ): Promise<SyncResponse> {
    const ids = synced.unplaced ?? [];
    // The sync's own transaction reaches this mirror over the socket, which
    // can be behind the HTTP reply that reported it.
    const deadline = Date.now() + ECHO_TIMEOUT_MS;
    while (!ids.every((id) => shadow!.slides.some((slide) => slide.id === id)) && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    const others = { ...shadow!, slides: shadow!.slides.filter((slide) => !ids.includes(slide.id)) };
    const anchor = insertionAnchor(others, after);
    if (anchor === undefined) {
      return {
        status: 'error',
        error: `no slide ${after}; ${file} was already saved, and its slides were added at the end`,
      };
    }
    const present = ids.filter((id) => shadow!.slides.some((slide) => slide.id === id));
    const ops: AgentOperation[] = present.map((id, index) => ({
      op: 'moveSlide', slideId: id, afterSlideId: index === 0 ? anchor : present[index - 1],
    }));
    const order = shadow!.slides.map((slide) => slide.id);
    const at = anchor === null ? 0 : order.indexOf(anchor) + 1;
    const placed = order.slice(at, at + present.length).join() === present.join();
    if (ops.length > 0 && !placed) {
      try {
        await sendTransaction(`Place ${present.length === 1 ? 'the new slide' : 'the new slides'} after ${anchor ?? 'nothing (first)'}`, ops);
      } catch (error) {
        return { status: 'error', error: message(error) };
      }
      report(`placed ${file}'s ${present.length === 1 ? 'slide' : `${present.length} slides`} after ${anchor ?? 'the start'}`);
    }
    synced.unplaced = undefined;
    return { ...synced.result, revision: deckRevision(shadow!) };
  }

  async function onApplyRequest(path: string): Promise<void> {
    let request: ApplyRequest;
    try {
      request = JSON.parse(await readFile(path, 'utf8')) as ApplyRequest;
    } catch {
      return; // Half-written; the next event retries.
    }
    await unlink(path).catch(() => undefined);
    const id = APPLY_REQUEST.exec(basename(path))?.[1] ?? randomUUID();
    const resultPath = join(editDir, `.deckwerk-apply.${id}.result.json`);
    const target = join(editDir, basename(request.file ?? ''));
    if (!request.file || !target.endsWith('.html')) {
      await atomicJson(resultPath, { status: 'error', error: 'apply names no .html file in edit/' });
      return;
    }
    // Supersede a pending watcher compile of the same file: one sync, one answer.
    const key = `html:${target}`;
    const pendingTimer = localTimers.get(key);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      localTimers.delete(key);
    }
    await onLocalHtml(target, { after: request.after, label: request.label, resultPath });
  }

  function startWatchers(): void {
    const assetsDir = join(dir, 'assets');
    const themeInRoot = !themeFile.includes('/') && !themeFile.includes(sep);
    watchers.push(
      watch(dir, (_event, filename) => {
        const entry = filename ? String(filename) : '';
        if (entry === DECK_FILE) debounceLocal('deck', LOCAL_CHANGE_DEBOUNCE_MS, () => onLocalMirrorFile(DECK_FILE));
        else if (entry === SPEAKER_NOTES_FILE) {
          debounceLocal('notes', LOCAL_CHANGE_DEBOUNCE_MS, () => onLocalMirrorFile(SPEAKER_NOTES_FILE));
        }
        else if (themeInRoot && entry === themeFile) debounceLocal('theme', LOCAL_CHANGE_DEBOUNCE_MS, onLocalTheme);
      }),
      watch(editDir, (_event, filename) => {
        if (!filename) return;
        const entry = String(filename);
        const path = resolve(editDir, entry);
        if (dirname(path) !== editDir) return;
        if (APPLY_REQUEST.test(entry)) {
          debounceLocal(`apply:${entry}`, 50, () => onApplyRequest(path));
        } else if (entry.endsWith('.html')) {
          debounceLocal(`html:${path}`, HTML_SAVE_DEBOUNCE_MS, () => onLocalHtml(path));
        }
      }),
      watch(assetsDir, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const entry = String(filename);
        debounceLocal(`asset:${entry}`, LOCAL_CHANGE_DEBOUNCE_MS, () => onLocalAsset(entry));
      }),
      watch(paths.inbox, () => void drainInbox()),
    );
    if (!themeInRoot) {
      try {
        watchers.push(watch(join(dir, themeFile), () => debounceLocal('theme', LOCAL_CHANGE_DEBOUNCE_MS, onLocalTheme)));
      } catch {
        // A theme in a subfolder that does not exist yet; created on first write.
      }
    }
  }

  /* --- the session --------------------------------------------------------- */

  function connect(): void {
    if (closed) return;
    const ws = new WebSocket(target.wsUrl);
    socket = ws;
    ws.addEventListener('open', () => {
      reconnectDelay = RECONNECT_MIN_MS;
      send({ kind: 'hello', version: COLLAB_PROTOCOL_VERSION, name, agentFor: target.participantId });
    });
    ws.addEventListener('message', (event) => {
      let parsed: ServerMessage;
      try {
        parsed = ServerMessageSchema.parse(renameRetiredFields(JSON.parse(String(event.data))));
      } catch (error) {
        log(`ignored a server message: ${message(error)}`);
        return;
      }
      void handleServer(parsed).catch((error) => log(`server message failed: ${message(error)}`));
    });
    ws.addEventListener('error', () => {
      // The close event that follows carries the retry; a first failure to
      // connect at all is reported there too.
    });
    ws.addEventListener('close', (event) => {
      if (socket === ws) socket = null;
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('The connection dropped before the server confirmed the change.'));
        pending.delete(id);
      }
      if (closed) return;
      if (event.code === COLLAB_CLOSE.noSuchDeck) {
        const why = `The deck "${target.deckId}" no longer exists on ${target.origin} — it may have been `
          + 'renamed or deleted. Copy the command from the Agent panel again to connect to it.';
        if (!readySettled) {
          readySettled = true;
          failReady(new Error(why));
        }
        log(`disconnected: ${why}`);
        closed = true;
        return;
      }
      if (event.code === 4003) {
        const why = event.reason || 'the server refused this connection';
        if (!readySettled) {
          readySettled = true;
          failReady(new Error(why));
        }
        log(`disconnected: ${why}`);
        closed = true;
        return;
      }
      if (!readySettled && reconnectDelay >= RECONNECT_MAX_MS) {
        readySettled = true;
        failReady(new Error(`Could not reach ${target.origin} (${event.reason || `code ${event.code}`})`));
        closed = true;
        return;
      }
      log(`disconnected — retrying in ${Math.round(reconnectDelay / 1000)}s`);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
    });
  }

  async function handleServer(msg: ServerMessage): Promise<void> {
    switch (msg.kind) {
      case 'welcome': {
        shadow = msg.deck;
        seq = msg.seq;
        themeFile = msg.deck.theme;
        owner = msg.peers.find((peer) => peer.participant === target.participantId && !peer.agent) ?? owner;
        await writeTheme(msg.themeCss);
        await persistDeck();
        await fetchReferencedAssets(msg.deck);
        if (!readySettled) {
          readySettled = true;
          startWatchers();
          await drainInbox();
          markReady();
          void checkServerHealth();
        }
        log(`connected to ${target.origin} as ${msg.self.name}`);
        return;
      }
      case 'txn': {
        if (!shadow) return;
        seq = msg.seq;
        shadow = applyOpsLenient(shadow, msg.ops).deck;
        const mine = pending.get(msg.txnId);
        if (mine) {
          clearTimeout(mine.timer);
          pending.delete(msg.txnId);
          mine.resolve();
        }
        schedulePersist();
        void fetchReferencedAssets(shadow);
        return;
      }
      case 'deck': {
        seq = msg.seq;
        shadow = msg.deck;
        schedulePersist();
        void fetchReferencedAssets(shadow);
        return;
      }
      case 'theme': {
        await writeTheme(msg.css);
        return;
      }
      case 'presence': {
        if (msg.state.participant === target.participantId && !msg.state.agent) {
          owner = msg.state;
          await publishContext();
        }
        return;
      }
      case 'peerLeft':
      case 'cursor':
        return;
      case 'ended': {
        log('the host ended the session');
        await close();
        return;
      }
      case 'deckMoved': {
        // Renamed while mirrored. The id is all that changed: the folder here
        // keeps its path, and the server closes this socket next, so the
        // ordinary reconnect joins the deck under its new id. Switch before
        // the first await so that reconnect cannot dial the old one.
        const previous = target.deckId;
        target.deckId = msg.deckId;
        const ws = new URL(target.wsUrl);
        ws.searchParams.set('deck', msg.deckId);
        target.wsUrl = ws.href;
        reconnectDelay = RECONNECT_MIN_MS;
        log(`the deck "${previous}" was renamed to "${msg.deckId}" — following it`);
        await writeMarker();
        await writeGuides();
        return;
      }
    }
  }

  /**
   * Ask the server, once, whether it can compile pages at all. A server whose
   * headless browser cannot start serves the deck and the session perfectly
   * well, so without this the first sign of it was a failed save.
   */
  async function checkServerHealth(): Promise<void> {
    try {
      const response = await fetchImpl(apiUrl('/api/agent-mirror/health'), { headers: BRIDGE_HEADERS });
      // An older server has no such route; its saves will say for themselves.
      if (!response.ok) return;
      const { browser } = await response.json() as { browser?: { ok: boolean; error?: string } };
      if (browser && !browser.ok) {
        report('warning: this server cannot compile or render pages right now, so saving a page in edit/ '
          + `will fail until whoever runs it fixes this: ${browser.error ?? 'its headless browser does not start'}`,
        { error: true });
      }
    } catch {
      // Best effort: a dropped connection is reported by the session itself.
    }
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
      await persistDeck();
    }
    for (const timer of localTimers.values()) clearTimeout(timer);
    localTimers.clear();
    for (const watcher of watchers) watcher.close();
    watchers.length = 0;
    await contextWrite.catch(() => undefined);
    try {
      const previous = JSON.parse(await readFile(paths.context, 'utf8')) as AgentContext;
      await atomicJson(paths.context, { ...previous, live: false, updatedAt: new Date().toISOString() });
    } catch {
      // Nothing published yet.
    }
    const ws = socket;
    socket = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(resolvePromise, 1000);
        ws.addEventListener('close', () => {
          clearTimeout(timer);
          resolvePromise();
        }, { once: true });
        ws.close();
      });
    }
  }

  void (async () => {
    try {
      await prepareFolder();
      await syncFiles();
      await writeGuides();
      connect();
    } catch (error) {
      if (!readySettled) {
        readySettled = true;
        failReady(error instanceof Error ? error : new Error(String(error)));
      }
      closed = true;
    }
  })();

  return {
    dir,
    target,
    ready,
    quiet: () => { quiet = true; },
    close,
  };
}

/* --- the command --------------------------------------------------------- */

export interface ConnectCommandOptions {
  url: string;
  dir?: string;
  name?: string;
  /** Command line to start inside the mirror; `false` runs only the bridge. */
  agent?: string | false;
  io: BridgeIo;
  signal?: AbortSignal;
}

/** The interactive flow: mirror, then optionally run an explicitly named agent. */
export async function runConnectCommand(options: ConnectCommandOptions): Promise<number> {
  const { io } = options;
  const bridge = connectAgentBridge({ url: options.url, dir: options.dir, name: options.name, io });
  io.err(`Connecting to ${bridge.target.origin} (deck "${bridge.target.deckId}")…`);
  await bridge.ready;
  io.err(`Deck mirrored at ${bridge.dir}`);

  const command = typeof options.agent === 'string' ? options.agent : null;
  if (!command) {
    io.err('Bridge running. Point your existing agent at that folder; Ctrl-C here disconnects.');
    await waitForStop(options.signal);
    await bridge.close();
    return 0;
  }

  io.err(`Starting \`${command}\` there. Saving files in edit/ updates the shared deck; exit the agent to disconnect.\n`);
  bridge.quiet();
  const code = await new Promise<number>((resolvePromise) => {
    const child = spawn(command, {
      cwd: bridge.dir,
      stdio: 'inherit',
      shell: true,
      env: {
        ...process.env,
        DECKWERK_SESSION_URL: options.url,
        DECKWERK_DECK_ID: bridge.target.deckId,
      },
    });
    const stop = () => child.kill('SIGINT');
    options.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (error) => {
      io.err(`Could not start ${command}: ${error.message}`);
      resolvePromise(1);
    });
    child.on('exit', (exitCode) => resolvePromise(exitCode ?? 0));
  });
  await bridge.close();
  io.err(`\nDisconnected from ${bridge.target.origin}. The mirror stays at ${bridge.dir}.`);
  return code;
}

function waitForStop(signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) return resolvePromise();
    // Ctrl-C ends the bridge through `done`, which closes it properly; the
    // CLI's own signal cleanup must not exit the process first.
    const release = ownStop();
    const done = () => {
      release();
      process.off('SIGINT', done);
      process.off('SIGTERM', done);
      resolvePromise();
    };
    signal?.addEventListener('abort', done, { once: true });
    process.on('SIGINT', done);
    process.on('SIGTERM', done);
  });
}

const MIRROR_DRAFT_STEP = `Start each new slide from a fresh page in \`edit/\` — the only folder that
syncs — with \`./deck new > edit/slide.html\`, then fill in its \`<section>\`:
`;

const MIRROR_APPLY_STEP = `## 3. Put it in the deck

Saving a page in \`edit/\` updates the shared deck within a second or two;
there is no separate upload. New slides land last; to choose where they go,
apply the page with \`--after\` — if the save has synced already, its slides
move there:

    ./deck apply . --html edit/slide.html --after 8    # insert after slide 8
    ./deck apply . --html edit/slide.html --after 0    # insert as the first slide

Each sync stamps \`data-slide-id\` into your file, and saving it again replaces
that slide. So never copy a page to start another: the copy carries the same
ids and overwrites the original's slides. To **replace an existing slide**,
copy its id (from \`inspect --html\`) onto your \`<section>\` and save.
To delete or reorder slides, \`./deck inspect . --html --slide 8,9 >
edit/work.html\`, then remove or reorder the \`<section>\`s there and save.

Check \`changes\` in apply's output: a \`deleted\` entry you did not intend
means stop and undo in the editor.
`;

/**
 * The deck brief for a mirror:the desktop's `AGENTS.md`, with `./deck` in
 * place of `slide-agent` and a section on what this folder is.
 */
export function mirrorAgentGuide(target: SessionTarget): string {
  const hint = `
The command here is \`./deck\`, in this folder — run it as \`./deck <command>\`.
It takes the same commands and flags as \`slide-agent\` and talks to the
collaboration server this folder mirrors; \`./deck help\` lists them. Nothing
needs installing. \`theme.css\` is a plain file too, but prefer
\`./deck theme\`, which installs a built-in theme the way the editor does.
`;
  // Rename the CLI throughout the brief, then drop in the hint, which is the
  // one place that has to name `slide-agent` as something different.
  const guide = renderAgentGuide({ launcherHint: '{{MIRROR_HINT}}' })
    .replaceAll('slide-agent ', './deck ')
    .replaceAll('`slide-agent`', '`./deck`')
    .replace('{{MIRROR_HINT}}', hint)
    // Here `edit/` is the only place a page can sync from, and saving there
    // already syncs it: the desktop's drafts/ recipe would be refused.
    .replace(/Create `drafts\/slide\.html`[^\n]*\n/, MIRROR_DRAFT_STEP)
    .replaceAll('drafts/slide.html', 'edit/slide.html')
    .replaceAll('--html-body', '--html')
    .replace(/## 3\. Put it in the deck\n[\s\S]*?(?=\n## 4\.)/, MIRROR_APPLY_STEP);
  return `${guide}
## This folder is a live mirror

This folder mirrors the deck \`${target.deckId}\` hosted at ${target.origin},
kept in sync by the DeckWerk bridge running on this machine (\`${hostname()}\`).
The editor is live: saving a file in \`edit/\` updates the shared deck for
everyone within a second or two, and every change collaborators make arrives
here in \`deck.json\`, the theme, \`notes.md\` and \`assets/\` as it happens.
Work exactly as this brief describes. There is nothing to upload and no URL to
drive — this folder *is* the session. \`./deck preview\` prints where people
watch the deck.
`;
}

/**
 * A file's contents once they stop changing: a 600 KB export written by a
 * redirect arrives in pieces, and compiling the first piece is not a save.
 */
async function readSettled(path: string): Promise<string> {
  let contents = await readFile(path, 'utf8');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
    const again = await readFile(path, 'utf8');
    if (again === contents) return contents;
    contents = again;
  }
  return contents;
}

/** Every section is still the placeholder `slide-agent new` wrote. */
function isUntouchedBlankPage(html: string): boolean {
  const bodyAt = html.search(/<body[\s>]/i);
  const body = html.slice(bodyAt >= 0 ? bodyAt : 0);
  const sections = [...body.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/gi)];
  if (sections.length === 0) return false;
  return sections.every(([, attrs, inner]) => !/data-slide-id=/.test(attrs)
    && inner.trim() === '<h1 class="role-title">Title</h1>');
}

function serializeDeck(deck: Deck): string {
  return `${JSON.stringify(parseDeck(deck), null, 2)}\n`;
}

async function atomicText(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, contents, 'utf8');
  await rename(temporary, path);
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * A file's identity as the filesystem sees it, cheap to take: a rename
 * brings a new inode, a rewrite in place a new mtime. Null when it is missing.
 */
async function statSignature(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return null;
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolvePromise());
  });
  return hash.digest('hex');
}

function sanitize(fileName: string): string {
  return fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'deck';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A response's body: parsed JSON when it is JSON, its text otherwise. */
async function responseBody(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => '');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * The server's own explanation of a failure, whatever shape it came in.
 *
 * API errors are `{ error }`, but a proxy, a crash handler or an older server
 * answers in plain text — and parsing only JSON turned all of those into a
 * bare status code, the one thing nobody can act on.
 */
function errorText(body: unknown): string {
  if (body && typeof body === 'object') {
    const { error, message: text } = body as { error?: unknown; message?: unknown };
    if (typeof error === 'string' && error) return error;
    if (typeof text === 'string' && text) return text;
  }
  const raw = typeof body === 'string' ? body.trim() : '';
  return raw ? raw.slice(0, 600) : 'no explanation from the server';
}
