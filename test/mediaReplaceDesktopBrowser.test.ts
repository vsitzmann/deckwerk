import { type ChildProcess } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDeck, saveDeck } from '../src/main/deckStore.js';
import { DECK_VERSION, parseDeck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';
import { writeMediaFixtures } from './support/mediaFixtures.js';

/**
 * Right-click "Replace…" in the desktop app: the file chooser's file goes
 * through the desktop's own import (not the browser's upload), the picture
 * on the canvas shows it in the same box, the other use keeps the old file,
 * and the deck saved to disk says the same.
 */

let workDir = '';
let appProcess: ChildProcess | null = null;
let editor: Cdp | null = null;

afterEach(async () => {
  editor?.close();
  editor = null;
  await stopBrowser(appProcess);
  appProcess = null;
  if (workDir) await rm(workDir, { recursive: true, force: true });
  workDir = '';
});

describe.skipIf(!electronBinary)('replacing a picture in the desktop app', () => {
  it('right-click Replace… swaps one picture, keeps its box, and saves', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-replace-'));
    const deckDir = join(workDir, 'deck');
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(profileDir, { recursive: true });
    const fixtures = await writeMediaFixtures(join(workDir, 'fixtures'), ['swatch.png', 'photo.jpg']);
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await copyFile(fixtures.get('swatch.png')!, join(deckDir, 'assets', 'chart.png'));
    const box = { y: 150, w: 640, h: 360, rot: 0, z: 1, opacity: 1, src: 'assets/chart.png', fit: 'contain' };
    await saveDeck(deckDir, parseDeck({
      version: DECK_VERSION,
      title: 'Replace on the desktop',
      canvas: { w: 1920, h: 1080 },
      theme: 'theme.css',
      slides: [{ id: 's1', name: 'One', elements: [
        { id: 'left', type: 'image', x: 100, ...box },
        { id: 'right', type: 'image', x: 1000, ...box },
      ] }],
    }));

    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-replace-test');
    const app = await launchDesktopApp(appDir, [deckDir], { profileDir });
    appProcess = app.process;
    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    // No real file chooser: one left open blocks pop-ups; the tests hand the input its file.
    await editor.call('Page.enable');
    await editor.call('Page.setInterceptFileChooserDialog', { enabled: true });
    const pictureSrc = (id: string) => editor!.evaluate<string>(
      `document.querySelector('#canvas [data-element-id="${id}"] img')?.getAttribute('src') ?? ''`);
    await eventually(async () => pictureSrc('right'), 'the slide never drew', (src) => src.includes('chart.png'));

    await editor.rightClick('#canvas [data-element-id="right"]', 'the right picture');
    await editor.clickByText('#ctx-menu button', 'Replace…');
    const nodeId = await eventually(async () => {
      const document = await editor!.call('DOM.getDocument');
      return (await editor!.call('DOM.querySelector', {
        nodeId: document.root.nodeId, selector: 'input[data-media-replace-input]',
      })).nodeId as number;
    }, 'Replace… opened no file chooser', (id) => id > 0);
    await editor.call('DOM.setFileInputFiles', { nodeId, files: [fixtures.get('photo.jpg')!] });
    // Both pictures use chart.png, so it asks: this one only.
    await eventually(async () => editor!.evaluate<boolean>(`Boolean(document.querySelector('.confirm-dialog'))`),
      'Replace… did not ask about the other use', (asked) => asked);
    await editor.clickByText('.confirm-dialog button', 'Only this one');

    await eventually(async () => pictureSrc('right'), 'the canvas never showed the new picture', (src) => /photo\.[0-9a-f]{8}\.jpg/.test(src));
    expect(await pictureSrc('left')).toContain('chart.png');
    const rect = await editor.evaluate<{ w: number; h: number }>(`(() => {
      const r = document.querySelector('#canvas [data-element-id="right"]').getBoundingClientRect();
      const s = document.querySelector('#canvas .slide').getBoundingClientRect();
      return { w: r.width / s.width * 1920, h: r.height / s.height * 1080 };
    })()`);
    expect(rect.w).toBeCloseTo(640, 0);
    expect(rect.h).toBeCloseTo(360, 0);

    const saved = await eventually(async () => loadDeck(deckDir), 'the replacement was never saved',
      (deck) => /photo\.[0-9a-f]{8}\.jpg$/.test((deck.slides[0].elements[1] as { src: string }).src));
    const [left, right] = saved.slides[0].elements;
    expect((left as { src: string }).src).toBe('assets/chart.png');
    expect([right.x, right.y, right.w, right.h]).toEqual([1000, 150, 640, 360]);
  }, 120_000);

  it('Media panel Replace… asks first, then swaps every use', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-replace-panel-'));
    const deckDir = join(workDir, 'deck');
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(profileDir, { recursive: true });
    const fixtures = await writeMediaFixtures(join(workDir, 'fixtures'), ['swatch.png', 'photo.jpg']);
    await mkdir(join(deckDir, 'assets'), { recursive: true });
    await copyFile(fixtures.get('swatch.png')!, join(deckDir, 'assets', 'chart.png'));
    const box = { y: 150, w: 640, h: 360, rot: 0, z: 1, opacity: 1, src: 'assets/chart.png', fit: 'contain' };
    await saveDeck(deckDir, parseDeck({
      version: DECK_VERSION,
      title: 'Replace from the Media panel',
      canvas: { w: 1920, h: 1080 },
      theme: 'theme.css',
      slides: [
        { id: 's1', name: 'One', elements: [{ id: 'left', type: 'image', x: 100, ...box }] },
        { id: 's2', name: 'Two', elements: [{ id: 'other', type: 'image', x: 900, ...box }] },
      ],
    }));
    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-replace-panel-test');
    const app = await launchDesktopApp(appDir, [deckDir], { profileDir });
    appProcess = app.process;
    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    // No real file chooser: one left open blocks pop-ups; the tests hand the input its file.
    await editor.call('Page.enable');
    await editor.call('Page.setInterceptFileChooserDialog', { enabled: true });
    await eventually(async () => editor!.evaluate<boolean>(
      `Boolean(document.querySelector('#canvas [data-element-id="left"] img'))`), 'the slide never drew', (ok) => ok);

    await editor.evaluate(`[...document.querySelectorAll('button')]
      .find((b) => b.title === "The deck's images, videos and web pages").click()`);
    await eventually(async () => editor!.evaluate<boolean>(`(() => {
      const button = document.querySelector('.media-item .media-replace');
      if (!button) return false;
      button.click();
      return true;
    })()`), 'the Media panel showed no Replace…', (ok) => ok);
    const nodeId = await eventually(async () => {
      const document = await editor!.call('DOM.getDocument');
      return (await editor!.call('DOM.querySelector', {
        nodeId: document.root.nodeId, selector: 'input[data-media-replace-input]',
      })).nodeId as number;
    }, 'Replace… opened no file chooser', (id) => id > 0);
    await editor.call('DOM.setFileInputFiles', { nodeId, files: [fixtures.get('photo.jpg')!] });

    const dialog = await eventually(async () => editor!.evaluate<{ text: string; visible: boolean } | null>(`(() => {
      const d = document.querySelector('.confirm-dialog');
      if (!d) return null;
      const r = d.getBoundingClientRect();
      // In a small window the Media popover overlaps the box; make it so here.
      const popover = document.querySelector('.media-popover');
      if (popover) Object.assign(popover.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      // Every button, not just the middle: the Media popover once covered the box.
      const buttons = [...d.querySelectorAll('button')].every((b) => {
        const br = b.getBoundingClientRect();
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
        return Boolean(hit && b.contains(hit));
      });
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { text: d.textContent, visible: r.width > 0 && buttons && Boolean(top && d.contains(top)) };
    })()`), 'no confirmation appeared', (found) => found !== null);
    expect(dialog!.text).toContain('Replace chart.png?');
    expect(dialog!.visible).toBe(true);
    await editor.clickByText('.confirm-dialog button', 'Replace');

    const saved = await eventually(async () => loadDeck(deckDir), 'the replacement was never saved',
      (deck) => deck.slides.every((slide) => /photo\.[0-9a-f]{8}\.jpg$/.test((slide.elements[0] as { src: string }).src)));
    expect(saved.slides.map((slide) => slide.elements[0].x)).toEqual([100, 900]);
  }, 120_000);
});
