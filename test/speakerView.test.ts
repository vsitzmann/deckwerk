// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeck, parseDeck, type Deck } from '../src/shared/deck.js';
import type { PresentationCommand, PresentationState } from '../src/shared/ipc.js';
import {
  bindSpeakerKeys,
  createSpeakerView,
  NEXT_SPLIT,
  NOTES_SCALE_KEY,
  NOTES_SCALES,
  SIDEBAR_SPLIT,
  SLIDE_TIMER_HIDDEN_KEY,
  type SpeakerViewOptions,
} from '../src/renderer/presenter/speakerView.js';

/**
 * The Speaker View is shared by the desktop window and the browser
 * collaboration client. These cover the component itself, which is where both
 * of them get their previews, timers, position label and controls.
 */

function deckOf(names: string[], skipped: number[] = []): Deck {
  return parseDeck({
    ...emptyDeck('Talk'),
    slides: names.map((name, index) => ({
      id: `s${index + 1}`,
      name,
      skipped: skipped.includes(index),
      elements: [{
        id: `t${index + 1}`, type: 'text', x: 0, y: 0, w: 800, h: 200, html: name,
      }],
    })),
  });
}

function state(over: Partial<PresentationState> = {}): PresentationState {
  return {
    cursor: { slide: 0, step: 0 },
    steps: 1,
    startedAt: 0,
    slideStartedAt: 0,
    ...over,
  };
}

