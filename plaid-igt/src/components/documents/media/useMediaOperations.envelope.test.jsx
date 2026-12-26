import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  mountDocumentHook,
  fakeDocument,
  fakeClient,
  fakeWriteLock,
} from '@/test/mountDocumentHook.jsx';
import { PLAY_FROM_FILE_LIMIT, useMediaOperations } from './useMediaOperations.js';
import { createRunSlot } from '@ui/domain/runSlot.js';
import { settle } from '@/domain/test-helpers.js';
import { VAD_METADATA_KEY } from '../../../domain/media/speechDetectionKey.js';

// The waveform from core's envelope (serverEnvelope.js), and the whole-file
// read put off until something needs the file: speech detection, the print
// of a recording too small to print by range when the document keeps
// proposals, and the waveform itself when core has no envelope. With none,
// or from a core too old to have the route, the tab reads the recording as
// it always did.

vi.mock('@/utils/feedback', async (importOriginal) => ({
  ...(await importOriginal()),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
}));
const model = vi.hoisted(() => ({ runs: [], blobs: [] }));
vi.mock('../../../domain/vad/speechProbabilities.js', () => ({
  speechProbabilities: vi.fn(
    (blob, { signal }) =>
      new Promise((resolve) => {
        model.blobs.push(blob);
        signal?.addEventListener('abort', () => resolve(null), { once: true });
        model.runs.push({ resolve, signal });
      }),
  ),
}));
const { rangePrint } = vi.hoisted(() => ({ rangePrint: { next: null, calls: [] } }));
// Whether the recording is an MP3 of variable bitrate is read from its link
// (mp3Seekable.js, tested on its own). Here it is none.
vi.mock('../../../domain/media/mp3Seekable.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isVariableMp3At: async () => false,
}));
vi.mock('../../../domain/media/mediaFingerprint.js', () => ({
  mediaFingerprint: async (blob) => (blob ? `print:${blob.name}` : null),
  mediaFingerprintByRange: async (url) => {
    rangePrint.calls.push(url);
    return rangePrint.next;
  },
}));

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const recording = (name) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'Content-Length': String(name.length) }),
  blob: async () => Object.assign(new Blob([name]), { name }),
});
const ENVELOPE = (() => {
  const b = readFileSync(
    join(process.cwd(), '../plaid-core/src/test/plaid/media/envelope/pcm16-stereo.peaks'),
  );
  // As core serves it without lanes: the header with lanes 0, and the
  // averaged envelope (the fixture is one block, the averaged peaks first).
  const whole = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  const buckets = new DataView(whole).getUint32(12, true);
  const mix = whole.slice(0, 32 + 4 * buckets);
  new DataView(mix).setUint16(8, 0, true);
  return mix;
})();
const link = (name) => ({
  url: `link:${name}`,
  expiresAt: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
});

let fetches;
let links;
const mediaLink = vi.fn(() => {
  const d = deferred();
  links.push(d);
  return d.promise;
});

