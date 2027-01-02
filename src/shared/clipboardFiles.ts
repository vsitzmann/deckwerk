import { classifyMediaName } from './media.js';

/**
 * Local file paths named by a file manager's Copy.
 *
 * Nautilus, Dolphin, Finder and Explorer put no bytes on the clipboard, only
 * references to the files: a `text/uri-list` (RFC 2483: one URI per line,
 * `#` comments), GNOME's `x-special/gnome-copied-files` (the same list after
 * a `copy`/`cut` line), or a single macOS `public.file-url`. Anything that is
 * not a `file:` URL is ignored, so a copied web link never reads as a file.
 */
export function clipboardFilePaths(list: string, platform: string = process.platform): string[] {
  const paths: string[] = [];
  for (const raw of list.replace(/\0+$/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.toLowerCase().startsWith('file:')) continue;
    try {
      const url = new URL(line);
      if (url.host && url.host !== 'localhost') continue;
      let path = decodeURIComponent(url.pathname);
      // A macOS file REFERENCE URL (file:///.file/id=…), which is what Finder
      // now writes as public.file-url: it names an inode, not a path, and
      // read as a path it matched no media type. The path is in the
      // NSFilenamesPboardType list instead (macFilenamesPaths).
      if (path.startsWith('/.file/id=')) continue;
      // file:///C:/Users/... is a Windows drive path, not a root-level folder.
      if (platform === 'win32' && /^\/[a-z]:/i.test(path)) path = path.slice(1).replace(/\//g, '\\');
      paths.push(path);
    } catch {
      // A malformed line is simply not a file.
    }
  }
  return paths;
}

/**
 * The paths in macOS's NSFilenamesPboardType entry: a property list holding
 * an array of path strings, one per copied file. Finder writes it beside
 * public.file-url, and it is the only one of the two that names the path.
 */
export function macFilenamesPaths(plist: string): string[] {
  // Mark invalid character references with NUL, which a path cannot contain.
  const decode = (code: number) => code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
    ? String.fromCodePoint(code) : '\0';
  const unescape = (text: string) => text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => decode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => decode(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&');
  return [...plist.matchAll(/<string>([^<]*)<\/string>/g)]
    .map((match) => unescape(match[1]))
    .filter((path) => path.startsWith('/') && !path.includes('\0'));
}

/** The first copied file the media importer accepts, or null. */
export function firstClipboardMediaPath(paths: readonly string[]): string | null {
  return paths.find((path) => classifyMediaName(path) !== null) ?? null;
}
