// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DECK_VERSION, parseDeck, type Deck } from '../src/shared/deck.js';
import type { ImportedAsset } from '../src/shared/ipc.js';
import * as dialogs from '../src/renderer/editor/confirmDialog.js';
import { replaceMedia, type ReplaceRequest } from '../src/renderer/editor/mediaReplace.js';
import { EditorStore } from '../src/renderer/editor/store.js';

/**
 * The people's replace flow (mediaReplace.ts) around the upload: what
 * happens when the deck changes while the file is being added, when the
 * upload fails, when the file is the same one, and when editing is locked.
 * The upload is faked; the browser tests drive the real one.
 */

const OLD = 'assets/chart.11111111.png';
const NEW = 'assets/chart-v2.22222222.png';
const BOX = { rot: 0, z: 1, w: 640, h: 360 };

function deck(): Deck {
  return parseDeck({
    version: DECK_VERSION,
    title: 'Replace',
    canvas: { w: 1920, h: 1080 },
    theme: 'theme.css',
    slides: [
      { id: 's1', name: 'One', elements: [
        { id: 'a', type: 'image', x: 0, y: 0, ...BOX, src: OLD, alt: 'chart.png' },
        { id: 'b', type: 'image', x: 700, y: 0, ...BOX, src: OLD },
      ] },
      { id: 's2', name: 'Two', background: { color: null, image: OLD } },
    ],
  });
}

const asset = (src = NEW): ImportedAsset => ({ src, kind: 'image', width: 1600, height: 900, duration: null });
const pngFile = (name = 'chart-v2.png') => new File([new Uint8Array([1])], name, { type: 'image/png' });

let store: EditorStore;
let status: string[];
let operations: Array<{ message: string; finished: boolean }>;
/** Resolves the pending upload; set by the fake importer. */
let finishUpload: ((assets: ImportedAsset[]) => void) | null;
let failUpload: ((error: Error) => void) | null;

beforeEach(() => {
  store = new EditorStore(deck(), '/decks/replace');
  status = [];
  operations = [];
  finishUpload = null;
  failUpload = null;
  (window as unknown as { api: unknown }).api = {
    importAssetFiles: vi.fn(() => new Promise<ImportedAsset[]>((resolve, reject) => {
      finishUpload = resolve;
      failUpload = reject;
    })),
    onAssetImportProgress: () => () => {},
  };
  // A right-click on a picture whose file is used elsewhere asks; most tests answer "Only this one".
  choice = vi.spyOn(dialogs, 'showChoiceDialog').mockResolvedValue('confirm');
});

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api;
  vi.restoreAllMocks();
});

let choice: MockInstance<typeof dialogs.showChoiceDialog>;

function request(over: Partial<ReplaceRequest>): ReplaceRequest {
  return {
    store,
    mode: 'one',
    oldSrc: OLD,
    oldKind: 'image',
    elementId: 'a',
    file: pngFile(),
    setStatusMessage: (text) => status.push(text),
    beginOperation: (message) => {
      const op = { message, finished: false };
      operations.push(op);
      return { id: String(operations.length), update: () => {}, waitForPaint: async () => {}, finish: () => { op.finished = true; } };
    },
    ...over,
  };
}

const srcOf = (id: string) =>
  (store.get().deck.slides.flatMap((slide) => slide.elements).find((el) => el.id === id) as { src: string } | undefined)?.src;

async function untilUploading(): Promise<void> {
  for (let i = 0; i < 50 && !finishUpload; i++) await new Promise((r) => setTimeout(r, 0));
  if (!finishUpload) throw new Error('the upload never started');
}

