// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { openPdfForPicker } from '../src/renderer/editor/pdfPagePicker.js';
import type { OperationHandle } from '../src/renderer/editor/operationProgress.js';

/**
 * Reading a PDF's pages for the picker shows the shared status-bar activity
 * (AGENTS.md: anything that can take over ~500 ms), names the file, and ends
 * it however the read turns out: a busy indicator left running after a
 * failed read would say the app is still working when it is not.
 */
describe('reading a PDF for the page picker', () => {
  it('reports the read by file name and ends it even when the PDF cannot be read', async () => {
    const begun: string[] = [];
    let finished = 0;
    const begin = (message: string): OperationHandle => {
      begun.push(message);
      return { id: 'op', update: () => {}, waitForPaint: async () => {}, finish: () => { finished++; } };
    };
    const notAPdf = new Blob(['not a pdf at all'], { type: 'application/pdf' });
    const pdf = await openPdfForPicker(notAPdf, 'paper.pdf', begin);
    expect(pdf).toBeNull();
    expect(begun).toEqual(['Reading the pages of paper.pdf…']);
    expect(finished).toBe(1);
  });

  it('reads without a status bar to report to', async () => {
    await expect(openPdfForPicker(new Blob(['x']), 'paper.pdf')).resolves.toBeNull();
  });
});
