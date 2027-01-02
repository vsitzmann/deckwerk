import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { electronBinary, wait } from './support/browserSession.js';
import {
  IMAGE,
  MOD,
  elementSelector,
  startCrossSession,
  type CrossSession,
} from './support/crossContextSession.js';

/**
 * A click in Props while a collaborator's edit arrives.
 *
 * BUG: every deck the server sends rebuilt the Props panel, even one that
 * changed nothing it shows (a peer typing on another slide). A rebuild that
 * landed between a button's press and its release replaced the button, so the
 * release met a different node, Chromium fired no click, and the change the
 * author clicked for never happened. In a shared deck that is any click that
 * overlaps someone's keystroke. The cross-context fuzz walk met it as a
 * pasted sound's Show → Icon that did nothing, right as the paste's own echo
 * came back from the server.
 *
 * The clicks here are real CDP input; the collaborator's edit is a deck
 * handed to the store exactly as the bridge hands it one (`applyRemote`).
 */

let session: CrossSession;
let close: (() => Promise<void>) | null = null;

beforeAll(async () => {
  if (!electronBinary) return;
  const started = await startCrossSession('props-remote-click', 'Props remote click');
  session = started.session;
  close = started.close;
}, 180_000);

afterAll(async () => {
  await close?.();
  close = null;
});

/** The image's mask, as the store holds it. */
const maskOf = () => session.cdp.evaluate<string | null>(
  `window.store.get().deck.slides[0].elements.find((e) => e.id === ${JSON.stringify(IMAGE)}).maskShape ?? null`,
);

/** The centre of Props → Mask → Circular mask. */
const circularMaskCentre = () => session.cdp.evaluate<{ x: number; y: number }>(`(() => {
  const label = [...document.querySelectorAll('label')]
    .find((candidate) => candidate.textContent.trim() === 'Circular mask' && candidate.getClientRects().length > 0);
  label.scrollIntoView({ block: 'nearest' });
  const b = label.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`);

/** A peer's keystroke on slide 2, arriving from the server. */
const PEER_TYPES = `(() => {
  const deck = structuredClone(window.store.get().deck);
  const far = deck.slides[1].elements.find((e) => e.type === 'text');
  far.html = far.html.replace('</p>', 'x</p>');
  window.store.applyRemote(deck, 'Peer typing');
})()`;

describe.skipIf(!electronBinary)('a Props click while a collaborator edits', () => {
  it('applies a click whose press and release a remote edit lands between', async () => {
    await session.cdp.click(elementSelector(IMAGE), 'the picture');
    await session.cdp.click('#side-tabs button[data-panel="inspector"]', 'Props tab');
    await wait(200);

    // Soundness: the same press and release, with nothing in between, does
    // turn the mask on; one undo takes it off again.
    const plain = await circularMaskCentre();
    await session.cdp.clickAt(plain.x, plain.y);
    await wait(200);
    expect(await maskOf()).toBe('circle');
    await session.cdp.click(elementSelector(IMAGE), 'the picture');
    await session.chord('z', 'KeyZ', 90, MOD);
    await wait(200);
    expect(await maskOf()).not.toBe('circle');

    // The bug: a peer's keystroke lands while the button is down.
    const at = await circularMaskCentre();
    const press = await session.cdp.beginDrag(at.x, at.y);
    await session.cdp.evaluate(PEER_TYPES);
    await press.drop();
    await wait(200);
    expect(await maskOf()).toBe('circle');

    // And the panel caught up with what it held back: it shows the mask on.
    const checked = await session.cdp.evaluate<boolean>(`[...document.querySelectorAll('label')]
      .find((label) => label.textContent.trim() === 'Circular mask' && label.getClientRects().length > 0)
      .querySelector('input').checked`);
    expect(checked).toBe(true);
  }, 120_000);
});
