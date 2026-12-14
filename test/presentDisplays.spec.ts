import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit, type Browser, type FrameLocator, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stopBrowser } from './support/browserSession.js';
import { DECK_ID, presentationServer, USER } from './support/presentScreens.js';

let root: string;
let server: Awaited<ReturnType<typeof presentationServer>>;
let browser: Browser;
let chrome: ChildProcess | null = null;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'deckwerk-displays-'));
  server = await presentationServer(root);
});

afterEach(async () => {
  await browser?.close();
  await stopBrowser(chrome);
  chrome = null;
});
afterAll(async () => {
  await server?.close();
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const overlay = 'iframe[src*="present.html"]';

async function editorPage(page?: Page) {
  page ??= await browser.newPage({ viewport: null });
  page.context().setDefaultTimeout(10_000);
  page.on('pageerror', error => console.error(error.message));
  await page.goto(`http://127.0.0.1:${server.port}/?deck=${DECK_ID}&name=${USER}`);
  await page.locator('#status').filter({ hasText: `connected as ${USER}` }).waitFor({ state: 'attached' });
  return page;
}

async function present(editor: Page) {
  await editor.locator('#toolbar').getByText('Present', { exact: true }).click();
}

async function checkShow(editor: Page, audience: Page | FrameLocator, speaker: Page | FrameLocator) {
  await audience.locator('#stage [data-element-id="t1"]').waitFor();
  await speaker.locator('.speaker-current .slide').getByText('ALPHA SLIDE').waitFor();
  expect(editor.context().pages()).toHaveLength(2);
  await speaker.locator('.speaker-next-button').click();
  await audience.locator('#stage [data-element-id="t2"]').waitFor();
  // Observe the actual WindowProxy from the editor. WebKit on macOS
  // can keep the Playwright page target around after a script calls close().
  const companion = editor.context().pages().find(page => page !== editor)!;
  await companion.evaluate(() => { window.opener.__companion = window; });
  const closed = () => editor.evaluate(() => (window as Window & { __companion?: Window }).__companion?.closed);
  expect(await closed()).toBe(false);
  const end = speaker.locator('.speaker-end');
  if (speaker === companion) {
    // End show closes its own popup. Chromium can drop the click response
    // after dispatch, so record delivery in the surviving editor.
    await end.evaluate(button => {
      button.addEventListener('click', event => {
        if (event.isTrusted) window.opener.__endClicked = true;
      }, { capture: true, once: true });
    });
    await end.click().catch((error: Error) => {
      if (!error.message.includes('Target page, context or browser has been closed')) throw error;
    });
    expect(await editor.evaluate(() => (window as Window & { __endClicked?: boolean }).__endClicked)).toBe(true);
  } else {
    await end.click();
  }
  await editor.locator(overlay).waitFor({ state: 'detached' });
  await editor.locator('[data-slide-id="s2"].active').waitFor();
  await expect.poll(closed, { timeout: 10_000 }).toBe(true);
}

for (const engine of [chromium, firefox, webkit]) {
  describe(engine.name(), () => {
    it('keeps plain Present fullscreen in this tab without screen access', async () => {
      browser = await engine.launch(engine === chromium ? { channel: 'chromium' } : {});
      const editor = await editorPage();
      await present(editor);
      await editor.frameLocator(overlay).locator('#stage [data-element-id="t1"]').waitFor();
      await expectFullscreen(editor);
      expect(editor.context().pages()).toHaveLength(1);
    });

    it('offers a movable audience window through Speaker View without screen access', async () => {
      browser = await engine.launch(engine === chromium ? { channel: 'chromium' } : {});
      const editor = await editorPage();
      await editor.getByLabel('Presentation options').click();
      await editor.getByText('Speaker View', { exact: true }).click();
      const [audience] = await Promise.all([
        editor.waitForEvent('popup'),
        editor.getByRole('button', { name: 'Present', exact: true }).click(),
      ]);
      await checkShow(editor, audience, editor.frameLocator(overlay));
    });
  });
}

async function expectFullscreen(editor: Page) {
  await expect.poll(() => editor.locator(overlay).evaluate(frame => document.fullscreenElement === frame)).toBe(true);
}

// Run headed on a machine with two extended displays, or use Chromium's
// headless virtual screens. The browser owns ScreenDetails and window.open.
const hardware = process.env.DECKWERK_REAL_DISPLAYS === '1';

async function dualScreenEditor(layout: string) {
  // Playwright's default focus emulation makes Chromium report fullscreen
  // without actually moving or resizing the window. Attach without overrides.
  const profile = await mkdtemp(join(root, 'chrome-'));
  chrome = spawn(chromium.executablePath(), [
    // Chrome for Testing's infobar otherwise occupies 56px even in fullscreen.
    '--disable-infobars', '--no-first-run', '--use-mock-keychain', '--disable-background-networking',
    '--no-default-browser-check', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    ...(layout === 'desktop' ? ['--window-position=50,50'] : [
      '--headless', `--screen-info=${layout}`,
      // A virtual display has no macOS CVDisplayLink. Keep the hidden
      // window rendering while Playwright waits for the button to settle.
      '--disable-gpu', '--disable-backgrounding-occluded-windows',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    ]),
    'about:blank',
  ], { stdio: 'inherit' });
  const port = await vi.waitUntil(async () => {
    const file = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return file.split('\n')[0];
  }, { timeout: 10_000 });
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true });
  const context = browser.contexts()[0];
  const editor = await editorPage(context.pages()[0] ?? await context.newPage());
  const session = await editor.context().newCDPSession(editor);
  await session.send('Browser.setPermission', {
    origin: new URL(editor.url()).origin,
    permission: { name: 'window-management' },
    setting: 'granted',
  });
  return editor;
}

