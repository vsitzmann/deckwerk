import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Cdp, eventually } from './browserSession.js';

/**
 * Put files on the OS clipboard the way a file manager's Copy does.
 *
 * Nautilus, Dolphin and Finder do not put file bytes on the clipboard: they
 * offer the files' URLs (`text/uri-list` on Linux) or paths, and the app
 * that pastes has to go and read the files itself.
 *
 * On macOS, Finder's `public.file-url` is a file REFERENCE URL
 * (file:///.file/id=…) that names no path; the paths are in the
 * NSFilenamesPboardType property list. This helper used to write a plain
 * path URL as public.file-url, which Finder never does, so the paste test
 * passed while a real Finder copy pasted a picture of the file's icon.
 * Electron's writeBuffer keeps one entry per write, so the entry written is
 * so on macOS the copy is made the way Finder makes it instead: AppKit's own
 * pasteboard, written with file reference URLs (copyFilesLikeFinder).
 * Chromium's async clipboard API cannot write those formats, and an outside
 * tool like wl-copy is no use either: under Wayland only the focused client
 * can read another client's selection, and test windows are hidden. So the
 * write happens inside the Electron process under test, through its main
 * process's Node inspector (`--inspect=<port>`), using Electron's own
 * `clipboard.writeBuffer` -- the same pasteboard entry, written by a
 * different hand.
 *
 * Returns a function that clears the clipboard again.
 */
export async function copyFilesLikeFileManager(
  inspectorPort: number,
  paths: string[],
): Promise<() => Promise<void>> {
  const urls = paths.map((path) => pathToFileURL(path).href);
  let format: string;
  let payload: string;
  if (process.platform === 'linux') {
    format = 'text/uri-list';
    payload = `${urls.join('\r\n')}\r\n`;
  } else if (process.platform === 'darwin') {
    return copyFilesLikeFinder(paths);
  } else {
    throw new Error(`copyFilesLikeFileManager has no file-copy format for ${process.platform}`);
  }
  const target = await eventually(async () => {
    const response = await fetch(`http://127.0.0.1:${inspectorPort}/json/list`);
    const [first] = await response.json() as Array<{ webSocketDebuggerUrl?: string }>;
    return first?.webSocketDebuggerUrl ?? null;
  }, 'the Electron main-process inspector did not come up', (url) => Boolean(url));
  const main = await Cdp.connect(target!);
  const run = (expression: string) => main.call('Runtime.evaluate', {
    expression,
    // Node's command-line API is what provides `require` here.
    includeCommandLineAPI: true,
    returnByValue: true,
  });
  await run(`require('electron').clipboard.writeBuffer(
    ${JSON.stringify(format)}, Buffer.from(${JSON.stringify(payload)}, 'utf8'))`);
  return async () => {
    await run(`require('electron').clipboard.clear()`).catch(() => undefined);
    main.close();
  };
}

const execFileAsync = promisify(execFile);

/**
 * Copy files exactly as Finder does: NSPasteboard.writeObjects with each
 * file's REFERENCE URL. AppKit then offers public.file-url as
 * file:///.file/id=… (no path) and the paths in NSFilenamesPboardType, which
 * is what a real Finder copy gives a pasting app. The macOS pasteboard is
 * global, so an outside process can write it for a hidden test window.
 */
async function copyFilesLikeFinder(paths: string[]): Promise<() => Promise<void>> {
  const script = `ObjC.import('AppKit');
    const pb = $.NSPasteboard.generalPasteboard;
    pb.clearContents;
    const urls = ${JSON.stringify(paths)}.map((path) => $.NSURL.fileURLWithPath(path).fileReferenceURL);
    pb.writeObjects($(urls)) ? 'ok' : 'failed';`;
  const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script]);
  if (stdout.trim() !== 'ok') throw new Error(`could not copy ${paths.join(', ')} like Finder: ${stdout}`);
  return async () => {
    await execFileAsync('osascript', ['-l', 'JavaScript', '-e',
      "ObjC.import('AppKit'); $.NSPasteboard.generalPasteboard.clearContents; 'ok'"]).catch(() => undefined);
  };
}
