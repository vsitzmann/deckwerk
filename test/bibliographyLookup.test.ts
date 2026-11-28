import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createBibliographyLookup } from '../src/main/bibliographyLookup.js';
import { sourceIdentifier } from '../src/shared/bibliographyIdentifier.js';

it('normalizes DOI and arXiv URLs and rejects other URLs before contacting a provider', async () => {
  expect(sourceIdentifier(' https://doi.org/10.1038%2Fnature14539 ')).toEqual({ kind: 'doi', value: '10.1038/nature14539' });
  expect(sourceIdentifier('https://arxiv.org/pdf/2303.08774v1.pdf')).toEqual({ kind: 'arxiv', value: '2303.08774v1' });
  expect(sourceIdentifier('arXiv:hep-th/9901001')).toEqual({ kind: 'arxiv', value: 'hep-th/9901001' });
  const request = vi.fn<typeof fetch>();
  await expect(createBibliographyLookup({ request })('http://localhost:8080/10.1038/nature14539')).rejects.toThrow('Enter a DOI');
  expect(request).not.toHaveBeenCalled();
});

it('tries DataCite for a DOI missing from Crossref and keeps a plain BibTeX key', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response('@misc{https://doi.org/10.1234/data, title={A data set}, year={2025}}'));
  const source = await createBibliographyLookup({ request })('doi:10.1234/data');
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenNthCalledWith(1, 'https://api.crossref.org/v1/works/10.1234%2Fdata/transform', expect.objectContaining({ redirect: 'error' }));
  expect(request).toHaveBeenNthCalledWith(2, 'https://data.crosscite.org/application/x-bibtex/10.1234%2Fdata', expect.anything());
  expect(source).toEqual({ label: 'doi-10-1234-data', type: 'misc', properties: {
    title: 'A data set', year: '2025', doi: '10.1234/data', url: 'https://doi.org/10.1234/data',
  } });
});

it('keeps the requested arXiv version and rejects arbitrary response bodies', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('@misc{paper, title={An arXiv paper}, eprint={2303.08774}}'))
    .mockResolvedValueOnce(new Response('<html>Service unavailable</html>'));
  const lookup = createBibliographyLookup({ request });
  const source = await lookup('arXiv:2303.08774v1');
  expect(request).toHaveBeenCalledWith('https://arxiv.org/bibtex/2303.08774v1', expect.anything());
  expect(source.properties).toMatchObject({
    eprint: '2303.08774v1', archiveprefix: 'arXiv', url: 'https://arxiv.org/abs/2303.08774v1',
  });
  await expect(lookup('arXiv:2303.08774')).rejects.toThrow('cooldown');
  await expect(createBibliographyLookup({ request })('arXiv:2303.08774')).rejects.toThrow('BibTeX record');
});

it('coalesces equivalent lookups and reuses the last successful result without sharing editable objects', async () => {
  let respond!: (response: Response) => void;
  const request = vi.fn<typeof fetch>().mockReturnValue(new Promise((resolve) => { respond = resolve; }));
  const lookup = createBibliographyLookup({ request });
  const first = lookup('10.1234/Paper');
  const same = lookup('https://doi.org/10.1234%2Fpaper');
  await expect(lookup('10.1234/other')).rejects.toThrow('already running');
  expect(request).toHaveBeenCalledTimes(1);
  respond(new Response('@article{paper, title={A paper}}'));
  (await first).properties.title = 'Locally edited title';
  expect((await same).properties.title).toBe('A paper');
  expect((await lookup('doi:10.1234/paper')).properties.title).toBe('A paper');
  expect(request).toHaveBeenCalledTimes(1);
});

it('remembers a provider cooldown across instances and honors Retry-After without retrying or falling back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deckwerk-metadata-test-'));
  try {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '90' } }))
      .mockResolvedValueOnce(new Response('@article{paper, title={A paper}}'));
    let time = 100_000;
    const options = { request, now: () => time, stateDir: () => dir };
    await expect(createBibliographyLookup(options)('10.1234/paper')).rejects.toThrow('90 s');
    expect(await readFile(join(dir, 'crossref.next'), 'utf8')).toBe('190000');
    const nextInstance = createBibliographyLookup(options);
    time += 89_999;
    await expect(nextInstance('10.1234/other')).rejects.toThrow('cooldown');
    expect(request).toHaveBeenCalledTimes(1);
    time++;
    expect((await nextInstance('10.1234/other')).label).toBe('paper');
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('admits only one provider request across instances sharing a state directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deckwerk-metadata-lock-'));
  let markStarted!: () => void;
  let respond!: (value: Response) => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  const first = createBibliographyLookup({
    stateDir: () => dir,
    request: vi.fn<typeof fetch>().mockImplementation(() => {
      markStarted();
      return response;
    }),
  })('10.1234/paper');
  try {
    await started;
    const second = vi.fn<typeof fetch>();
    const lookup = createBibliographyLookup({ request: second, stateDir: () => dir });
    await expect(lookup('10.1234/other')).rejects.toThrow('already running');
    expect(second).not.toHaveBeenCalled();
  } finally {
    respond(new Response('@article{paper, title={A paper}}'));
    try {
      await first;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

it('spaces arXiv requests and briefly caches missing identifiers', async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 }));
  let time = 100_000;
  const lookup = createBibliographyLookup({ request, now: () => time });
  await expect(lookup('2303.08774')).rejects.toThrow('No metadata found');
  await expect(lookup('https://arxiv.org/abs/2303.08774')).rejects.toThrow('No metadata found');
  time += 2999;
  await expect(lookup('2303.08775')).rejects.toThrow('cooldown');
  expect(request).toHaveBeenCalledTimes(1);
  time++;
  await expect(lookup('2303.08775')).rejects.toThrow('No metadata found');
  time += 300_000;
  await expect(lookup('2303.08774')).rejects.toThrow('No metadata found');
  expect(request).toHaveBeenCalledTimes(3);
});
