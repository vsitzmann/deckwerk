// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { emptyDeck } from '../src/shared/deck.js';
import {
  bindEditorKeys,
  hasNativeCopySelection,
  type ClipboardActions,
  type ShellDeps,
} from '../src/renderer/editor/shellWiring.js';
import {
  EditorStore,
  copySlidesToClipboard,
  inAppClipboardToken,
} from '../src/renderer/editor/store.js';

/**
 * Text selected in the chrome — a chat message, a comment, a panel hint —
 * copies as that text. The reported bug: in the browser editor, Cmd+C on a
 * chat message copied the current slide instead, and what pasted elsewhere
 * was the in-app copy's `deckwerk-clipboard:` token.
 */
function select(node: Node): Selection {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function fakeClipboardData(data: Record<string, string>) {
  return {
    getData: (type: string) => data[type] ?? '',
    setData: (type: string, value: string) => { data[type] = value; },
    items: [],
  };
}

function dispatchCopy(clipboardData: unknown): Event {
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  window.dispatchEvent(event);
  return event;
}

let bound: { store: EditorStore; clipboard: ClipboardActions } | null = null;

function wire() {
  if (bound) return bound;
  (window as unknown as { api: unknown }).api = {};
  const store = new EditorStore(emptyDeck(), '/tmp/deck');
  const clipboard = {
    copyToClipboard: vi.fn(async () => {
      await copySlidesToClipboard(store);
      return 'slides' as const;
    }),
    cutToClipboard: vi.fn(async () => undefined),
    pasteClipboard: vi.fn(async () => undefined),
  } as unknown as ClipboardActions;
  const deps = {
    store, rail: {}, save: vi.fn(), setStatusMessage: vi.fn(),
    canvas: { isEditing: () => false, handleZoomShortcut: () => false },
  } as unknown as ShellDeps;
  bindEditorKeys(deps, clipboard);
  bound = { store, clipboard };
  return bound;
}

function key(k: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: k, ctrlKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

const LAYOUT = `
  <aside id="rail"><span class="rail-label">1</span></aside>
  <main id="canvas"><div class="slide-layer"><span class="slide-text">Slide words</span></div></main>
  <aside id="side"><div class="chat-list"><div class="chat-text">see slide 12</div></div></aside>`;

describe('copying text from the chrome', () => {
  it('copies a selected chat message as text, even after a slide was copied', async () => {
    const { clipboard } = wire();
    document.body.innerHTML = LAYOUT;
    // An earlier slide copy left its token behind.
    window.getSelection()!.removeAllRanges();
    key('c');
    await Promise.resolve();
    expect(inAppClipboardToken()).toBeTruthy();
    vi.mocked(clipboard.copyToClipboard).mockClear();

    select(document.querySelector('.chat-text')!);
    expect(hasNativeCopySelection()).toBe(true);
    const keydown = key('c');
    expect(keydown.defaultPrevented).toBe(false);
    expect(clipboard.copyToClipboard).not.toHaveBeenCalled();
    const data = fakeClipboardData({});
    const copy = dispatchCopy(data);
    // Left to the browser, which puts the selected text on the clipboard.
    expect(copy.defaultPrevented).toBe(false);
    expect(data.getData('text/plain')).toBe('');
  });

  it('does not cut the slide when Cmd+X is pressed over selected chrome text', () => {
    const { clipboard } = wire();
    document.body.innerHTML = LAYOUT;
    select(document.querySelector('.chat-text')!);
    const keydown = key('x');
    expect(keydown.defaultPrevented).toBe(false);
    expect(clipboard.cutToClipboard).not.toHaveBeenCalled();
  });

  it('still copies slides when the selection is on the slide or in the rail', () => {
    document.body.innerHTML = LAYOUT;
    expect(hasNativeCopySelection(select(document.querySelector('.slide-text')!))).toBe(false);
    expect(hasNativeCopySelection(select(document.querySelector('.rail-label')!))).toBe(false);
  });

  it('drops a chrome selection when the slide is clicked, so Cmd+C copies the slide again', () => {
    const { clipboard } = wire();
    document.body.innerHTML = LAYOUT;
    select(document.querySelector('.chat-text')!);
    document.querySelector('.slide-layer')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(window.getSelection()!.isCollapsed).toBe(true);
    vi.mocked(clipboard.copyToClipboard).mockClear();
    key('c');
    expect(clipboard.copyToClipboard).toHaveBeenCalled();
  });
});
