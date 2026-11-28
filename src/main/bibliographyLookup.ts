import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BIBLIOGRAPHY_IDENTIFIER_HINT, sourceIdentifier, type BibliographyIdentifier,
} from '../shared/bibliographyIdentifier.js';
import { readBibEntries, type BibEntry } from '../shared/citationLibrary.js';
import { FileLockTimeout, withFileLock } from './agentDeck.js';
import { agentStateRoot, replaceFileAtomically } from './agentRuntime.js';

export class BibliographyLookupError extends Error {}

const PROVIDERS = {
  crossref: { name: 'Crossref', pause: 1_000, url: (id: string) => `https://api.crossref.org/v1/works/${id}/transform` },
  datacite: { name: 'DataCite', pause: 1_000, url: (id: string) => `https://data.crosscite.org/application/x-bibtex/${id}` },
  arxiv: { name: 'arXiv', pause: 3_000, url: (id: string) => `https://arxiv.org/bibtex/${id}` },
};
type Provider = keyof typeof PROVIDERS;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_CACHE_BYTES = 512 * 1024;
const MAX_CACHE_ENTRIES = 64;
const FOUND_CACHE_MS = 24 * 60 * 60 * 1000;
const MISSING_CACHE_MS = 5 * 60 * 1000;

async function readMetadata(response: Response): Promise<string> {
  const body = response.body?.getReader();
  if (!body) throw new BibliographyLookupError('The metadata provider returned an empty response.');
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await body.read();
      if (done) return text + decoder.decode();
      bytes += value.length;
      if (bytes > MAX_RECORD_BYTES) throw new BibliographyLookupError('The metadata record is too large to import.');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await body.cancel().catch(() => {});
    body.releaseLock();
  }
}

function retryAt(header: string | null, now: number, defaultPause: number): number {
  if (header) {
    const until = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    if (Number.isFinite(until) && until > now) return until;
  }
  return now + defaultPause;
}

class ProviderWait extends BibliographyLookupError {
  constructor(name: string, readonly until: number, now: number) {
    super(`${name} asked us to wait. Try again in ${Math.max(1, Math.ceil((until - now) / 1000))} s.`);
  }
}

/** Translate one provider response. Only missing records permit DOI fallback. */
async function fetchBibTeX(
  provider: Provider,
  target: string,
  signal: AbortSignal,
  request: typeof fetch,
  now: () => number,
): Promise<string | null> {
  const { name, url } = PROVIDERS[provider];
  try {
    const response = await request(url(target), {
      redirect: 'error', signal, headers: {
        accept: 'application/x-bibtex', 'user-agent': 'DeckWerk (https://github.com/vsitzmann/deckwerk)',
      },
    });
    if (response.ok) return await readMetadata(response);
    await response.body?.cancel();
    if (response.status === 404 || response.status === 406) return null;
    if (response.status === 429 || response.status === 503 || response.status === 403) {
      const receivedAt = now();
      const defaultPause = response.status === 403 ? 15 * 60_000 : 60_000;
      throw new ProviderWait(name, retryAt(response.headers.get('Retry-After'), receivedAt, defaultPause), receivedAt);
    }
    throw new BibliographyLookupError(`${name} returned HTTP ${response.status}. Try again later.`);
  } catch (error) {
    if (error instanceof BibliographyLookupError) throw error;
    throw new BibliographyLookupError(`Could not reach ${name}. Check your connection and try again.`);
  }
}

interface LookupOptions {
  request?: typeof fetch;
  now?: () => number;
  stateDir?: () => string;
}

