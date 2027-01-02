/**
 * `./deck asset relink` on a deck a collab server hosts: the helper uploads
 * the new file and the server applies the swap as one transaction everyone
 * in the deck sees, by the editor's own rules. Also what the endpoint refuses:
 * a path outside the deck's assets/, a file the deck does not use, a file of
 * another kind, and anyone with view-only access.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { DECK_VERSION, parseDeck, type Deck } from '../src/shared/deck.js';
import { importAsset, saveDeck } from '../src/main/deckStore.js';
import { getFfmpegPath } from '../src/main/ffmpeg.js';
import { COLLAB_PROTOCOL_VERSION, ServerMessageSchema, type ServerMessage } from '../src/shared/collab.js';
import { startCollabServer, type RunningCollabServer } from '../src/server/collabServer.js';
import { LocalAgentRegistry } from '../src/server/localAgents.js';

const execFileAsync = promisify(execFile);
const BOX = { rot: 0, z: 1, w: 400, h: 225 };

async function solidPng(path: string, color: string, w: number, h: number): Promise<string> {
  await execFileAsync(getFfmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}`, '-frames:v', '1', path,
  ]);
  return path;
}

/** A deck "talk" whose picture is used by two objects and slide 2's background. */
async function seedDeck(rootDir: string, access?: unknown): Promise<{ dir: string; oldSrc: string }> {
  const dir = join(rootDir, 'talk');
  await mkdir(dir, { recursive: true });
  const source = await solidPng(join(rootDir, 'chart.png'), 'red', 320, 180);
  const { src: oldSrc } = await importAsset(dir, source);
  await saveDeck(dir, parseDeck({
    version: DECK_VERSION,
    title: 'Talk',
    canvas: { w: 1920, h: 1080 },
    theme: 'theme.css',
    slides: [
      { id: 's1', name: 'One', elements: [
        { id: 'pic-a', type: 'image', x: 10, y: 10, ...BOX, src: oldSrc, alt: 'chart.png' },
        { id: 'pic-b', type: 'image', x: 500, y: 10, ...BOX, src: oldSrc },
      ] },
      { id: 's2', name: 'Two', background: { color: null, image: oldSrc } },
    ],
  }));
  await writeFile(join(dir, 'theme.css'), '/* t */\n', 'utf8');
  if (access) await writeFile(join(dir, 'access.json'), JSON.stringify(access), 'utf8');
  return { dir, oldSrc };
}