describe('speaker view', () => {
  let host: HTMLElement;
  let commands: PresentationCommand[];

  const open = (over: Partial<SpeakerViewOptions> = {}) => createSpeakerView({
    host,
    resolveSrc: (src) => src,
    onCommand: (command) => commands.push(command),
    ...over,
  });

  // Stubs (storage, the window api) never outlive the test that made them, pass or fail.
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    document.body.replaceChildren();
    host = document.createElement('div');
    document.body.appendChild(host);
    commands = [];
  });

  it('previews the current and the following slide', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method', 'Results']));
    view.setState(state({ cursor: { slide: 1, step: 0 } }));

    expect(host.querySelector('.speaker-current')!.textContent).toContain('Method');
    expect(host.querySelector('.speaker-next')!.textContent).toContain('Results');
    view.destroy();
  });

  it('skips hidden slides when choosing the next preview', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Backup', 'Backup 2', 'Results'], [1, 2]));
    view.setState(state({ cursor: { slide: 0, step: 0 } }));

    expect(host.querySelector('.speaker-next')!.textContent).toContain('Results');
    view.destroy();
  });

  it('shows nothing after the last slide of a bounded range', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method', 'Results']));
    view.setState(state({ cursor: { slide: 1, step: 0 }, range: { start: 0, end: 1 } }));

    expect(host.querySelector('.speaker-next')!.children).toHaveLength(0);
    view.destroy();
  });

  it('shows the current slide\'s speaker notes', () => {
    const view = open();
    const deck = deckOf(['Intro', 'Method']);
    deck.slides[1]!.notes = 'Say <b>this</b>\nthen that';
    view.setDeck(deck);
    const notes = host.querySelector('.speaker-notes')!;
    expect((notes as HTMLTextAreaElement).value).toBe('');

    view.setState(state({ cursor: { slide: 1, step: 0 } }));
    expect((notes as HTMLTextAreaElement).value).toBe('Say <b>this</b>\nthen that');
    expect(notes.children).toHaveLength(0);
    view.destroy();
  });

  it('edits notes for the current slide and keeps typing out of the presentation shortcuts', () => {
    const edits: Array<{ slideId: string; notes: string }> = [];
    const view = open({ onNotesChange: (slideId, notes) => edits.push({ slideId, notes }) });
    view.setDeck(deckOf(['Intro', 'Method']));
    view.setState(state({ cursor: { slide: 1, step: 0 } }));
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
    const notes = host.querySelector<HTMLTextAreaElement>('.speaker-notes')!;
    notes.focus();
    notes.value = '- First point\n- Second point';
    notes.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    notes.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(commands).toEqual([]);

    notes.dispatchEvent(new Event('change'));
    expect(edits).toEqual([{ slideId: 's2', notes: '- First point\n- Second point' }]);
    view.setState(state({ cursor: { slide: 0, step: 0 } }));
    expect(notes.value).toBe('');
    unbind();
    view.destroy();
  });

  it('keeps a seeded walk of note edits and slide jumps on their slide ids', () => {
    const deck = deckOf(['Intro', 'Method', 'Results']);
    const saved = new Map<string, string>();
    const view = open({ onNotesChange: (slideId, notes) => saved.set(slideId, notes) });
    view.setDeck(deck);
    const notes = host.querySelector<HTMLTextAreaElement>('.speaker-notes')!;
    let seed = 17;
    let slide = 0;
    view.setState(state({ cursor: { slide, step: 0 } }));
    for (let step = 0; step < 30; step += 1) {
      seed = (seed * 16807) % 2147483647;
      if (seed % 3 === 0) {
        slide = seed % deck.slides.length;
        view.setState(state({ cursor: { slide, step: 0 } }));
      } else {
        notes.value = `Note ${step}`;
        notes.dispatchEvent(new Event('change'));
      }
      expect(notes.value).toBe(saved.get(deck.slides[slide].id) ?? '');
    }
    for (const item of deck.slides) expect(item.notes).toBe(saved.get(item.id) ?? '');
    view.destroy();
  });

  it('excludes hidden slides from the counter and overview', () => {
    const view = open();
    view.setDeck(deckOf(['Hidden intro', 'Intro', 'Hidden detail', 'Results'], [0, 2]));
    view.setState(state({ cursor: { slide: 3, step: 0 } }));
    expect(host.querySelector('.speaker-position')!.textContent).toContain('Slide 2 / 2');
    view.destroy();
  });

  it('reports slide and build position', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method', 'Results']));
    view.setState(state({ cursor: { slide: 2, step: 1 }, steps: 4 }));

    expect(host.querySelector('.speaker-position')!.textContent)
      .toBe('Slide 3 / 3 · Build 2 / 4');
    view.destroy();
  });

  it('runs a presentation timer, a per-slide timer and a wall clock', () => {
    let now = 1_000_000;
    const view = open({ now: () => now });
    view.setDeck(deckOf(['Intro']));
    view.setState(state({ startedAt: now - 125_000, slideStartedAt: now - 42_000 }));

    expect(host.querySelector('.speaker-presentation-timer')!.textContent).toBe('02:05');
    expect(host.querySelector('.speaker-slide-timer')!.textContent).toBe('00:42');
    expect(host.querySelector('.speaker-wall-clock')!.textContent).not.toBe('--:--');

    now += 30_000;
    view.tick();
    expect(host.querySelector('.speaker-presentation-timer')!.textContent).toBe('02:35');
    view.destroy();
  });

  it('sends every presenter control as a command', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method']));

    host.querySelector<HTMLButtonElement>('.speaker-prev')!.click();
    host.querySelector<HTMLButtonElement>('.speaker-next-button')!.click();
    host.querySelector<HTMLButtonElement>('.speaker-blank')!.click();
    host.querySelector<HTMLButtonElement>('.speaker-reset-timer')!.click();
    host.querySelector<HTMLButtonElement>('.speaker-swap')!.click();
    host.querySelector<HTMLButtonElement>('.speaker-end')!.click();

    expect(commands.map((command) => command.type))
      .toEqual(['prev', 'next', 'toggleBlank', 'resetTimer', 'swapDisplays', 'exit']);
    view.destroy();
  });

  it('steps the notes text size with − and +, within limits, and remembers it per machine', () => {
    const stored = memoryStorage();
    const view = open();
    view.setDeck(deckOf(['Intro']));
    const smaller = host.querySelector<HTMLButtonElement>('.speaker-notes-smaller')!;
    const larger = host.querySelector<HTMLButtonElement>('.speaker-notes-larger')!;
    const scale = () => host.style.getPropertyValue('--speaker-notes-scale');
    expect(scale()).toBe('1');

    larger.click();
    larger.click();
    expect(scale()).toBe('1.35');
    smaller.click();
    expect(scale()).toBe('1.15');
    // Resizing the text is not a presenter command.
    expect(commands).toEqual([]);

    for (let i = 0; i < NOTES_SCALES.length; i += 1) larger.click();
    expect(scale()).toBe(String(NOTES_SCALES.at(-1)));
    expect(larger.disabled).toBe(true);
    for (let i = 0; i < NOTES_SCALES.length; i += 1) smaller.click();
    expect(scale()).toBe(String(NOTES_SCALES[0]));
    expect(smaller.disabled).toBe(true);
    expect(larger.disabled).toBe(false);
    view.destroy();
    expect(scale()).toBe('');

    // The next Speaker View on this machine opens at the size last chosen.
    const reopened = open();
    expect(host.style.getPropertyValue('--speaker-notes-scale')).toBe(String(NOTES_SCALES[0]));
    expect(stored.get(NOTES_SCALE_KEY)).toBe(String(NOTES_SCALES[0]));
    reopened.destroy();
  });

  /** This environment's own localStorage is not a working Storage; the view's is per machine. */
  const memoryStorage = (): Map<string, string> => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    return stored;
  };

  /** jsdom lays nothing out: give an element the box a browser would have. */
  const placeAt = (element: Element, box: { left?: number; top?: number; width: number; height: number }) => {
    const left = box.left ?? 0;
    const top = box.top ?? 0;
    Object.defineProperty(element, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left, top, x: left, y: top, width: box.width, height: box.height,
        right: left + box.width, bottom: top + box.height, toJSON: () => ({}),
      }),
    });
  };
  /** A pointer event as a mouse sends it; jsdom has no PointerEvent constructor. */
  const pointer = (element: Element, type: string, at: { x?: number; y?: number } = {}) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: at.x ?? 0, clientY: at.y ?? 0 });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    element.dispatchEvent(event);
  };

  it('drags the split between the slide and the notes, within limits, and remembers it', () => {
    const stored = memoryStorage();
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method']));
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
    const splitter = host.querySelector<HTMLElement>('.speaker-splitter')!;
    // A layout 1000 wide with the 20px bar: the two sides divide the other 980.
    placeAt(host.querySelector('.speaker-layout')!, { width: 1000, height: 700 });
    placeAt(splitter, { width: 20, height: 700 });
    /** Where the bar's centre is for a share: right of it lie the notes side and half the bar. */
    const barCentre = (share: number) => 1000 - share * 980 - 10;
    const side = () => Number.parseFloat(host.style.getPropertyValue('--speaker-side-share'));

    expect(side()).toBeCloseTo(SIDEBAR_SPLIT.defaultShare, 4);
    expect(splitter.getAttribute('role')).toBe('separator');

    // Pressing on the bar's centre and moving nowhere leaves the split where it was: no jump.
    pointer(splitter, 'pointerdown', { x: barCentre(SIDEBAR_SPLIT.defaultShare) });
    pointer(splitter, 'pointermove', { x: barCentre(SIDEBAR_SPLIT.defaultShare) });
    expect(side()).toBeCloseTo(SIDEBAR_SPLIT.defaultShare, 6);
    // The bar's centre follows the pointer.
    pointer(splitter, 'pointermove', { x: barCentre(0.4) });
    expect(side()).toBeCloseTo(0.4, 6);
    // Kept once the drag ends, not on every move.
    expect(stored.has(SIDEBAR_SPLIT.key)).toBe(false);
    pointer(splitter, 'pointermove', { x: 50 });
    expect(side()).toBeCloseTo(SIDEBAR_SPLIT.max, 6);
    pointer(splitter, 'pointermove', { x: 990 });
    expect(side()).toBeCloseTo(SIDEBAR_SPLIT.min, 6);
    pointer(splitter, 'pointerup', { x: 990 });
    expect(Number(stored.get(SIDEBAR_SPLIT.key))).toBeCloseTo(SIDEBAR_SPLIT.min, 4);
    // A move after the drag ended changes nothing; a drag is not a presenter command.
    pointer(splitter, 'pointermove', { x: 500 });
    expect(side()).toBeCloseTo(SIDEBAR_SPLIT.min, 6);
    expect(commands).toEqual([]);

    // The browser taking the pointer capture away ends a drag as a release does.
    pointer(splitter, 'pointerdown', { x: 990 });
    pointer(splitter, 'pointermove', { x: barCentre(0.4) });
    expect(host.classList.contains('resizing-split')).toBe(true);
    pointer(splitter, 'lostpointercapture');
    expect(host.classList.contains('resizing-split')).toBe(false);
    expect(splitter.classList.contains('dragging')).toBe(false);
    expect(Number(stored.get(SIDEBAR_SPLIT.key))).toBeCloseTo(0.4, 4);
    pointer(splitter, 'pointermove', { x: 990 });
    expect(side()).toBeCloseTo(0.4, 6);

    // The bar has no keyboard control: an arrow on it is the presenter's, as anywhere else.
    expect(splitter.hasAttribute('tabindex')).toBe(false);
    splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(side()).toBeCloseTo(0.4, 6);
    expect(commands.map((command) => command.type)).toEqual(['prev']);
    view.destroy();
    expect(host.style.getPropertyValue('--speaker-side-share')).toBe('');

    // The next Speaker View opens at the split last chosen; double-click restores the default and forgets it.
    const reopened = open();
    expect(side()).toBeCloseTo(0.4, 6);
    host.querySelector<HTMLElement>('.speaker-splitter')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(side()).toBeCloseTo(SIDEBAR_SPLIT.defaultShare, 4);
    expect(stored.has(SIDEBAR_SPLIT.key)).toBe(false);
    reopened.destroy();
    unbind();
  });

  it('drags the bar between the next slide and the notes, within limits, and remembers it', () => {
    const stored = memoryStorage();
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method']));
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
    const bar = host.querySelector<HTMLElement>('.speaker-next-splitter')!;
    const next = () => Number.parseFloat(host.style.getPropertyValue('--speaker-next-track'));
    const notes = () => Number.parseFloat(host.style.getPropertyValue('--speaker-notes-track'));

    expect(bar.getAttribute('role')).toBe('separator');
    expect(bar.getAttribute('aria-orientation')).toBe('horizontal');
    expect(bar.hasAttribute('tabindex')).toBe(false);
    // It sits between the next slide and the timers.
    expect(bar.previousElementSibling?.classList.contains('next-panel')).toBe(true);
    expect(bar.nextElementSibling?.classList.contains('timers')).toBe(true);
    expect(next()).toBeCloseTo(NEXT_SPLIT.defaultShare, 6);
    expect(next() + notes()).toBeCloseTo(1, 6);

    // The next slide from y=100, 300 tall, and notes 278 tall: 578px for the
    // two to divide; the 22px bar's centre follows the pointer.
    placeAt(host.querySelector('.next-panel')!, { top: 100, width: 500, height: 300 });
    placeAt(bar, { top: 400, width: 500, height: 22 });
    placeAt(host.querySelector('.notes-panel')!, { top: 622, width: 500, height: 278 });
    const at = (share: number) => ({ y: 100 + 11 + share * 578 });
    pointer(bar, 'pointerdown', at(NEXT_SPLIT.defaultShare));
    pointer(bar, 'pointermove', at(0.3));
    expect(next()).toBeCloseTo(0.3, 6);
    expect(notes()).toBeCloseTo(0.7, 6);
    expect(stored.has(NEXT_SPLIT.key)).toBe(false);
    pointer(bar, 'pointermove', at(2));
    expect(next()).toBeCloseTo(NEXT_SPLIT.max, 6);
    pointer(bar, 'pointermove', at(-1));
    expect(next()).toBeCloseTo(NEXT_SPLIT.min, 6);
    pointer(bar, 'pointerup', at(-1));
    expect(Number(stored.get(NEXT_SPLIT.key))).toBeCloseTo(NEXT_SPLIT.min, 4);
    // The other bar is a separate choice.
    expect(stored.has(SIDEBAR_SPLIT.key)).toBe(false);

    // Arrows on the bar are the presenter's, as anywhere else.
    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(next()).toBeCloseTo(NEXT_SPLIT.min, 6);
    expect(commands.map((command) => command.type)).toEqual(['next']);
    view.destroy();
    expect(host.style.getPropertyValue('--speaker-next-track')).toBe('');

    const reopened = open();
    expect(next()).toBeCloseTo(NEXT_SPLIT.min, 6);
    host.querySelector<HTMLElement>('.speaker-next-splitter')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(next()).toBeCloseTo(NEXT_SPLIT.defaultShare, 6);
    expect(stored.has(NEXT_SPLIT.key)).toBe(false);
    reopened.destroy();
    stored.set(NEXT_SPLIT.key, '3');
    const clamped = open();
    expect(next()).toBeCloseTo(NEXT_SPLIT.max, 6);
    clamped.destroy();
    unbind();
  });

  it('leaves a bar where it is when a drag has no layout to measure against', () => {
    memoryStorage();
    const view = open();
    const bar = host.querySelector<HTMLElement>('.speaker-next-splitter')!;
    pointer(bar, 'pointerdown', { y: 10 });
    pointer(bar, 'pointermove', { y: 500 });
    expect(Number.parseFloat(host.style.getPropertyValue('--speaker-next-track'))).toBeCloseTo(NEXT_SPLIT.defaultShare, 6);
    pointer(bar, 'pointerup', { y: 500 });
    view.destroy();
  });


  it('ignores a stored split outside the limits rather than opening unusable', () => {
    const stored = memoryStorage();
    stored.set(SIDEBAR_SPLIT.key, '0.99');
    const view = open();
    expect(Number.parseFloat(host.style.getPropertyValue('--speaker-side-share'))).toBeCloseTo(SIDEBAR_SPLIT.max, 6);
    view.destroy();
    // Garbled or empty is the default, not the minimum `Number('')` would make it.
    for (const raw of ['wide', '']) {
      stored.set(SIDEBAR_SPLIT.key, raw);
      const garbled = open();
      expect(Number.parseFloat(host.style.getPropertyValue('--speaker-side-share'))).toBeCloseTo(SIDEBAR_SPLIT.defaultShare, 4);
      garbled.destroy();
    }
  });

  describe('the laser pointer', () => {
    const lasers = () => commands.filter((command) => command.type === 'laser')
      .map((command) => (command as Extract<PresentationCommand, { type: 'laser' }>).at);
    /** A view on slide 1 whose current preview's slide is 800×450 at (100, 50). */
    const pointingView = (over: Partial<SpeakerViewOptions> = {}) => {
      const view = open(over);
      view.setDeck(deckOf(['Intro', 'Method']));
      const stage = host.querySelector('.speaker-current .stage')!;
      placeAt(stage, { left: 100, top: 50, width: 800, height: 450 });
      return { view, current: host.querySelector<HTMLElement>('.speaker-current')! };
    };
    const dot = () => document.querySelector<HTMLElement>('.laser-pointer');

    it('is toggled by its button under the current slide and by L, but not Ctrl/Cmd+L', () => {
      const { view } = pointingView();
      const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
      const button = host.querySelector<HTMLButtonElement>('.current-panel .speaker-current-tools .speaker-laser')!;
      expect(button.getAttribute('aria-pressed')).toBe('false');

      button.click();
      expect(view.isLaserOn()).toBe(true);
      expect(button.getAttribute('aria-pressed')).toBe('true');
      expect(host.classList.contains('laser-on')).toBe(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
      expect(view.isLaserOn()).toBe(false);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'L', bubbles: true }));
      expect(view.isLaserOn()).toBe(true);
      for (const modifier of ['ctrlKey', 'metaKey', 'altKey'] as const) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', [modifier]: true, bubbles: true }));
      }
      expect(view.isLaserOn()).toBe(true);
      // Toggling is the speaker's own: nothing goes to the audience until it points.
      expect(commands).toEqual([]);
      unbind();
      view.destroy();
    });

    it('sends where the pointer is on the slide, as fractions of it, and shows the same dot locally', () => {
      const { view, current } = pointingView();
      // Off: moving over the slide points at nothing.
      pointer(current, 'pointermove', { x: 500, y: 275 });
      expect(lasers()).toEqual([]);

      view.toggleLaser();
      pointer(current, 'pointermove', { x: 500, y: 275 });
      pointer(current, 'pointermove', { x: 300, y: 140 });
      expect(lasers()).toEqual([{ x: 0.5, y: 0.5 }, { x: 0.25, y: 0.2 }]);
      // The speaker sees it too, centred on the pointer.
      const local = dot()!;
      expect(local.hidden).toBe(false);
      const size = Number.parseFloat(local.style.width);
      expect(Number.parseFloat(local.style.left) + size / 2).toBeCloseTo(300, 6);
      expect(Number.parseFloat(local.style.top) + size / 2).toBeCloseTo(140, 6);

      // The same point again is not sent again.
      pointer(current, 'pointermove', { x: 300, y: 140 });
      expect(lasers()).toHaveLength(2);
      // Off the slide (the letterbox around it) and out of the preview both take it away, once.
      pointer(current, 'pointermove', { x: 50, y: 140 });
      pointer(current, 'pointerleave');
      expect(lasers()).toEqual([{ x: 0.5, y: 0.5 }, { x: 0.25, y: 0.2 }, null]);
      expect(local.hidden).toBe(true);
      view.destroy();
    });

    it('shows the dot at once when turned on with the pointer already over the slide', () => {
      const { view, current } = pointingView();
      // Resting on the slide with the laser off: the cursor is the pointer.
      pointer(current, 'pointermove', { x: 500, y: 275 });
      expect(lasers()).toEqual([]);
      // L hides the cursor; the dot must appear where it was, before any move.
      view.toggleLaser();
      expect(lasers()).toEqual([{ x: 0.5, y: 0.5 }]);
      expect(dot()!.hidden).toBe(false);
      view.toggleLaser();

      // With the pointer gone from the slide, turning it on shows nothing.
      pointer(current, 'pointerleave');
      view.toggleLaser();
      expect(lasers()).toEqual([{ x: 0.5, y: 0.5 }, null]);
      expect(dot()!.hidden).toBe(true);
      view.destroy();
    });

    it('takes the dot off the audience when it is turned off, or the view goes away', () => {
      const { view, current } = pointingView();
      view.toggleLaser();
      pointer(current, 'pointermove', { x: 500, y: 275 });
      view.toggleLaser();
      expect(lasers()).toEqual([{ x: 0.5, y: 0.5 }, null]);
      expect(dot()!.hidden).toBe(true);

      // Back on with the pointer still over the slide: the dot is back where it rests.
      view.toggleLaser();
      pointer(current, 'pointermove', { x: 700, y: 275 });
      view.destroy();
      expect(lasers()).toEqual([{ x: 0.5, y: 0.5 }, null, { x: 0.5, y: 0.5 }, { x: 0.75, y: 0.5 }, null]);
      // Its dot goes with it.
      expect(dot()).toBeNull();
    });

    it('is absent where the shell cannot carry it', () => {
      const { view, current } = pointingView({ laser: false });
      expect(host.querySelector('.speaker-laser')).toBeNull();
      expect(host.querySelector('.speaker-current-tools')).toBeNull();
      const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
      expect(view.isLaserOn()).toBe(false);
      pointer(current, 'pointermove', { x: 500, y: 275 });
      expect(commands).toEqual([]);
      unbind();
      view.destroy();
    });
  });

  it('hides and shows the time on the current slide, and remembers the choice', () => {
    const stored = memoryStorage();
    let now = 1_000_000;
    const view = open({ now: () => now });
    view.setDeck(deckOf(['Intro']));
    view.setState(state({ startedAt: now - 90_000, slideStartedAt: now - 30_000 }));
    const toggle = host.querySelector<HTMLButtonElement>('.speaker-slide-timer-toggle')!;
    const timer = host.querySelector<HTMLElement>('.speaker-slide-timer')!;
    expect(timer.hidden).toBe(false);
    expect(toggle.textContent).toBe('Hide');

    toggle.click();
    expect(timer.hidden).toBe(true);
    expect(toggle.textContent).toBe('Show');
    // Only the slide clock goes; the talk's own clock keeps counting.
    now += 5_000;
    view.tick();
    expect(host.querySelector('.speaker-presentation-timer')!.textContent).toBe('01:35');
    expect(commands).toEqual([]);
    expect(stored.get(SLIDE_TIMER_HIDDEN_KEY)).toBe('1');
    view.destroy();

    const reopened = open();
    const toggleAgain = host.querySelector<HTMLButtonElement>('.speaker-slide-timer-toggle')!;
    expect(host.querySelector<HTMLElement>('.speaker-slide-timer')!.hidden).toBe(true);
    toggleAgain.click();
    expect(host.querySelector<HTMLElement>('.speaker-slide-timer')!.hidden).toBe(false);
    expect(stored.has(SLIDE_TIMER_HIDDEN_KEY)).toBe(false);
    reopened.destroy();
  });

  it('opens a docked slide rail and jumps to a chosen slide', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Hidden', 'Method', 'Results'], [1]));
    view.setState(state({ cursor: { slide: 2, step: 0 } }));
    host.querySelector<HTMLButtonElement>('.speaker-slides')!.click();

    const overview = host.querySelector<HTMLElement>('.speaker-overview')!;
    const slides = [...overview.querySelectorAll<HTMLButtonElement>('.speaker-overview-slide')];
    expect(overview.hidden).toBe(false);
    expect(slides.map((slide) => slide.dataset.slide)).toEqual(['0', '1', '2', '3']);
    expect(slides[1].querySelector('.speaker-overview-hidden')!.textContent).toBe('Hidden');
    expect(slides[2].getAttribute('aria-current')).toBe('true');
    expect(slides[3].querySelector('.preview')!.textContent).toContain('Results');

    slides[1].click();
    slides[3].click();
    expect(commands).toEqual([{ type: 'goTo', slide: 1 }, { type: 'goTo', slide: 3 }]);
    expect(overview.hidden).toBe(false);
    expect(host.classList.contains('overview-open')).toBe(true);
    view.destroy();
  });

  it('opens the full grid with G and returns to the rail on Escape', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Backup', 'Results'], [1]));
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
    view.toggleOverview();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', cancelable: true }));
    expect(host.classList.contains('overview-grid')).toBe(true);
    expect(host.querySelector('.speaker-overview')!.getAttribute('role')).toBe('dialog');
    expect(host.querySelectorAll('.speaker-overview-slide')).toHaveLength(3);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(host.classList.contains('overview-open')).toBe(true);
    expect(view.isGridOpen()).toBe(false);
    expect(commands).toEqual([]);
    unbind();
    view.destroy();
  });

  it('returns to the presentation after choosing a slide in the grid', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Backup', 'Results'], [1]));
    view.toggleGrid();

    host.querySelector<HTMLButtonElement>('.speaker-overview-slide[data-slide="1"]')!.click();

    expect(commands).toEqual([{ type: 'goTo', slide: 1 }]);
    expect(view.isOverviewOpen()).toBe(false);
    view.destroy();
  });

  it('lets focused controls handle Enter and Space without advancing', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method']));
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
    const slides = host.querySelector<HTMLButtonElement>('.speaker-slides')!;

    slides.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(commands).toEqual([]);
    slides.click();
    const tile = host.querySelector<HTMLButtonElement>('.speaker-overview-slide')!;
    tile.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(commands).toEqual([]);

    unbind();
    view.destroy();
  });

  it('shows only slides in the presentation range', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method', 'Results', 'Appendix']));
    view.setState(state({ cursor: { slide: 1, step: 0 }, range: { start: 1, end: 2 } }));
    view.toggleOverview();

    expect([...host.querySelectorAll<HTMLElement>('.speaker-overview-slide')]
      .map((slide) => slide.dataset.slide)).toEqual(['1', '2']);
    view.destroy();
  });

  it('omits the swap control, rather than disabling it, where roles cannot trade', () => {
    const view = open({ canSwapDisplays: false });
    expect(host.querySelector('.speaker-swap')).toBeNull();
    view.destroy();
  });

  it('relabels the swap control for shells that exchange roles in place', () => {
    const view = open({ swapLabel: 'Switch views', swapTitle: 'Swap the two windows' });
    const swap = host.querySelector<HTMLButtonElement>('.speaker-swap')!;
    expect(swap.textContent).toBe('Switch views');
    expect(swap.title).toBe('Swap the two windows');
    view.destroy();
  });

  it('hands preview videos back before discarding a stage', () => {
    // Every advance rebuilds both previews. A video still waiting for its
    // poster frame is held by a module-global capture map, so dropping the
    // subtree without releasing it leaks one stage per step for the length of
    // the talk. Measured as real DOM growth by the opt-in performance gate;
    // caught here cheaply.
    const deck = deckOf(['Clip', 'After']);
    deck.slides[0].elements.push({
      id: 'clip', type: 'video', src: 'assets/demo.mp4', fit: 'contain',
      x: 0, y: 0, w: 640, h: 360, rot: 0, z: 2, opacity: 1, class: [], style: {},
      autoplay: false, loop: true, muted: true, controls: false,
      start: 0, end: null, poster: null, sourceBox: null,
    });
    const view = open();
    view.setDeck(deck);
    view.setState(state({ cursor: { slide: 0, step: 0 } }));

    const discarded = host.querySelector<HTMLVideoElement>('.speaker-current video');
    expect(discarded).not.toBeNull();
    expect(discarded!.getAttribute('src')).not.toBeNull();

    view.setState(state({ cursor: { slide: 1, step: 0 } }));

    expect(discarded!.isConnected).toBe(false);
    expect(discarded!.getAttribute('src')).toBeNull();
    view.destroy();
  });

  describe('live video', () => {
    // jsdom has no media stack: a clip is paused until played, and says so with its events.
    const paused = new WeakMap<HTMLMediaElement, boolean>();
    const originals = {
      play: HTMLMediaElement.prototype.play,
      pause: HTMLMediaElement.prototype.pause,
      paused: Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused'),
    };
    beforeEach(() => {
      Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
        configurable: true,
        get(this: HTMLMediaElement) { return paused.get(this) ?? true; },
      });
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        paused.set(this, false);
        this.dispatchEvent(new Event('play'));
        return Promise.resolve();
      };
      HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
        paused.set(this, true);
        this.dispatchEvent(new Event('pause'));
      };
    });
    afterEach(() => {
      HTMLMediaElement.prototype.play = originals.play;
      HTMLMediaElement.prototype.pause = originals.pause;
      if (originals.paused) Object.defineProperty(HTMLMediaElement.prototype, 'paused', originals.paused);
    });

    function clip(id: string, extra: Record<string, unknown> = {}): Deck['slides'][number]['elements'][number] {
      return {
        id, type: 'video', src: `assets/${id}.mp4`, fit: 'contain',
        x: 0, y: 0, w: 640, h: 360, rot: 0, z: 2, opacity: 1, class: [], style: {},
        autoplay: true, loop: true, muted: false, controls: true,
        start: 2, end: 12, poster: null, sourceBox: null,
        ...extra,
      } as Deck['slides'][number]['elements'][number];
    }

    /** A clip on the first two slides, and a build on the first. */
    function clipDeck(): Deck {
      const deck = deckOf(['Clip', 'Next clip', 'Plain']);
      deck.slides[0].elements.push(clip('clip'));
      deck.slides[0].timeline = [{
        id: 'build', trigger: { on: 'click', ref: null, delay: 0 },
        action: { type: 'appear', target: 't1', value: null },
      }] as Deck['slides'][number]['timeline'];
      deck.slides[1].elements.push(clip('later'));
      return deck;
    }

    const currentClip = () => host.querySelector<HTMLVideoElement>('.speaker-current video')!;
    const ready = (video: HTMLVideoElement): void => {
      Object.defineProperty(video, 'readyState', { value: HTMLMediaElement.HAVE_ENOUGH_DATA, configurable: true });
    };

    it('plays the current slide\'s clips, silent and without their own controls; the next slide\'s stay stills', () => {
      const view = open();
      view.setDeck(clipDeck());
      view.setState(state({ cursor: { slide: 0, step: 0 }, steps: 2 }));

      const video = currentClip();
      expect(video.dataset.speakerLive).toBe('true');
      expect(video.getAttribute('src')).toBe('assets/clip.mp4');
      expect(video.muted).toBe(true);
      expect(video.controls).toBe(false);
      expect(host.querySelector<HTMLVideoElement>('.speaker-next video')!.dataset.speakerLive).toBeUndefined();
      // How far along it is, over the trim window: 2 s to 12 s.
      expect(host.querySelector('.speaker-current .speaker-video-time')!.textContent).toBe('0:00 / 0:10');
      view.destroy();
    });

    it('follows the audience\'s clip: where it is, how fast, and whether it plays', () => {
      let clock = 10_000;
      const view = open({ now: () => clock });
      view.setDeck(clipDeck());
      view.setState(state({ cursor: { slide: 0, step: 0 }, steps: 2 }));
      const video = currentClip();
      ready(video);

      // Reported a second ago at 5 s, playing at double speed: it is at 7 s by now.
      view.setVideos({ slide: 0, at: 9_000, videos: [{ id: 'clip', time: 5, paused: false, rate: 2 }] });
      expect(video.paused).toBe(false);
      expect(video.playbackRate).toBe(2);
      expect(video.currentTime).toBeCloseTo(7);

      // Within the drift allowed a playing copy, it is left to run.
      clock = 10_500;
      view.setVideos({ slide: 0, at: 10_500, videos: [{ id: 'clip', time: 7.1, paused: false, rate: 2 }] });
      expect(video.currentTime).toBeCloseTo(7);

      view.setVideos({ slide: 0, at: 10_500, videos: [{ id: 'clip', time: 8, paused: true, rate: 2 }] });
      expect(video.paused).toBe(true);
      expect(video.currentTime).toBeCloseTo(8);
      expect(host.querySelector('.speaker-current [data-speaker-clip]')!.hasAttribute('data-speaker-paused')).toBe(true);

      // A report for another slide does not steer this one's clips.
      video.play();
      view.setVideos({ slide: 1, at: 10_500, videos: [{ id: 'clip', time: 1, paused: false, rate: 1 }] });
      expect(video.paused).toBe(true);
      expect(video.currentTime).toBeCloseTo(8);
      view.destroy();
    });

    it('a click on a clip, or on a caption over it, plays or pauses it for the audience', () => {
      const view = open();
      view.setDeck(clipDeck());
      view.setState(state({ cursor: { slide: 0, step: 1 }, steps: 2 }));
      const node = currentClip().closest<HTMLElement>('[data-element-id]')!;
      node.getBoundingClientRect = () => ({ left: 100, top: 100, right: 400, bottom: 300 }) as DOMRect;
      const title = host.querySelector<HTMLElement>('.speaker-current [data-element-id="t1"]')!;
      const clickTitle = (x: number, y: number) => title.dispatchEvent(new MouseEvent('click', {
        bubbles: true, clientX: x, clientY: y,
      }));

      currentClip().click();
      clickTitle(200, 200);
      expect(commands).toEqual([
        { type: 'toggleVideo', element: 'clip' },
        { type: 'toggleVideo', element: 'clip' },
      ]);
      // Off the clip, a click on the slide is no command at all.
      clickTitle(50, 50);
      expect(commands).toHaveLength(2);
      view.destroy();
    });

    it('a build on the slide shown keeps its clip playing rather than loading it again', () => {
      const view = open();
      view.setDeck(clipDeck());
      view.setState(state({ cursor: { slide: 0, step: 0 }, steps: 2 }));
      const video = currentClip();
      const title = () => host.querySelector<HTMLElement>('.speaker-current [data-element-id="t1"]')!;
      expect(title().style.visibility).toBe('hidden');

      view.setState(state({ cursor: { slide: 0, step: 1 }, steps: 2 }));
      expect(currentClip()).toBe(video);
      expect(title().style.visibility).toBe('visible');

      // Leaving the slide lets the clip go, decoder and all.
      view.setState(state({ cursor: { slide: 2, step: 0 } }));
      expect(video.isConnected).toBe(false);
      expect(video.getAttribute('src')).toBeNull();
      view.destroy();
    });

    it('lets go of its live clips when it is destroyed', () => {
      const view = open();
      view.setDeck(clipDeck());
      view.setState(state({ cursor: { slide: 0, step: 0 }, steps: 2 }));
      const video = currentClip();
      view.destroy();
      expect(video.getAttribute('src')).toBeNull();
    });

    it('a view that must not load clips keeps every preview a still and offers no click', () => {
      const view = open({ liveVideo: false });
      view.setDeck(clipDeck());
      view.setState(state({ cursor: { slide: 0, step: 0 }, steps: 2 }));
      expect(currentClip().dataset.speakerLive).toBeUndefined();
      expect(host.querySelector('.speaker-video-transport')).toBeNull();
      currentClip().click();
      expect(commands).toEqual([]);
      view.destroy();
    });
  });

  it('stops its clock and clears the host when destroyed', () => {
    vi.useFakeTimers();
    try {
      const now = vi.fn(() => 0);
      const view = open({ now });
      view.setDeck(deckOf(['Intro']));
      view.destroy();
      const callsAtTeardown = now.mock.calls.length;
      vi.advanceTimersByTime(5_000);

      expect(now.mock.calls.length).toBe(callsAtTeardown);
      expect(host.children).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps the presenter keys onto commands and leaves other keys alone', () => {
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command));
    for (const key of ['ArrowRight', 'ArrowLeft', ' ', 'b', 'Escape', 'q']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    }
    expect(commands.map((command) => command.type))
      .toEqual(['next', 'prev', 'next', 'toggleBlank', 'exit']);

    unbind();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(commands).toHaveLength(5);
  });

  it('uses O for the rail, and Escape ends the show even while the rail is open', () => {
    const view = open();
    view.setDeck(deckOf(['Intro', 'Method']));
    const unbind = bindSpeakerKeys(window, (command) => commands.push(command), view);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', cancelable: true }));
    expect(view.isOverviewOpen()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    expect(commands).toEqual([{ type: 'next' }]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(commands).toEqual([{ type: 'next' }, { type: 'exit' }]);
    // The grid is a dialog over everything: Escape closes it first.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', cancelable: true }));
    expect(view.isGridOpen()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(view.isGridOpen()).toBe(false);
    expect(commands).toEqual([{ type: 'next' }, { type: 'exit' }]);
    unbind();
    view.destroy();
  });
});

describe('desktop Speaker View window', () => {
  /**
   * The Electron transport around the shared component: it is short, but it is
   * the only thing standing between the desktop window and a blank page, and
   * nothing else exercises it.
   */
  it('renders the deck it is handed and sends its controls back over IPC', async () => {
    document.body.replaceChildren();
    const root = document.createElement('main');
    root.id = 'root';
    document.body.appendChild(root);

    const sent: PresentationCommand[] = [];
    let deckListener: ((session: { deck: Deck }) => void) | null = null;
    let stateListener: ((state: PresentationState) => void) | null = null;
    const deck = deckOf(['Opening', 'Middle', 'Close']);
    vi.stubGlobal('api', {
      assetUrl: (src: string) => src,
      loadTheme: async () => '.role-title { color: red }',
      getDeck: async () => ({ deck }),
      onDeckState: (fn: (session: { deck: Deck }) => void) => { deckListener = fn; },
      onPresentState: (fn: (state: PresentationState) => void) => { stateListener = fn; },
      onPresentVideos: vi.fn(),
      sendPresentCommand: (command: PresentationCommand) => sent.push(command),
      editPresentNotes: vi.fn(),
    });

    vi.resetModules();
    await import('../src/renderer/presenter/main.js');
    // The initial getDeck() is a promise chain; let it settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(deckListener).not.toBeNull();
    expect(document.querySelector('.speaker-current')!.textContent).toContain('Opening');
    // The theme the deck is drawn with travels with it.
    expect([...document.head.querySelectorAll('style')]
      .some((tag) => tag.textContent?.includes('color: red'))).toBe(true);

    stateListener!({
      cursor: { slide: 1, step: 0 }, steps: 1, startedAt: 0, slideStartedAt: 0,
    });
    expect(document.querySelector('.speaker-position')!.textContent)
      .toBe('Slide 2 / 3 · Build 1 / 1');
    expect(document.querySelector('.speaker-next')!.textContent).toContain('Close');

    document.querySelector<HTMLButtonElement>('.speaker-swap')!.click();
    document.querySelector<HTMLButtonElement>('.speaker-end')!.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    expect(sent.map((command) => command.type)).toEqual(['swapDisplays', 'exit', 'next']);

  });
});
