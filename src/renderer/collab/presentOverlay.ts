import type { PlaybackHost } from '../editor/buildPreview.js';
/**
 * Presenting from the editor tab, without an intermediate window.
 *
 * Browsers only grant fullscreen from a live user gesture, and a gesture does
 * not carry into a freshly opened popup — which is why Present used to land in
 * a plain window that needed a second click. Instead we mount the very same
 * present view in an iframe over the editor and fullscreen that element inside
 * the click handler, so the first click goes straight to fullscreen.
 *
 * With Speaker View the overlay takes the *speaker* role and a second window
 * carries the audience. That is the way round a browser can actually deliver:
 * the editor is already on the presenter's own screen, and the one window the
 * gesture is allowed to open is the one that has to travel to the projector.
 *
 * Unless the browser can see the projector. Chrome's Window Management API
 * lists the screens, and lets the click fullscreen an element on a chosen one
 * and then open a pop-up on another. With a second screen the overlay is the
 * *audience*, fullscreened onto the other screen, and the pop-up is Speaker
 * View, filling the laptop's own screen (or the editor's, when the screens do
 * not say which is the laptop's) — automatically, for plain Present too, as
 * the desktop app does (presentScreens.ts decides which is which).
 *
 * Unless the window manager will not let the browser choose. Tiling Wayland
 * compositors (Hyprland, as on Omarchy) fullscreen the window on the screen it
 * is already on, whatever screen Chrome asked for, and drop that fullscreen a
 * moment later; a pop-up opened over a fullscreen window there takes the
 * fullscreen for itself. So the show ended before it began. When the fullscreen
 * lands on the wrong screen, Present leaves it and falls back to one-screen
 * Speaker View: the audience in a window of its own, to move to the projector.
 */

import type { Deck } from '@shared/deck.js';
import { mediaVariantsSnapshot } from './mediaVariants.js';
import {
  audienceWindowFeatures,
  decideAfterScreenDetails,
  mayUseSecondScreen,
  planForPermission,
  sameScreen,
  speakerWindowFeatures,
  type ScreenArea,
  type ScreenDetailsLike,
  type WindowManagementPermission,
} from './presentScreens.js';

/** What the editor tab already knows, so the presentation need not re-fetch it. */
export interface PresentSeed {
  deck: Deck;
  themeCss: string;
  /** The editor tab's own peer id: its person is presenting, so is never offered the remote. */
  hostClientId?: string;
}

export interface PresentOptions {
  mode?: 'fullscreen' | 'windowed' | 'editor';
  playbackHost?: PlaybackHost;
  /** Inclusive last slide index when presenting a multi-slide rail selection. */
  endSlideIndex?: number;
  /**
   * Speaker View on one screen: the audience in its own window, this tab the
   * Speaker View. With a second screen Speaker View comes regardless.
   */
  speakerView?: boolean;
  /** Somewhere to report a blocked pop-up or a screen question; presenting continues regardless. */
  onStatus?: (message: string) => void;
  /** The show ended, by any route, while showing this slide. */
  onEnd?: (slideId: string) => void;
}

let overlay: HTMLIFrameElement | null = null;
let floatingWindow: Window | null = null;
let endPlayback: (() => void) | null = null;
/** Whether the current overlay has been fullscreen: only then does leaving fullscreen end it. */
let overlayFullscreen = false;
/**
 * A presentation that has not said hello by now never loaded: the editor
 * thought the server was there (a browser takes a moment to notice a dead
 * connection) and nothing could answer for present.html. Without this the
 * overlay stayed up, black, until Escape.
 */
const PRESENT_LOAD_TIMEOUT_MS = 12_000;
let helloTimer = 0;
export const PRESENT_DID_NOT_LOAD = 'The presentation did not load: the server is not answering. '
  + 'Present again once it is back, or once this browser holds the talk (the status line says "Available offline").';