/** A person in the deck, collecting what the server broadcasts. */
function watch(port: number, headers: Record<string, string> = {}): Promise<{ socket: WebSocket; seen: ServerMessage[] }> {
  return new Promise((done, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?deck=talk`, { headers });
    const seen: ServerMessage[] = [];
    socket.on('message', (raw) => {
      const message = ServerMessageSchema.parse(JSON.parse(String(raw)));
      seen.push(message);
      if (message.kind === 'welcome') done({ socket, seen });
    });
    socket.on('error', reject);
    socket.on('open', () => socket.send(JSON.stringify({ kind: 'hello', version: COLLAB_PROTOCOL_VERSION, name: 'Ada' })));
  });
}

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${what}`);
}

describe('asset relink on a hosted deck', () => {
  let rootDir: string;
  let server: RunningCollabServer;
  let base: string;
  let oldSrc: string;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'collab-relink-'));
    ({ oldSrc } = await seedDeck(rootDir));
    server = await startCollabServer({ rootDir, port: 0, host: '127.0.0.1', localAgents: new LocalAgentRegistry() });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    await server.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  const liveDeck = async (): Promise<Deck> =>
    parseDeck(await (await fetch(`${base}/api/deck?deck=talk`)).json());
  const srcOf = (deck: Deck, id: string) =>
    (deck.slides.flatMap((slide) => slide.elements).find((el) => el.id === id) as { src: string }).src;

  /** A mirror folder with the ./deck helper, as `slide-agent connect` writes it. */
  async function helper(): Promise<{ mirror: string; run: (...argv: string[]) => Promise<{ code: number; out: string; err: string }> }> {
    const mirror = join(rootDir, 'mirror');
    await mkdir(mirror, { recursive: true });
    await writeFile(join(mirror, '.deckwerk-mirror.json'), JSON.stringify({
      origin: base, deckId: 'talk', participantId: 'participant-relink',
    }), 'utf8');
    const script = join(mirror, 'deck.mjs');
    await copyFile(fileURLToPath(new URL('../src/cli/deckHelper.mjs', import.meta.url)), script);
    const run = (...argv: string[]) => new Promise<{ code: number; out: string; err: string }>((done) => {
      execFile(process.execPath, [script, ...argv], { cwd: mirror }, (error, out, err) => {
        done({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out, err });
      });
    });
    return { mirror, run };
  }

  it('replaces every use through ./deck, and everyone in the deck sees one transaction', async () => {
    const ada = await watch(server.port);
    sockets.push(ada.socket);
    const { mirror, run } = await helper();
    const next = await solidPng(join(rootDir, 'chart-v2.png'), 'blue', 320, 180);

    const result = await run('asset', 'relink', 'chart.png', next);
    expect(result.code, result.err).toBe(0);
    const body = JSON.parse(result.out);
    expect(body).toMatchObject({ status: 'applied', old: oldSrc, uses: 3, elements: ['pic-a', 'pic-b'], slides: ['s1', 's2'] });
    expect(body.src).toMatch(/^assets\/chart-v2\.[0-9a-f]{8}\.png$/);

    const txn = await until(() => ada.seen.find((m) => m.kind === 'txn'), Boolean, 'no transaction reached Ada');
    expect(txn).toMatchObject({ label: 'Replace chart.png' });

    const deck = await liveDeck();
    expect(srcOf(deck, 'pic-a')).toBe(body.src);
    expect(srcOf(deck, 'pic-b')).toBe(body.src);
    expect(deck.slides[1].background.image).toBe(body.src);
    // The description that was the file name follows it; boxes stay.
    const a = deck.slides[0].elements[0] as { alt: string; x: number; w: number };
    expect([a.alt, a.x, a.w]).toEqual(['chart-v2.png', 10, 400]);
    // The agent's mirror has the new file at once.
    expect((await stat(join(mirror, body.src))).size).toBeGreaterThan(0);
  });

  it('replaces one object with --element', async () => {
    const { run } = await helper();
    const next = await solidPng(join(rootDir, 'logo.png'), 'green', 200, 200);
    const result = await run('asset', 'relink', oldSrc, next, '--element', 'pic-b');
    expect(result.code, result.err).toBe(0);
    const deck = await liveDeck();
    expect(srcOf(deck, 'pic-a')).toBe(oldSrc);
    expect(srcOf(deck, 'pic-b')).toBe(JSON.parse(result.out).src);
    expect(deck.slides[1].background.image).toBe(oldSrc);
  });

  it('refuses a new path outside assets/, an old file the deck does not use, and another kind', async () => {
    const post = (body: unknown) => fetch(`${base}/api/agent-mirror/relink?deck=talk`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-deckwerk-bridge': '1' }, body: JSON.stringify(body),
    });
    for (const src of ['../../etc/hosts', 'assets/../deck.json', '/etc/hosts', 'deck.json', 'assets/none.png']) {
      const refused = await post({ old: 'chart.png', src });
      expect(refused.status, src).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toContain("is not a file in this deck's assets/ folder");
    }
    const unused = await post({ old: '../../etc/hosts', src: oldSrc });
    expect(unused.status).toBe(404);
    expect(((await unused.json()) as { error: string }).error).toContain('The deck does not use ../../etc/hosts');

    const clip = join(rootDir, 'talk', 'assets', 'clip.mp4');
    await copyFile(join(process.cwd(), 'decks', 'demo-deck', 'assets', 'testclip.mp4'), clip);
    const wrongKind = await post({ old: 'chart.png', src: 'assets/clip.mp4' });
    expect(wrongKind.status).toBe(400);
    expect(((await wrongKind.json()) as { error: string }).error)
      .toContain('A picture can only be replaced with another picture, not a video.');

    // Nothing changed through any of it.
    const deck = await liveDeck();
    expect([srcOf(deck, 'pic-a'), srcOf(deck, 'pic-b'), deck.slides[1].background.image]).toEqual([oldSrc, oldSrc, oldSrc]);
    expect(JSON.parse(await readFile(join(rootDir, 'talk', 'deck.json'), 'utf8')).slides[0].elements[0].src).toBe(oldSrc);
  });
});

describe('asset relink permissions', () => {
  const ADMIN = 'vincent@tailnet.example';
  const ALICE = 'alice@tailnet.example';
  const BOB = 'bob@tailnet.example';
  let rootDir: string;
  let server: RunningCollabServer;

  afterEach(async () => {
    await server.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('refuses someone with view-only access', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'collab-relink-access-'));
    const { oldSrc } = await seedDeck(rootDir, {
      owner: ALICE, visibility: 'private', sharedWith: [{ login: BOB, role: 'view' }],
    });
    server = await startCollabServer({
      rootDir, port: 0, host: '127.0.0.1', accessControl: { admin: ADMIN }, localAgents: new LocalAgentRegistry(),
    });
    const refused = await fetch(`http://127.0.0.1:${server.port}/api/agent-mirror/relink?deck=talk`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'tailscale-user-login': BOB, 'x-deckwerk-bridge': '1' },
      body: JSON.stringify({ old: 'chart.png', src: oldSrc }),
    });
    const text = await refused.clone().text();
    expect(refused.status, text).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toContain('view-only');
  });
});