export function createBibliographyLookup({ request = fetch, now = Date.now, stateDir }: LookupOptions = {}) {
  const cache = new Map<string, { entry: BibEntry | null; expires: number; bytes: number }>();
  let cacheBytes = 0;
  const inFlight = new Map<string, Promise<BibEntry | null>>();
  const busy = new Set<Provider>();
  const nextRequest = new Map<Provider, number>();

  function saveCache(key: string, entry: BibEntry | null): void {
    const bytes = Buffer.byteLength(key) + (entry ? Buffer.byteLength(JSON.stringify(entry)) : 0);
    if (bytes > MAX_CACHE_BYTES) return;
    cache.set(key, { entry, expires: now() + (entry ? FOUND_CACHE_MS : MISSING_CACHE_MS), bytes });
    cacheBytes += bytes;
    for (const [oldKey, old] of cache) {
      if (cacheBytes <= MAX_CACHE_BYTES && cache.size <= MAX_CACHE_ENTRIES) break;
      cache.delete(oldKey);
      cacheBytes -= old.bytes;
    }
  }

  async function requestBibTeX(provider: Provider, target: string, signal: AbortSignal): Promise<string | null> {
    const { name, pause } = PROVIDERS[provider];
    const busyError = () => new BibliographyLookupError(`A ${name} lookup is already running. Try again once it finishes.`);
    if (busy.has(provider)) throw busyError();
    const checkCooldown = (allowed: number): void => {
      const wait = allowed - now();
      if (wait > 0) {
        throw new BibliographyLookupError(`${name} lookup is on cooldown. Try again in ${Math.ceil(wait / 1000)} s.`);
      }
    };
    checkCooldown(nextRequest.get(provider) ?? 0);
    busy.add(provider);
    const dir = stateDir?.();
    // A single small timestamp per provider also coordinates separate CLI
    // invocations and app windows. The file contains no identifier or metadata.
    const cooldown = dir ? join(dir, `${provider}.next`) : null;
    const run = async (): Promise<string | null> => {
      let allowed = nextRequest.get(provider) ?? 0;
      if (cooldown) {
        const stored = await readFile(cooldown, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return '';
          throw error;
        });
        const storedTime = Number(stored);
        if (Number.isFinite(storedTime)) allowed = Math.max(allowed, storedTime);
      }
      checkCooldown(allowed);
      let embargo = 0;
      try {
        return await fetchBibTeX(provider, target, signal, request, now);
      } catch (error) {
        if (error instanceof ProviderWait) embargo = error.until;
        throw error;
      } finally {
        const next = Math.max(embargo, now() + pause);
        nextRequest.set(provider, next);
        if (cooldown) await replaceFileAtomically(cooldown, String(next));
      }
    };
    try {
      return dir ? await withFileLock(join(dir, `${provider}.lock`), run, { timeoutMs: 0 }) : await run();
    } catch (error) {
      if (error instanceof FileLockTimeout) throw busyError();
      throw error;
    } finally {
      busy.delete(provider);
    }
  }

  return async (input: string): Promise<BibEntry> => {
    const id = sourceIdentifier(input);
    if (!id) throw new BibliographyLookupError(BIBLIOGRAPHY_IDENTIFIER_HINT);
    const key = `${id.kind}:${id.value}`;
    const cached = cache.get(key);
    let entry: BibEntry | null;
    if (cached && cached.expires > now()) {
      entry = cached.entry;
    } else {
      if (cached) {
        cache.delete(key);
        cacheBytes -= cached.bytes;
      }
      let lookup = inFlight.get(key);
      if (!lookup) {
        lookup = fetchEntry(id, requestBibTeX).then((resolved) => {
          saveCache(key, resolved);
          return resolved;
        }).finally(() => inFlight.delete(key));
        inFlight.set(key, lookup);
      }
      entry = await lookup;
    }
    if (!entry) throw new BibliographyLookupError(`No metadata found for ${id.value}.`);
    return structuredClone(entry);
  };
}

async function fetchEntry(
  id: BibliographyIdentifier,
  request: (provider: Provider, target: string, signal: AbortSignal) => Promise<string | null>,
): Promise<BibEntry | null> {
  const target = id.kind === 'doi'
    ? encodeURIComponent(id.value)
    : id.value.split('/').map(encodeURIComponent).join('/');
  const providers: Provider[] = id.kind === 'doi' ? ['crossref', 'datacite'] : ['arxiv'];
  const signal = AbortSignal.timeout(10_000);
  for (const provider of providers) {
    const text = await request(provider, target, signal);
    if (text === null) continue;
    const entries = await readBibEntries(text).catch(() => []);
    const entry = entries.length === 1 ? entries[0] : undefined;
    if (!entry?.properties.title) throw new BibliographyLookupError('The provider did not return a complete BibTeX record.');
    if (id.kind === 'arxiv') {
      entry.properties.eprint = id.value;
      entry.properties.archiveprefix = 'arXiv';
      entry.properties.url = `https://arxiv.org/abs/${id.value}`;
    } else {
      entry.properties.doi = id.value;
      entry.properties.url = `https://doi.org/${target.replace(/%2F/i, '/')}`;
      if (/^https?:\/\//i.test(entry.label)) entry.label = `doi-${id.value.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    }
    return entry;
  }
  return null;
}

export const lookupBibliography = createBibliographyLookup({ stateDir: () => join(agentStateRoot(), 'metadata-lookup') });