export const PRESENT_NEEDS_POPUP = 'Speaker View needs a second window — allow pop-ups for this site, then present again.';
export const PRESENT_ASKING_FOR_SCREENS = 'To present on the other screen, allow window management in the browser\'s prompt.';
export const PRESENT_SCREENS_ALLOWED = 'Window management allowed — press Present again to show the slides on the other screen.';
export const PRESENT_SCREENS_REFUSED = 'Window management was not allowed, so Present uses this screen — press Present again to start.';
export const PRESENT_ON_THIS_SCREEN = 'Presenting on this screen — allow window management for this site to use the other screen.';
export const PRESENT_SPEAKER_VIEW_HERE = 'Speaker View is here — move the new window to the projector and press F for fullscreen.';
export const PRESENT_WINDOW_NOT_PLACED = 'This desktop keeps windows where it puts them, so the slides could not go to the other screen by themselves. '
  + 'Speaker View is here — move the new window to the projector and press F for fullscreen.';
// The fullscreen promise can resolve while the desktop is still animating
// the move. A 250 ms cutoff sent those shows down the misplaced-window
// fallback. currentscreenchange ends the wait as soon as the window lands.
const LANDING_GRACE_MS = 1_000;
let seedProvider: (() => PresentSeed) | null = null;
/**
 * The pop-up that is the presentation's other surface — the audience for a
 * one-screen Speaker View, Speaker View itself with two screens — so ending
 * here ends it too.
 */
let companionWindow: Window | null = null;
/** Bumped by every Present, so one that was overtaken while it waited gives up. */
let starts = 0;
/** The slide the presentation last reported showing, and who wants it at the end. */
let shownSlideId: string | null = null;
let onEnd: ((slideId: string) => void) | null = null;

function teardown(): void {
  // Ending the presentation must take both surfaces with it. The audience
  // window also hears the overlay's farewell on the presentation bus, but that
  // relies on the removed iframe getting a `pagehide`; closing it from here is
  // the direct route, and closing twice is harmless.
  if (companionWindow && !companionWindow.closed) companionWindow.close();
  companionWindow = null;
  clearTimeout(helloTimer);
  const floating = floatingWindow;
  floatingWindow = null;
  floating?.removeEventListener('message', onMessage);
  floating?.removeEventListener('pagehide', teardown);
  window.removeEventListener('pagehide', teardown);
  overlay?.remove();
  overlay = null;
  if (floating && !floating.closed) floating.close();
  endPlayback?.();
  endPlayback = null;
  window.removeEventListener('keydown', onEditorKey, true);
  seedProvider = null;
  const ended = onEnd;
  const slideId = shownSlideId;
  onEnd = null;
  shownSlideId = null;
  window.removeEventListener('message', onMessage);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  if (ended && slideId) ended(slideId);
}

function onEditorKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  teardown();
}

function onMessage(event: MessageEvent): void {
  if (event.origin !== location.origin) return;
  const type = (event.data as { type?: string } | null)?.type;
  // The presentation asks for the deck as soon as its script runs. Answering
  // from what this tab already holds is what makes it paint immediately: its
  // own WebSocket takes about a second to hand over a welcome, and until this
  // existed that second was a black screen.
  if (type === 'present-hello') {
    clearTimeout(helloTimer);
    const seed = seedProvider?.();
    const target = overlay?.contentWindow;
    if (seed && target) {
      target.postMessage(
        {
          type: 'present-seed',
          deck: seed.deck,
          themeCss: seed.themeCss,
          mediaVariants: mediaVariantsSnapshot(),
          hostClientId: seed.hostClientId,
        },
        location.origin,
      );
    }
    return;
  }
  if (type === 'present-at') {
    const slideId = (event.data as { slideId?: unknown }).slideId;
    if (typeof slideId === 'string') shownSlideId = slideId;
    return;
  }
  if (type !== 'present-exit') return;
  if (document.fullscreenElement) void document.exitFullscreen();
  teardown();
}

function onFullscreenChange(): void {
  // Escape (or the browser's own exit control) leaves fullscreen; that ends the
  // presentation, matching how the popup used to close. Only a presentation
  // that was fullscreen itself ends so: leaving fullscreen is asynchronous,
  // and the previous show's exit, landing after Present was pressed again,
  // took the new show down with it.
  if (overlay && document.fullscreenElement === overlay) {
    overlayFullscreen = true;
    return;
  }
  if (!document.fullscreenElement && overlayFullscreen) teardown();
}

/** Whether a presentation is running over this tab. */
export function isPresenting(): boolean {
  return overlay !== null;
}