describe('replacing a picture around the upload', () => {
  it('shows progress while the file is added, and replaces as one undo step', async () => {
    const done = replaceMedia(request({}));
    await untilUploading();
    expect(operations).toEqual([{ message: 'Adding chart-v2.png…', finished: false }]);
    finishUpload!([asset()]);
    expect(await done).toBe('replaced');
    expect(operations[0].finished).toBe(true);
    expect(srcOf('a')).toBe(NEW);
    expect(srcOf('b')).toBe(OLD);
    expect(status.at(-1)).toBe('Replaced chart.png with chart-v2.png');
    store.undo();
    expect(srcOf('a')).toBe(OLD);
  });

  it("applies to the deck as it is when the upload ends: a collaborator's move is kept", async () => {
    const done = replaceMedia(request({}));
    await untilUploading();
    store.commit((d) => {
      d.slides[0].elements[0].x = 123;
    }, { label: 'Move' });
    finishUpload!([asset()]);
    expect(await done).toBe('replaced');
    const a = store.get().deck.slides[0].elements[0] as { x: number; src: string };
    expect([a.x, a.src]).toEqual([123, NEW]);
  });

  it('replaces nothing when the object was deleted during the upload, and says so', async () => {
    const done = replaceMedia(request({}));
    await untilUploading();
    store.commit((d) => {
      d.slides[0].elements = d.slides[0].elements.filter((el) => el.id !== 'a');
    }, { label: 'Delete' });
    const before = JSON.stringify(store.get().deck);
    finishUpload!([asset()]);
    expect(await done).toBe('unchanged');
    expect(status.at(-1)).toBe('The picture was deleted while chart-v2.png was being added; nothing was replaced');
    expect(JSON.stringify(store.get().deck)).toBe(before);
  });

  it('reports the real count when uses changed during a deck-wide upload', async () => {
    vi.spyOn(await import('../src/renderer/editor/confirmDialog.js'), 'showConfirmDialog').mockResolvedValue(true);
    const done = replaceMedia(request({ mode: 'everywhere', elementId: undefined }));
    await untilUploading();
    store.commit((d) => {
      d.slides[0].elements = d.slides[0].elements.filter((el) => el.id !== 'b');
    }, { label: 'Delete' });
    finishUpload!([asset()]);
    expect(await done).toBe('replaced');
    expect(status.at(-1)).toBe('Replaced chart.png with chart-v2.png on 2 slides; 2 uses by the time it was added');
    expect(store.get().deck.slides[1].background.image).toBe(NEW);
  });

  it('changes nothing when the upload fails, and says why in plain words', async () => {
    const done = replaceMedia(request({}));
    await untilUploading();
    const before = JSON.stringify(store.get().deck);
    failUpload!(new Error("Error invoking remote method 'deck:import': Error: The disk is full"));
    expect(await done).toBe('failed');
    expect(status.at(-1)).toBe("Couldn't replace chart.png: The disk is full");
    expect(operations[0].finished).toBe(true);
    expect(JSON.stringify(store.get().deck)).toBe(before);
  });

  it('says when the file is the same one, and adds no undo step', async () => {
    const done = replaceMedia(request({}));
    await untilUploading();
    const before = JSON.stringify(store.get().deck);
    finishUpload!([asset(OLD)]);
    expect(await done).toBe('unchanged');
    expect(status.at(-1)).toBe("That's the same file as chart.png; nothing changed");
    expect(JSON.stringify(store.get().deck)).toBe(before);
  });

  it('refuses a file the import turned into another kind', async () => {
    const done = replaceMedia(request({ file: pngFile('clip.png') }));
    await untilUploading();
    finishUpload!([{ ...asset('assets/clip.33333333.mp4'), kind: 'video' }]);
    expect(await done).toBe('refused');
    expect(status.at(-1)).toBe("Couldn't replace chart.png: A picture can only be replaced with another picture, not a video.");
    expect(srcOf('a')).toBe(OLD);
  });

  it('refuses at once, uploading nothing, when editing is locked (view-only)', async () => {
    store.setEditLock('This presentation is view-only.');
    expect(await replaceMedia(request({}))).toBe('refused');
    expect(status).toEqual(['This presentation is view-only.']);
    expect((window as unknown as { api: { importAssetFiles: ReturnType<typeof vi.fn> } }).api.importAssetFiles).not.toHaveBeenCalled();
  });

  it('refuses a file of the wrong kind by its name, before uploading', async () => {
    expect(await replaceMedia(request({ file: new File([new Uint8Array([1])], 'talk.mp4', { type: 'video/mp4' }) }))).toBe('refused');
    expect(status).toEqual(["Couldn't replace chart.png: A picture can only be replaced with another picture, not a video."]);
    expect((window as unknown as { api: { importAssetFiles: ReturnType<typeof vi.fn> } }).api.importAssetFiles).not.toHaveBeenCalled();
  });
});

describe('right-click Replace… on a picture used elsewhere too', () => {
  it('asks, naming how often the file is used, before anything uploads', async () => {
    const done = replaceMedia(request({}));
    await untilUploading();
    expect(choice).toHaveBeenCalledTimes(1);
    const asked = choice.mock.calls[0][0] as dialogs.ChoiceDialogOptions;
    expect(asked.title).toBe('Replace chart.png?');
    expect(asked.description).toBe('This picture is also used 2 more times (3 uses on 2 slides). Show chart-v2.png only here, or everywhere chart.png is used?');
    expect([asked.confirmLabel, asked.alternateLabel]).toEqual(['Only this one', 'Everywhere']);
    finishUpload!([asset()]);
    await done;
    expect([srcOf('a'), srcOf('b')]).toEqual([NEW, OLD]);
  });

  it('"Everywhere" changes every use, as one undo step', async () => {
    choice.mockResolvedValue('alternate');
    const done = replaceMedia(request({}));
    await untilUploading();
    finishUpload!([asset()]);
    expect(await done).toBe('replaced');
    expect([srcOf('a'), srcOf('b'), store.get().deck.slides[1].background.image]).toEqual([NEW, NEW, NEW]);
    expect(status.at(-1)).toBe('Replaced chart.png with chart-v2.png on 2 slides');
    store.undo();
    expect([srcOf('a'), srcOf('b'), store.get().deck.slides[1].background.image]).toEqual([OLD, OLD, OLD]);
  });

  it('Cancel uploads nothing and changes nothing', async () => {
    choice.mockResolvedValue('cancel');
    const before = JSON.stringify(store.get().deck);
    expect(await replaceMedia(request({}))).toBe('cancelled');
    expect((window as unknown as { api: { importAssetFiles: ReturnType<typeof vi.fn> } }).api.importAssetFiles).not.toHaveBeenCalled();
    expect(JSON.stringify(store.get().deck)).toBe(before);
  });

  it('does not ask when the picture is the only use of its file', async () => {
    store.commit((d) => {
      d.slides[0].elements = d.slides[0].elements.filter((el) => el.id === 'a');
      d.slides[1].background = { color: null, image: null };
    }, { label: 'Leave one use' });
    const done = replaceMedia(request({}));
    await untilUploading();
    finishUpload!([asset()]);
    expect(await done).toBe('replaced');
    expect(choice).not.toHaveBeenCalled();
  });
});