async function displays(page: Page) {
  return page.evaluate(async () => {
    type Display = { left: number; top: number; isInternal: boolean };
    const { screens, currentScreen } = await (window as unknown as {
      getScreenDetails(): Promise<{ screens: Display[]; currentScreen: Display }>;
    }).getScreenDetails();
    const position = (s: Display) => [s.left, s.top];
    return {
      screens: screens.map(s => ({ internal: s.isInternal, position: position(s) })),
      current: position(currentScreen),
    };
  });
}

// On macOS, headless Chromium can enumerate --screen-info displays but
// keeps fullscreen on the original one. Exercise the actual move with
// WindowServer. Keep the opposite layout to test the internal-panel flag.
const desktop = { layout: 'desktop', localX: null };
const layouts: { layout: string; localX: number | null }[] = hardware ? [desktop] : [
  process.env.DECKWERK_MAC_PROJECTOR === '1' ? desktop : { layout: '{1512x982 isInternal=true}{1920x1080}', localX: 0 },
  { layout: '{1920x1080}{1512x982 isInternal=true}', localX: 1920 },
];

it.each(layouts)('Chromium places the audience and Speaker View on separate displays ($layout)', async ({ layout, localX }) => {
  const editor = await dualScreenEditor(layout);
  const { screens, current } = await displays(editor);
  expect(screens).toHaveLength(2);
  // Xorg's dummy driver marks neither output as internal. The editor's
  // original display is the local one in that case.
  const local = screens.find(s => s.internal)?.position ?? current;
  const external = screens.find(s => s.position[0] !== local[0] || s.position[1] !== local[1])!.position;
  if (localX !== null) {
    expect(current).toEqual([0, 0]);
    expect(local).toEqual([localX, 0]);
  } else {
    expect(current).toEqual(local);
  }

  // Report the browser's fullscreen and activation state if a popup never
  // appears. A bare timeout hides whether the editor even received the click.
  editor.on('console', message => {
    if (['warning', 'error'].includes(message.type())) console.warn(message.text());
  });
  const events = await editor.evaluateHandle(() => {
    const log: string[] = [];
    for (const name of ['click', 'fullscreenchange', 'fullscreenerror']) {
      document.addEventListener(name, () => {
        log.push(`${name} at ${screenX},${screenY} (${innerWidth}x${innerHeight}, active: ${navigator.userActivation.isActive})`);
      }, true);
    }
    return log;
  });
  await editor.bringToFront();
  const speaker = await Promise.all([editor.waitForEvent('popup'), present(editor)]).then(async ([popup]) => {
    await popup.waitForURL(url => url.pathname.endsWith('/present.html'));
    expect(new URL(popup.url()).searchParams.get('role'), popup.url()).toBe('speaker');
    return popup;
  }).catch(async error => {
    console.error('After Present', {
      events: await events.jsonValue(),
      ...await displays(editor),
      ...await editor.evaluate(() => ({
        status: document.getElementById('status')?.textContent,
        focused: document.hasFocus(),
        fullscreen: document.fullscreenElement?.tagName,
        overlay: document.querySelector('iframe[src*="present.html"]')?.getAttribute('src'),
      })),
      pages: editor.context().pages().map(page => page.url()),
    });
    throw error;
  });
  await speaker.locator('.speaker-current .slide').waitFor();
  await expectFullscreen(editor);
  expect((await displays(editor)).current).toEqual(external);
  expect((await displays(speaker)).current).toEqual(local);
  const size = await editor.evaluate(() => [screen.width, screen.height]);
  await expect.poll(() => editor.evaluate(() => [innerWidth, innerHeight]), { timeout: 5000 }).toEqual(size);
  await checkShow(editor, editor.frameLocator(overlay), speaker);
});