beforeEach(() => {
  fetches = [];
  links = [];
  model.runs = [];
  model.blobs = [];
  rangePrint.next = null;
  rangePrint.calls = [];
  mediaLink.mockClear();
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => {
      const d = deferred();
      fetches.push({ url, ...d });
      return d.promise;
    }),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Each test its own recording: the tab keeps the envelopes of the last few
// for the page's life.
let version = 0;
const mount = async ({ mediaEnvelope, metadata = {} } = {}) => {
  version += 1;
  const doc = fakeDocument({
    document: { id: 'doc-1', mediaUrl: `/api/v1/documents/doc-1/media?v=17-${version}` },
  });
  doc.storedMetadata = metadata;
  const documents = { mediaLink };
  if (mediaEnvelope) documents.mediaEnvelope = mediaEnvelope;
  const client = fakeClient({ documents });
  doc.client = client;
  const locks = fakeWriteLock();
  const runSlot = createRunSlot();
  const h = await mountDocumentHook(useMediaOperations, {
    doc,
    ctx: { client, acquireWriteLock: locks.acquire, runSlot, canWrite: true },
    track: (api) => api.authenticatedMediaUrl,
  });
  await h.step(async () => {
    links[0].resolve(link('a'));
    await settle();
  });
  await h.step(async () => {
    h.api.handleMediaLoaded('link:a');
    await settle();
    await settle();
  });
  // The first read answers with a file longer than PLAY_FROM_FILE_LIMIT: read
  // to play from, nobody having asked, it stops at the headers, and the file
  // is read whole only once something asks. Asked for already, it is read.
  await h.step(async () => {
    fetches[0].resolve(tooLong);
    await settle();
    await settle();
  });
  return Object.assign(h, { client });
};

const tooLong = {
  ok: true,
  status: 200,
  headers: new Headers({ 'Content-Length': String(PLAY_FROM_FILE_LIMIT + 1) }),
  blob: async () => new Blob(['x']),
};
const wholeReads = () => fetches.filter((f) => f.url === 'link:a');

describe("useMediaOperations: core's envelope", () => {
  it("draws core's envelope, asked at the recording's version, and asks for no whole file", async () => {
    const mediaEnvelope = vi.fn(async () => ENVELOPE);
    const h = await mount({ mediaEnvelope });
    expect(mediaEnvelope).toHaveBeenCalledWith('doc-1', {
      version: `17-${version}`,
      lanes: false,
      timeout: 0,
      onChunk: expect.any(Function),
      signal: expect.any(AbortSignal),
    });
    expect(h.api.waveform.envelope.peaks.length).toBeGreaterThan(0);
    expect(h.api.channelCount).toBe(2);
    expect(h.api.waveform.needsFile).toBe(false);
    // Only the read to play from, stopped at the headers.
    expect(wholeReads()).toHaveLength(1);
    expect(h.api.mediaBlob).toBeNull();
    // The print is still read by range.
    expect(rangePrint.calls).toEqual(['link:a']);
    await h.unmount();
  });

  for (const [what, answer] of [
    ['none (404)', async () => null],
    ['an error', async () => Promise.reject(new Error('boom'))],
    [
      'an unknown format version',
      async () => {
        const b = ENVELOPE.slice(0);
        new DataView(b).setUint16(4, 9, true);
        return b;
      },
    ],
  ]) {
    it(`reads the whole file as before when core answers ${what}`, async () => {
      const h = await mount({ mediaEnvelope: vi.fn(answer) });
      expect(h.api.waveform.needsFile).toBe(true);
      expect(wholeReads()).toHaveLength(1);
      await h.unmount();
    });
  }

  it('reads the whole file as before from a client with no envelope route', async () => {
    const h = await mount();
    expect(wholeReads()).toHaveLength(1);
    await h.unmount();
  });

  it('speech detection reads the whole file it needs, and the run waits for it', async () => {
    const h = await mount({ mediaEnvelope: vi.fn(async () => ENVELOPE) });
    expect(wholeReads()).toHaveLength(1);
    let run;
    await h.step(async () => {
      run = h.api.vad.detect();
      await settle();
    });
    expect(h.api.vad.status).toBe('running');
    expect(wholeReads()).toHaveLength(2);
    expect(model.runs).toHaveLength(0);
    await h.step(async () => {
      wholeReads()[1].resolve(recording('a'));
      await settle();
      await settle();
    });
    expect(model.blobs.map((b) => b.name)).toEqual(['a']);
    // The print read from that file lands mid-run and leaves the run alone.
    await h.step(async () => {
      await settle();
      await settle();
    });
    expect(model.runs[0].signal.aborted).toBe(false);
    expect(h.api.vad.status).toBe('running');
    model.runs[0].resolve(null);
    await run;
    await h.unmount();
  });

  it('a detection whose file cannot be read fails, and says the recording has not loaded', async () => {
    const h = await mount({ mediaEnvelope: vi.fn(async () => ENVELOPE) });
    let run;
    await h.step(async () => {
      run = h.api.vad.detect();
      await settle();
    });
    await h.step(async () => {
      wholeReads()[1].reject(new Error('gone'));
      await settle();
      await settle();
    });
    expect(await run).toMatchObject({ outcome: 'failed', error: 'The recording has not loaded.' });
    expect(model.runs).toHaveLength(0);
    await h.unmount();
  });

  it('a recording too small to print by range is read whole when the document keeps proposals', async () => {
    const h = await mount({
      mediaEnvelope: vi.fn(async () => ENVELOPE),
      metadata: { [VAD_METADATA_KEY]: { media: 'print:a', regions: [] } },
    });
    expect(wholeReads()).toHaveLength(2);
    await h.unmount();
  });

  it('and is not when it prints by range, or the document keeps none', async () => {
    rangePrint.next = 'print:a';
    const kept = await mount({
      mediaEnvelope: vi.fn(async () => ENVELOPE),
      metadata: { [VAD_METADATA_KEY]: { media: 'print:a', regions: [] } },
    });
    expect(wholeReads()).toHaveLength(1);
    await kept.unmount();
    rangePrint.next = null;
    fetches = [];
    links = [];
    const none = await mount({ mediaEnvelope: vi.fn(async () => ENVELOPE) });
    expect(wholeReads()).toHaveLength(1);
    await none.unmount();
  });
});