/** `present.html` query for one surface of a presentation. */
export function presentUrl(
  deckId: string,
  slideIndex: number,
  extra: { endSlideIndex?: number; role?: 'speaker'; embed?: boolean; mode?: 'windowed' } = {},
): string {
  const params = new URLSearchParams({
    deck: deckId,
    slide: String(slideIndex + 1),
  });
  // Both bounds are 1-based in the URL, like `slide`.
  if (extra.endSlideIndex !== undefined) {
    params.set('endSlide', String(extra.endSlideIndex + 1));
  }
  if (extra.mode) params.set('mode', extra.mode);
  if (extra.role) params.set('role', extra.role);
  if (extra.embed) params.set('embed', '1');
  return `present.html?${params.toString()}`;
}

/** The Window Management API, where the browser has it (Chrome, Edge). */
interface WindowManagement {
  getScreenDetails: () => Promise<ScreenDetailsLike<ScreenArea>>;
}

function windowManagement(): WindowManagement | null {
  const getScreenDetails = (window as { getScreenDetails?: WindowManagement['getScreenDetails'] }).getScreenDetails;
  const isExtended = (window.screen as { isExtended?: boolean } | undefined)?.isExtended;
  if (!mayUseSecondScreen({ hasApi: typeof getScreenDetails === 'function', isExtended })) return null;
  return { getScreenDetails: () => getScreenDetails!.call(window) };
}

async function windowManagementPermission(): Promise<WindowManagementPermission> {
  try {
    const status = await navigator.permissions.query({ name: 'window-management' as PermissionName });
    return status.state;
  } catch {
    // A browser that does not know the name (Chrome before 111 called it
    // window-placement): the prompt is the way to find out.
    return 'unknown';
  }
}

/**
 * Whether the click that pressed Present still counts. Chrome's lasts a few
 * seconds, so it survives the quick awaits of an allowed lookup, but not a
 * person reading a permission prompt.
 */
function clickStillCounts(): boolean {
  const activation = (navigator as { userActivation?: { isActive: boolean } }).userActivation;
  return activation ? activation.isActive : true;
}

/**
 * Present the deck. One screen (or a browser that cannot tell): synchronously,
 * inside the click, exactly as always. A second screen that the person has let
 * the site see: the audience fullscreen on it and Speaker View on this one.
 * The first time, the browser asks; a presentation never starts half-way.
 */
export async function startPresenting(
  deckId: string,
  slideIndex: number,
  seed?: () => PresentSeed,
  options: PresentOptions = {},
): Promise<void> {
  teardown();
  const start = ++starts;
  if (options.mode === 'windowed') {
    await presentInFloatingWindow(deckId, slideIndex, seed, options, start);
    return;
  }
  if (options.mode === 'editor') {
    mountOverlay(deckId, slideIndex, seed, options, 'audience');
    return;
  }
  const screens = windowManagement();
  if (!screens) {
    presentOnThisScreen(deckId, slideIndex, seed, options);
    return;
  }
  const plan = planForPermission(await windowManagementPermission());
  if (start !== starts) return;
  if (plan === 'this-screen') {
    presentOnThisScreen(deckId, slideIndex, seed, options);
    return;
  }
  if (plan === 'ask') options.onStatus?.(PRESENT_ASKING_FOR_SCREENS);
  let details: ScreenDetailsLike<ScreenArea> | null = null;
  let home: ScreenArea | null = null;
  try {
    details = await screens.getScreenDetails();
    // The screen the editor is on now. `currentScreen` is live and follows the
    // window once it goes fullscreen on the other screen.
    home = details.currentScreen;
  } catch {
    details = null;
  }
  if (start !== starts) return;
  const decision = decideAfterScreenDetails({ details, home, activationLive: clickStillCounts() });
  if (decision.kind === 'present-again') {
    options.onStatus?.(decision.allowed ? PRESENT_SCREENS_ALLOWED : PRESENT_SCREENS_REFUSED);
    return;
  }
  if (decision.kind === 'this-screen') {
    if (plan === 'ask' && !details) options.onStatus?.(PRESENT_ON_THIS_SCREEN);
    presentOnThisScreen(deckId, slideIndex, seed, options);
    return;
  }
  // `details` is non-null here: a two-screen decision needs the screen list.
  await presentOnTwoScreens(deckId, slideIndex, seed, options, details!, decision.audience, decision.speaker);
}

