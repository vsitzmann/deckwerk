import { describe, expect, it } from 'vitest';
import { clipboardFilePaths, firstClipboardMediaPath, macFilenamesPaths } from '../src/shared/clipboardFiles.js';

describe('clipboardFilePaths', () => {
  it('reads a Nautilus text/uri-list, decoding escapes', () => {
    expect(clipboardFilePaths('file:///home/me/Downloads/task%20demo.mp4\r\n', 'linux'))
      .toEqual(['/home/me/Downloads/task demo.mp4']);
  });

  it('reads GNOME copied-files after its copy/cut verb', () => {
    expect(clipboardFilePaths('copy\nfile:///a/one.mp4\nfile:///a/two.png', 'linux'))
      .toEqual(['/a/one.mp4', '/a/two.png']);
  });

  it('skips comments, web links and remote hosts', () => {
    expect(clipboardFilePaths('# from Dolphin\nhttps://x.test/v.mp4\nfile://other/v.mp4\nfile://localhost/ok.mp4', 'linux'))
      .toEqual(['/ok.mp4']);
  });

  it('turns a Windows drive URL into a drive path', () => {
    expect(clipboardFilePaths('file:///C:/Users/me/clip.mp4', 'win32')).toEqual(['C:\\Users\\me\\clip.mp4']);
  });

  it('picks the first importable media file', () => {
    expect(firstClipboardMediaPath(['/a/notes.txt', '/a/clip.MP4', '/a/b.png'])).toBe('/a/clip.MP4');
    expect(firstClipboardMediaPath(['/a/notes.txt'])).toBeNull();
  });

  /**
   * What Finder (macOS 15+) puts on the pasteboard for a copied file, read
   * through Electron: `public.file-url` is a file REFERENCE URL that names no
   * path, and the real path is only in the NSFilenamesPboardType plist. Read
   * as a path, the reference matched no media type, so paste fell through to
   * the file's icon bitmap and put a picture of the icon on the slide.
   */
  it('ignores a Finder file reference URL, which names no path', () => {
    expect(clipboardFilePaths('file:///.file/id=6571367.24448879', 'darwin')).toEqual([]);
  });
});

describe('macFilenamesPaths', () => {
  const plist = (paths: string[]) => '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0">\n<array>\n${paths.map((path) => `\t<string>${path}</string>\n`).join('')}</array>\n</plist>\n`;

  it("reads the paths of the files Finder copied", () => {
    const paths = macFilenamesPaths(plist(['/private/tmp/sample_pdfs/file-example_PDF_1MB.pdf', '/Users/me/b.png']));
    expect(paths).toEqual(['/private/tmp/sample_pdfs/file-example_PDF_1MB.pdf', '/Users/me/b.png']);
    expect(firstClipboardMediaPath(paths)).toBe('/private/tmp/sample_pdfs/file-example_PDF_1MB.pdf');
  });

  it('skips invalid XML code points without losing the other copied files', () => {
    expect(macFilenamesPaths(plist(['/bad&#1114112;.png', '/bad&#xD800;.png', '/ok&#32;&#x41;.jpg'])))
      .toEqual(['/ok A.jpg']);
  });

  it('decodes XML escapes in a path', () => {
    expect(macFilenamesPaths(plist(['/Users/me/R&amp;D &lt;draft&gt;.pdf']))).toEqual(['/Users/me/R&D <draft>.pdf']);
  });

  it('answers nothing for an empty or foreign pasteboard entry', () => {
    expect(macFilenamesPaths('')).toEqual([]);
    expect(macFilenamesPaths('just some text')).toEqual([]);
  });
});
