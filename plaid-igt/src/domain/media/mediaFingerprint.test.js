import { describe, it, expect, vi, afterEach } from 'vitest';
import { mediaFingerprint, mediaFingerprintByRange } from './mediaFingerprint.js';

// A recording's identity for what was measured on it (speech-detection cuts).
// Byte length alone took one take for another: the hunter's realA.wav and
// realB.wav are both 1,920,044 bytes.

// A WAV-shaped file: one header, then samples made from `seed`.
const take = (seed, size = 1_920_044) => {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode('RIFF....WAVEfmt '), 0);
  let x = seed;
  for (let i = 44; i < size; i += 1) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    bytes[i] = x >>> 24;
  }
  return bytes;
};

describe('mediaFingerprint', () => {
  it('tells apart two recordings of the same length', async () => {
    const a = await mediaFingerprint(new Blob([take(1)]));
    const b = await mediaFingerprint(new Blob([take(2)]));
    expect(a).not.toBe(b);
    expect(a.startsWith('1920044:')).toBe(true);
  });

  it('gives the same file the same print, however it arrived', async () => {
    const bytes = take(7);
    expect(await mediaFingerprint(new Blob([bytes]))).toBe(
      await mediaFingerprint(new Blob([bytes.slice()])),
    );
  });

  it('reads a small file whole', async () => {
    const one = new Uint8Array([1, 2, 3, 4]);
    const other = new Uint8Array([1, 2, 3, 5]);
    expect(await mediaFingerprint(new Blob([one]))).not.toBe(
      await mediaFingerprint(new Blob([other])),
    );
  });

  it('has no print without a recording', async () => {
    expect(await mediaFingerprint(null)).toBeNull();
  });
});

// Bytes made from a seed, every one of them.
const noise = (seed, size) => {
  const bytes = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i += 1) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    bytes[i] = x >>> 24;
  }
  return bytes;
};

// The prints of these files as the code before mediaFingerprintByRange gave
// them: a print kept on a document must stay the print of its recording.
const KEPT = [
  [3, 1_920_044, '1920044:071915457308fbbf'],
  [5, 131_072, '131072:f42cfd8c10d8f62e'],
  [9, 131_073, '131073:54ef8f1d28f368cf'],
  [11, 4000, '4000:a151859d614f791f'],
  [13, 1, '1:d20c0cd64628d788'],
];

// A server that answers ranges of `bytes` as core does, counting what it sent.
const serving = (bytes, { status = 206 } = {}) => {
  const sent = [];
  const fetch = vi.fn(async (url, { headers, signal }) => {
    if (signal?.aborted) throw new DOMException('stopped', 'AbortError');
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
    const from = Number(a);
    const to = Math.min(Number(b), bytes.length - 1);
    if (status !== 206) {
      sent.push(bytes.length);
      return new Response(bytes, { status });
    }
    sent.push(to - from + 1);
    return new Response(bytes.slice(from, to + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${to}/${bytes.length}` },
    });
  });
  return { fetch, sent };
};

afterEach(() => vi.unstubAllGlobals());

describe('the print of a file', () => {
  it('is what it was before', async () => {
    for (const [seed, size, print] of KEPT) {
      expect(await mediaFingerprint(new Blob([noise(seed, size)]))).toBe(print);
    }
  });
});

describe('mediaFingerprintByRange', () => {
  it('gives the print of the whole file, from about 128 KB of it', async () => {
    const server = serving(noise(3, 1_920_044));
    vi.stubGlobal('fetch', server.fetch);
    expect(await mediaFingerprintByRange('link:rec')).toBe('1920044:071915457308fbbf');
    expect(server.sent.reduce((a, b) => a + b, 0)).toBe(32 * 4096);
  });

  it('gives null for a file under 1 MB after its first 4 KB, which comes whole soon enough', async () => {
    for (const [seed, size] of KEPT.filter(([, n]) => n < 1024 * 1024)) {
      const server = serving(noise(seed, size));
      vi.stubGlobal('fetch', server.fetch);
      expect(await mediaFingerprintByRange('link:rec')).toBeNull();
      expect(server.fetch).toHaveBeenCalledTimes(1);
    }
    const server = serving(noise(5, 1024 * 1024));
    vi.stubGlobal('fetch', server.fetch);
    expect(await mediaFingerprintByRange('link:rec')).toBe(
      await mediaFingerprint(new Blob([noise(5, 1024 * 1024)])),
    );
  });

  it('asks for every sample at once after the first', async () => {
    const server = serving(noise(3, 1_920_044));
    vi.stubGlobal('fetch', server.fetch);
    let open = 0;
    let most = 0;
    server.fetch.mockImplementation(
      (
        (impl) =>
        async (...args) => {
          open += 1;
          most = Math.max(most, open);
          await new Promise((ok) => setTimeout(ok, 1));
          try {
            return await impl(...args);
          } finally {
            open -= 1;
          }
        }
      )(server.fetch.getMockImplementation()),
    );
    await mediaFingerprintByRange('link:rec');
    expect(server.fetch).toHaveBeenCalledTimes(32);
    expect(most).toBe(31);
  });

  // The link is the player's own, and Chrome lets one request at a time use
  // a URL's cache entry: through the cache the reads went one after another,
  // and a seek of the player's waited behind them all.
  it('reads past the browser cache', async () => {
    const server = serving(noise(3, 1_920_044));
    vi.stubGlobal('fetch', server.fetch);
    await mediaFingerprintByRange('link:rec');
    expect(server.fetch).toHaveBeenCalledTimes(32);
    for (const [, init] of server.fetch.mock.calls) expect(init.cache).toBe('no-store');
  });

  it('gives null where the server answers no range, and reads none of the whole file', async () => {
    const bytes = noise(3, 1_920_044);
    const server = serving(bytes, { status: 200 });
    vi.stubGlobal('fetch', server.fetch);
    expect(await mediaFingerprintByRange('link:rec')).toBeNull();
    expect(server.fetch).toHaveBeenCalledTimes(1);
    const { signal } = server.fetch.mock.calls[0][1];
    expect(signal.aborted).toBe(true);
  });

  it('gives null when a read fails, or when it was stopped', async () => {
    const server = serving(noise(3, 1_920_044));
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (...args) => {
        calls += 1;
        if (calls === 5) throw new TypeError('Failed to fetch');
        return server.fetch(...args);
      }),
    );
    expect(await mediaFingerprintByRange('link:rec')).toBeNull();
    vi.stubGlobal('fetch', serving(noise(3, 1_920_044)).fetch);
    const stop = new AbortController();
    stop.abort();
    expect(await mediaFingerprintByRange('link:rec', { signal: stop.signal })).toBeNull();
  });
});