/**
 * Whether the window is now on `target`. `currentScreen` is live; a moment's
 * grace covers a browser that reports the move just after the fullscreen.
 */
async function windowLandedOn(details: ScreenDetailsLike<ScreenArea>, target: ScreenArea): Promise<boolean> {
  if (sameScreen(details.currentScreen, target)) return true;
  return new Promise((resolve) => {
    const settle = (): void => {
      clearTimeout(timer);
      details.removeEventListener?.('currentscreenchange', check);
      resolve(sameScreen(details.currentScreen, target));
    };
    const check = (): void => {
      if (sameScreen(details.currentScreen, target)) settle();
    };
    const timer = window.setTimeout(settle, LANDING_GRACE_MS);
    details.addEventListener?.('currentscreenchange', check);
  });
}

/** Chrome's floating document surface has no address bar and stays above other windows. */
async function presentInFloatingWindow(
  deckId: string,
  slideIndex: number,
  seed: (() => PresentSeed) | undefined,
  options: PresentOptions,
  start: number,
): Promise<void> {
  const canvas = seed?.().deck.canvas ?? { w: 16, h: 9 };
  const width = Math.round(Math.min(960, screen.availWidth * 0.65, screen.availHeight * 0.65 * canvas.w / canvas.h));
  const height = Math.round(width * canvas.h / canvas.w);
  const pip = (window as Window & {
    documentPictureInPicture?: { requestWindow(options: { width: number; height: number; disallowReturnToOpener: boolean }): Promise<Window> };
  }).documentPictureInPicture;
  let floating: Window | null = null;
  if (pip) {
    try { floating = await pip.requestWindow({ width, height, disallowReturnToOpener: true }); }
    catch { /* A regular popup is the fallback on browsers that cannot open PiP here. */ }
  }
  if (!floating) floating = window.open('about:blank', `deckwerk-floating-${deckId}`,
    `popup,resizable=yes,width=${width},height=${height}`);
  if (!floating) {
    options.onStatus?.('In Window needs a floating window — allow pop-ups for this site and try again.');
    return;
  }
  if (start !== starts) { floating.close(); return; }
  floatingWindow = floating;
  floating.document.title = 'DeckWerk — Presenting';
  floating.document.documentElement.style.cssText = 'height:100%;background:#000';
  floating.document.body.style.cssText = 'margin:0;height:100%;overflow:hidden;background:#000';
  floating.addEventListener('message', onMessage);
  floating.addEventListener('pagehide', teardown);
  window.addEventListener('pagehide', teardown);
  mountOverlay(deckId, slideIndex, seed, options, 'audience', floating);
}

/**
 * The audience in this tab's overlay, fullscreen on its screen; then Speaker
 * View as a pop-up filling the presenter's (the laptop's, when there is one).
 * Chrome lets a click that fullscreened onto another screen open that one
 * pop-up as well.
 */
async function presentOnTwoScreens(
  deckId: string,
  slideIndex: number,
  seed: (() => PresentSeed) | undefined,
  options: PresentOptions,
  details: ScreenDetailsLike<ScreenArea>,
  audience: ScreenArea,
  presenter: ScreenArea,
): Promise<void> {
  const start = starts;
  const frame = mountOverlay(deckId, slideIndex, seed, options, 'audience');
  try {
    await frame.requestFullscreen({ screen: audience } as FullscreenOptions);
  } catch {
    // Refused: the audience still covers this tab, as when fullscreen is
    // refused on one screen. Without the fullscreen there is no pop-up to be
    // had, and a Speaker View over the audience would hide it.
    return;
  }
  if (overlay !== frame) return;
  if (!(await windowLandedOn(details, audience))) {
    await presentAfterMisplacedFullscreen(deckId, slideIndex, seed, options, frame, start);
    return;
  }
  if (overlay !== frame) return;
  const speaker = window.open(
    presentUrl(deckId, slideIndex, { endSlideIndex: options.endSlideIndex, role: 'speaker' }),
    `deckwerk-speaker-${deckId}`,
    speakerWindowFeatures(presenter),
  );
  if (speaker) companionWindow = speaker;
  else options.onStatus?.(PRESENT_NEEDS_POPUP);
}

/**
 * The window manager fullscreened the audience on this screen instead of the
 * projector (and would drop it a moment later). Leave that fullscreen — as
 * Present's own move, not the presenter's Escape, so the show goes on — and
 * fall back to one-screen Speaker View. The pop-up has to wait until the
 * fullscreen is gone: opened over it, Hyprland hands it the fullscreen. The
 * click's one pop-up after a fullscreen onto another screen is still allowed.
 */
async function presentAfterMisplacedFullscreen(
  deckId: string,
  slideIndex: number,
  seed: (() => PresentSeed) | undefined,
  options: PresentOptions,
  misplaced: HTMLIFrameElement,
  start: number,
): Promise<void> {
  // Detach the frame first: onFullscreenChange only ends the show for the
  // current overlay, and this one is no longer it.
  overlay = null;
  overlayFullscreen = false;
  clearTimeout(helloTimer);
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
  misplaced.remove();
  if (start !== starts) return;
  if (presentOnThisScreen(deckId, slideIndex, seed, { ...options, speakerView: true })) {
    options.onStatus?.(PRESENT_WINDOW_NOT_PLACED);
  }
}

/** The screen this window is on, as far as every browser can say without asking. */
function thisScreen(): ScreenArea {
  const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
  return {
    availLeft: screen.availLeft ?? 0,
    availTop: screen.availTop ?? 0,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
  };
}

/**
 * Today's single-screen presentation, synchronously inside the click. True
 * when Speaker View is up with the audience in a window of its own.
 */
function presentOnThisScreen(
  deckId: string,
  slideIndex: number,
  seed: (() => PresentSeed) | undefined,
  options: PresentOptions,
): boolean {
  // Open the audience window first: it must happen synchronously inside the
  // gesture or the pop-up blocker takes it. A refusal is not fatal — fall back
  // to presenting in this tab, and say why Speaker View did not appear.
  let speakerView = false;
  if (options.speakerView) {
    const audience = window.open(
      presentUrl(deckId, slideIndex, { endSlideIndex: options.endSlideIndex }),
      `deckwerk-audience-${deckId}`,
      audienceWindowFeatures(thisScreen()),
    );
    if (audience) {
      speakerView = true;
      companionWindow = audience;
      options.onStatus?.(PRESENT_SPEAKER_VIEW_HERE);
    } else {
      options.onStatus?.(PRESENT_NEEDS_POPUP);
    }
  }

  const frame = mountOverlay(deckId, slideIndex, seed, options, speakerView ? 'speaker' : 'audience');
  frame.requestFullscreen().catch(() => {
    // Fullscreen refused: the overlay still covers the tab, so presenting works
    // and the viewer can hit F for fullscreen once they interact.
  });
  return speakerView;
}

/** The presentation over this tab, in the given role, ending when it says so. */
function mountOverlay(
  deckId: string,
  slideIndex: number,
  seed: (() => PresentSeed) | undefined,
  options: PresentOptions,
  role: 'audience' | 'speaker',
  hostWindow?: Window,
): HTMLIFrameElement {
  seedProvider = seed ?? null;
  onEnd = options.onEnd ?? null;
  const frame = document.createElement('iframe');
  frame.src = new URL(presentUrl(deckId, slideIndex, {
    endSlideIndex: options.endSlideIndex,
    role: role === 'speaker' ? 'speaker' : undefined,
    embed: true,
    mode: options.mode === 'windowed' ? 'windowed' : undefined,
  }), location.href).href;
  frame.allow = 'fullscreen';
  const playback = options.mode === 'editor' ? options.playbackHost?.beginPlayback(() => {}) : undefined;
  if (playback) {
    frame.dataset.editorPresentation = 'true';
    endPlayback = playback.end;
    window.addEventListener('keydown', onEditorKey, true);
  }
  frame.style.cssText = `position:${playback ? 'absolute' : 'fixed'};inset:0;width:100%;height:100%;border:0;`
    + 'background:#000;z-index:9999;';
  (hostWindow?.document.body ?? playback?.surface ?? document.body).appendChild(frame);
  overlay = frame;
  overlayFullscreen = false;
  window.addEventListener('message', onMessage);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  frame.focus();
  helloTimer = window.setTimeout(() => {
    if (overlay !== frame) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    teardown();
    options.onStatus?.(PRESENT_DID_NOT_LOAD);
  }, PRESENT_LOAD_TIMEOUT_MS);
  return frame;
}
