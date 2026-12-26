import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mountDocumentHook,
  fakeDocument,
  fakeClient,
  fakeWriteLock,
} from '@/test/mountDocumentHook.jsx';
import { fakeRaf } from '@/test/fakeRaf.js';
import { notifyError, notifyInfo, notifySuccess, notifyWarning } from '@/utils/feedback';
import { useMediaOperations } from './useMediaOperations.js';
import { createRunSlot } from '@ui/domain/runSlot.js';
import { settle } from '@/domain/test-helpers.js';
import { transcodeToMp3 } from '../../../domain/media/transcodeToMp3.js';
import { toast } from 'sonner';
import { clearRunRecord, readRunRecord } from '@ui/domain/runRecord.js';

vi.mock('@/utils/feedback', async (importOriginal) => ({
  ...(await importOriginal()),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
}));
// The silent element that reads ahead (readAhead.js), seen from the hook.
// `held` is the start of each stretch it holds, as its `buffered` would say.
const readAheadFake = vi.hoisted(() => ({ start: null, stop: null, at: null, held: new Set() }));
vi.mock('./readAhead.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createReadAhead: () => {
    const f = readAheadFake;
    return {
      start: (...args) => {
        f.at = args[1];
        f.start(...args);
      },
      stop: () => {
        f.at = null;
      },
      halt: () => {
        if (f.at !== null && !f.held.has(f.at)) f.stop();
        f.at = null;
      },
      has: (time) => f.held.has(time),
      finished: () => {
        if (f.at === null || !f.held.has(f.at)) return null;
        const done = f.at;
        f.at = null;
        return done;
      },
      forget: () => {
        f.at = null;
      },
      target: () => f.at,
    };
  },
}));
// Whether the recording is an MP3 of variable bitrate is read from its link
// (mp3Seekable.js, tested on its own). Here it is none unless a test says so.
const mp3 = vi.hoisted(() => ({ variable: false }));
vi.mock('../../../domain/media/mp3Seekable.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isVariableMp3At: async () => mp3.variable,
}));
vi.mock('../../../domain/media/transcodeToMp3.js', () => ({ transcodeToMp3: vi.fn() }));
// The built-in detector's model, as a seam: each run waits for the test, and a
// stop ends it at once, as the real one does (speechProbabilities.test.js).
const model = vi.hoisted(() => ({ runs: [] }));
vi.mock('../../../domain/vad/speechProbabilities.js', () => ({
  speechProbabilities: vi.fn(
    (_blob, { onReady, signal }) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => resolve(null), { once: true });
        model.runs.push({ ready: () => onReady?.(), resolve, reject });
      }),
  ),
}));
// A recording's print is read from its bytes (mediaFingerprint.js, tested on
// its own). Here a recording is named by its name. The print read by range
// from the link is null (the server answered no range) unless a test says
// what it is.
const { rangePrint } = vi.hoisted(() => ({ rangePrint: { next: null, calls: [] } }));
vi.mock('../../../domain/media/mediaFingerprint.js', () => ({
  mediaFingerprint: async (blob) => (blob ? `print:${blob.name}` : null),
  mediaFingerprintByRange: async (url) => {
    rangePrint.calls.push(url);
    return rangePrint.next;
  },
}));

// The media tab's operations hook, at the seams where it can fall behind the
// document on screen: the media link the <video> streams, and the whole file
// fetched behind it for the waveform and speech detection.
//
// The end state hides everything interesting about them. An answer for a
// recording the tab has already left behind still arrives, and the next thing
// that changes quietly draws the right one over it, so a test that reads only
// what the hook ended on cannot tell a guarded request from an unguarded one.
// What is asserted here is the sequence of `{url, loading, error}` the tab
// actually SHOWED.

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

// A response carrying a recording named for the test that asked for it, so
// the object URL says which fetch it came from.
const recording = (name) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'Content-Length': String(name.length) }),
  blob: async () => Object.assign(new Blob([name]), { name }),
});

let fetches;
// One deferred per media link asked for, in order.
let links;
const mediaLink = vi.fn(() => {
  const d = deferred();
  links.push(d);
  return d.promise;
});
// Good for six hours, as the server's are.
const link = (name) => ({
  url: `link:${name}`,
  expiresAt: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
});
// MediaError codes.
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;

beforeEach(() => {
  fetches = [];
  links = [];
  rangePrint.next = null;
  rangePrint.calls = [];
  mediaLink.mockClear();
  localStorage.clear();
  notifyInfo.mockClear();
  notifySuccess.mockClear();
  notifyWarning.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => {
      const d = deferred();
      fetches.push({ url, ...d });
      return d.promise;
    }),
  );
  // The fetch failures below are reported, and the report is not the subject.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// What the tab shows about the recording, recorded on every commit.
const track = (api) => ({
  url: api.authenticatedMediaUrl,
  loading: api.isLoadingMedia,
  error: api.mediaLoadError,
});

const withMedia = (mediaUrl, over = {}) =>
  fakeDocument({ ...over, document: { id: 'doc-1', mediaUrl, ...(over.document ?? {}) } });

const mountMedia = async (opts = {}) => {
  const doc = opts.doc ?? withMedia('/api/v1/documents/doc-1/media?v=a');
  const client = opts.client ?? fakeClient({ documents: { mediaLink } });
  const locks = opts.locks ?? fakeWriteLock();
  const runSlot = createRunSlot();
  doc.client = client;
  const h = await mountDocumentHook(useMediaOperations, {
    doc,
    ctx: { client, acquireWriteLock: locks.acquire, runSlot, canWrite: true, ...opts.ctx },
    track,
    ...opts.extra,
  });
  return Object.assign(h, { doc, client, locks, runSlot });
};

const EMPTY = { url: null, loading: false, error: null };
const LOADING = { url: null, loading: true, error: null };

describe('useMediaOperations: the recording', () => {
  it('a link that arrives after the tab closes is never shown, and fetches nothing', async () => {
    const h = await mountMedia();
    expect(links).toHaveLength(1);
    expect(h.seq).toEqual([EMPTY, LOADING]);

    await h.unmount();
    links[0].resolve(link('a'));
    await settle();
    await settle();
    expect(fetches).toHaveLength(0);
    expect(h.seq).toEqual([EMPTY, LOADING]);
  });

  it('the player has its link before the whole file, which is read through the link once the player has its header', async () => {
    const h = await mountMedia();
    expect(fetches).toHaveLength(0);
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
    });
    expect(h.api.authenticatedMediaUrl).toBe('link:a');
    expect(h.api.mediaBlob).toBeNull();
    // Not yet: on a slow line it would take the element's first read from it.
    expect(fetches).toHaveLength(0);
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    // Through the link: this page's own session, never a token from storage.
    expect(fetches.map((f) => f.url)).toEqual(['link:a']);

    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.mediaBlob.name).toBe('a');
    expect(h.api.mediaBlobKey).toBe('/api/v1/documents/doc-1/media?v=a');
    await h.unmount();
  });

  it('reads the recording’s print by range from the link once, before the whole file is in', async () => {
    rangePrint.next = 'print:a';
    const h = await mountMedia();
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
    });
    await h.step(async () => {
      h.api.handleMediaLoaded('link:a');
      await settle();
    });
    expect(rangePrint.calls).toEqual(['link:a']);
    expect(h.api.mediaBlob).toBeNull();
    // A second header for the same recording (the element reloaded) reads it
    // no more.
    await h.step(async () => {
      h.api.handleMediaLoaded('link:a');
      await settle();
    });
    expect(rangePrint.calls).toEqual(['link:a']);
    await h.unmount();
  });

  it('leaving stops the whole-file read', async () => {
    const h = await mountMedia();
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
    });
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    const { signal } = global.fetch.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    await h.unmount();
    expect(signal.aborted).toBe(true);
  });

  it('a recording swapped mid-request keeps the new one, whichever answer lands first', async () => {
    const h = await mountMedia();
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    expect(links).toHaveLength(2);

    await h.step(async () => {
      links[1].resolve(link('b'));
      await settle();
    });
    await h.step(() => h.api.handleMediaLoaded('link:b'));
    await h.step(async () => {
      fetches[0].resolve(recording('b'));
      await settle();
    });
    // The whole file of b is here, and the element plays it.
    const file = h.api.authenticatedMediaUrl;
    expect(file).toMatch(/^blob:/);

    // The recording the tab left behind answers late.
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
    });

    expect(fetches).toHaveLength(1);
    expect(h.seq).toEqual([
      EMPTY,
      LOADING,
      { url: 'link:b', loading: false, error: null },
      { url: file, loading: false, error: null },
    ]);
    expect(h.api.mediaBlob.name).toBe('b');
    await h.unmount();
  });

  it('a refused link says so, and a failure for the recording that was swapped away does not', async () => {
    const failed = await mountMedia();
    await failed.step(async () => {
      links[0].reject(Object.assign(new Error('No media file found'), { status: 404 }));
      await settle();
    });
    expect(failed.seq).toEqual([
      EMPTY,
      LOADING,
      { url: null, loading: false, error: 'Not found.' },
    ]);
    await failed.unmount();

    links.length = 0;
    const h = await mountMedia();
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    await h.step(async () => {
      links[0].reject(new Error('the network went away'));
      await settle();
    });
    // The failure belongs to a recording nobody is looking at any more.
    expect(h.api.mediaLoadError).toBeNull();
    expect(h.api.isLoadingMedia).toBe(true);

    await h.step(async () => {
      links[1].resolve(link('b'));
      await settle();
    });
    expect(h.seq).toEqual([EMPTY, LOADING, { url: 'link:b', loading: false, error: null }]);
    await h.unmount();
  });

  it('a whole file that cannot be read leaves the player alone', async () => {
    const h = await mountMedia();
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
    });
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    await h.step(async () => {
      fetches[0].resolve({ ok: false, status: 500 });
      await settle();
    });
    expect(h.seq).toEqual([EMPTY, LOADING, { url: 'link:a', loading: false, error: null }]);
    expect(h.api.mediaBlob).toBeNull();
    await h.unmount();
  });

  it('a link that stops working is asked for again, and playback goes on from where it was', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([], { currentTime: 0, paused: true });
    await loadRecording(h, el);
    el.currentTime = 42;
    el.paused = false;

    // The element failed to read its link (it expired, say).
    let again;
    await h.step(() => {
      again = h.api.relinkMedia(MEDIA_ERR_NETWORK);
    });
    expect(again).toBe(true);
    expect(links).toHaveLength(2);
    await h.step(async () => {
      links[1].resolve(link('a2'));
      await settle();
    });
    expect(h.api.authenticatedMediaUrl).toBe('link:a2');
    expect(h.api.mediaReady).toBe(false);

    // The new link loads from the start, and is put back where the old one was.
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded('link:a2'));
    expect(el.currentTime).toBe(42);
    expect(el.play).toHaveBeenCalled();
    expect(h.api.mediaReady).toBe(true);
    await h.unmount();
  });

  it('Try again after the new link failed too goes on from where playback was', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    el.currentTime = 42;
    el.paused = false;
    await h.step(() => h.api.relinkMedia(MEDIA_ERR_NETWORK));
    await h.step(async () => {
      links[1].resolve(link('a2'));
      await settle();
    });
    // The element took the new link, is at 0, and fails to read it as well.
    el.currentTime = 0;
    el.paused = true;
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(false);
    await h.step(() => h.api.retryMedia());
    await h.step(async () => {
      links[2].resolve(link('a3'));
      await settle();
    });
    await h.step(() => h.api.handleMediaLoaded('link:a3'));
    expect(el.currentTime).toBe(42);
    expect(el.play).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('a file that keeps failing is not asked for again and again', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    // A file that does not decode fails the same way on any link.
    expect(h.api.relinkMedia(MEDIA_ERR_DECODE)).toBe(false);
    expect(links).toHaveLength(1);

    // One new link for a failure that might be the link's...
    await h.step(() => h.api.relinkMedia(MEDIA_ERR_NETWORK));
    await h.step(async () => {
      links[1].resolve(link('a2'));
      await settle();
    });
    await h.step(() => h.api.handleMediaLoaded('link:a2'));
    // ...and not another while that one is good for hours yet, though it
    // loaded: a file that fails at the same place every time would loop.
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(false);
    expect(links).toHaveLength(2);
    await h.unmount();
  });

  it('a link that stops working hours later is renewed again', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(true);
    await h.step(async () => {
      links[1].resolve(link('a2'));
      await settle();
    });
    // A minute on, a second failure is not the link's.
    now += 60 * 1000;
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(false);
    // Hours on, it is.
    now += 6 * 3600 * 1000;
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(true);
    expect(links).toHaveLength(3);
    await h.unmount();
  });

  it('Try again after a refused first link reads the whole file as well', async () => {
    const h = await mountMedia();
    await h.step(async () => {
      links[0].reject(Object.assign(new Error('Service unavailable'), { status: 503 }));
      await settle();
    });
    expect(fetches).toHaveLength(0);
    await h.step(() => h.api.retryMedia());
    await h.step(async () => {
      links[1].resolve(link('a2'));
      await settle();
    });
    expect(h.api.authenticatedMediaUrl).toBe('link:a2');
    expect(fetches).toHaveLength(0);
    await h.step(() => h.api.handleMediaLoaded('link:a2'));
    // It plays from the link, as it would have from the first.
    expect(h.api.mediaReady).toBe(true);
    expect(fetches.map((f) => f.url)).toEqual(['link:a2']);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.mediaBlob.name).toBe('a');
    expect(h.api.mediaBlobKey).toBe('/api/v1/documents/doc-1/media?v=a');
    await h.unmount();
  });

  it('a renewal refused while signed out can be tried again by hand', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    await h.step(() => h.api.relinkMedia(MEDIA_ERR_NETWORK));
    await h.step(async () => {
      links[1].reject(Object.assign(new Error('Token invalid'), { status: 401 }));
      await settle();
    });
    expect(h.api.mediaLoadError).not.toBeNull();

    // Signed back in, the person presses Try again.
    await h.step(() => h.api.retryMedia());
    expect(h.api.mediaLoadError).toBeNull();
    await h.step(async () => {
      links[2].resolve(link('a3'));
      await settle();
    });
    expect(h.api.authenticatedMediaUrl).toBe('link:a3');
    await h.unmount();
  });

  it('a player that fails for good reads the whole file all the same, and one being given a new link waits for it', async () => {
    const h = await mountMedia();
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
    });
    await h.step(() => h.api.setMediaElement(fakeMediaElement([])));
    // A failure that may be the link's: a new link, and the read waits for it.
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(true);
    expect(fetches).toHaveLength(0);
    await h.step(async () => {
      links[1].resolve(link('a2'));
      await settle();
    });
    expect(fetches).toHaveLength(0);
    // The file does not play: the waveform may still decode it.
    expect(h.api.relinkMedia(MEDIA_ERR_DECODE)).toBe(false);
    expect(fetches.map((f) => f.url)).toEqual(['link:a2']);
    await h.unmount();
  });

  it("an error before this recording's link is handed over is the old recording's", async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([], { currentTime: 30, paused: false });
    await loadRecording(h, el);
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    // The old link is still being read, and fails.
    expect(h.api.relinkMedia(MEDIA_ERR_NETWORK)).toBe(false);
    expect(el.pause).toHaveBeenCalled();
    expect(h.api.clock.get()).toBe(0);
    await h.unmount();
  });

  it("lays out with the document's stored length until the element reads its own", async () => {
    const at = (v, seconds) =>
      withMedia(`/api/v1/documents/doc-1/media?v=${v}`, {
        document: { mediaDuration: seconds },
      });
    const h = await mountMedia({ doc: at('a', 12) });
    // Before any link, let alone the file's header.
    expect(h.api.duration).toBe(12);
    await h.step(() => h.api.handleDurationChange(12.02));
    expect(h.api.duration).toBe(12.02);
    // Another recording: its own stored length, not the last one's.
    await h.setInputs({ doc: at('b', 30) });
    expect(h.api.duration).toBe(30);
    // A format the server does not read has none, and waits for the element.
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=c') });
    expect(h.api.duration).toBe(0);
    await h.unmount();
  });

  it('a document with no recording asks for nothing and shows nothing', async () => {
    const h = await mountMedia({ doc: withMedia(null) });
    expect(fetches).toHaveLength(0);
    expect(links).toHaveLength(0);
    expect(h.seq).toEqual([EMPTY]);
    await h.unmount();
  });
});

// `play()` refused the way a browser refuses it when its autoplay policy has
// not been satisfied. The refusal is recorded rather than thrown into the
// environment: what matters is whether the caller attached a handler to it,
// and an unhandled rejection is something every runner reports differently.
const refusedPlay = (refusals) =>
  vi.fn(() => {
    const record = { handled: false };
    refusals.push(record);
    const error = new Error('play() was refused');
    return {
      catch(onRejected) {
        record.handled = true;
        return Promise.resolve().then(() => onRejected(error));
      },
      then(_onFulfilled, onRejected) {
        if (!onRejected) return Promise.resolve();
        record.handled = true;
        return Promise.resolve().then(() => onRejected(error));
      },
    };
  });

// The recording's link, read by the element the tab plays through.
const loadRecording = async (h, el) => {
  await h.step(async () => {
    links[0].resolve(link('a'));
    await settle();
    await settle();
  });
  await h.step(() => h.api.setMediaElement(el));
  await h.step(() => h.api.handleMediaLoaded('link:a'));
};

// The element the tab plays through.
const fakeMediaElement = (refusals, over = {}) => ({
  volume: 0,
  defaultPlaybackRate: 1,
  playbackRate: 1,
  currentTime: 0,
  duration: 10,
  paused: true,
  play: refusedPlay(refusals),
  pause: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  ...over,
});

// A recording no longer than PLAY_FROM_FILE_LIMIT is read whole once the
// element has its header, and the element plays that copy once it is here, so
// a seek plays at once rather than a round trip later (the owner, 2026-12-13).
describe('useMediaOperations: playing from the whole file', () => {
  const element = (over = {}) =>
    Object.assign(new EventTarget(), {
      volume: 0,
      defaultPlaybackRate: 1,
      playbackRate: 1,
      currentTime: 0,
      duration: 300,
      paused: true,
      buffered: { length: 0 },
      play: vi.fn(async () => {}),
      pause: vi.fn(),
      ...over,
    });

  it('plays the file once it is here, from where playback was, and lets it go with the recording', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const h = await mountMedia();
    const el = element({ currentTime: 42 });
    await loadRecording(h, el);
    // Read with nobody asking, as soon as the element has its header.
    expect(fetches.map((f) => f.url)).toEqual(['link:a']);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    const file = h.api.authenticatedMediaUrl;
    expect(file).toMatch(/^blob:/);
    // Nothing moves or plays the element until it has read the file.
    expect(h.api.mediaReady).toBe(false);
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(file));
    expect(h.api.mediaReady).toBe(true);
    expect(el.currentTime).toBe(42);
    expect(el.play).not.toHaveBeenCalled();
    // Another recording: the file's URL is let go.
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    expect(revoke).toHaveBeenCalledWith(file);
    expect(h.api.authenticatedMediaUrl).toBeNull();
    await h.unmount();
  });

  // The element seeks wrong in an MP3 of variable bitrate, by seconds, until it
  // is handed the file with its frames listed (mp3Seekable.js).
  describe('an MP3 of variable bitrate', () => {
    beforeEach(() => {
      mp3.variable = true;
    });
    afterEach(() => {
      mp3.variable = false;
    });

    it('plays nothing from the link, and plays once the file is here', async () => {
      const h = await mountMedia();
      const el = element({ currentTime: 42 });
      await loadRecording(h, el);
      expect(h.api.mediaReady).toBe(false);
      expect(h.api.isLoadingMedia).toBe(true);
      await h.step(() => h.api.playRange({ start: 1, end: 2 }));
      await h.step(() => h.api.togglePlayback());
      expect(el.play).not.toHaveBeenCalled();
      expect(el.currentTime).toBe(42);
      await h.step(async () => {
        fetches[0].resolve(recording('a'));
        await settle();
      });
      const file = h.api.authenticatedMediaUrl;
      expect(file).toMatch(/^blob:/);
      expect(h.api.isLoadingMedia).toBe(false);
      el.currentTime = 0;
      await h.step(() => h.api.handleMediaLoaded(file));
      expect(h.api.mediaReady).toBe(true);
      expect(el.currentTime).toBe(42);
      await h.step(() => h.api.playRange({ start: 1, end: 2 }));
      expect(el.currentTime).toBe(1);
      expect(el.play).toHaveBeenCalledTimes(1);
      await h.unmount();
    });

    it('says so when the file cannot be read, and reads it again on Try again', async () => {
      const h = await mountMedia();
      const el = element();
      await loadRecording(h, el);
      expect(h.api.mediaLoadError).toBeNull();
      await h.step(async () => {
        fetches[0].reject(new Error('gone'));
        await settle();
      });
      expect(h.api.mediaLoadError).toMatch(/gone/);
      expect(h.api.isLoadingMedia).toBe(false);
      expect(h.api.mediaReady).toBe(false);
      await h.step(async () => {
        h.api.retryMedia();
        links[1].resolve(link('b'));
        await settle();
      });
      await h.step(() => h.api.handleMediaLoaded('link:b'));
      expect(fetches.map((f) => f.url)).toEqual(['link:a', 'link:b']);
      expect(h.api.mediaLoadError).toBeNull();
      await h.step(async () => {
        fetches[1].resolve(recording('a'));
        await settle();
      });
      expect(h.api.authenticatedMediaUrl).toMatch(/^blob:/);
      await h.unmount();
    });
  });

  // The element drops a seek with its old source, and with it the event of one
  // made a moment before: the place is read as the file is handed over
  // (media-segment-sentences.spec.js failed on it now and then).
  it('goes on from a place asked for as the file arrives', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 42 });
    await loadRecording(h, el);
    const make = URL.createObjectURL;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      el.currentTime = 7;
      return make.call(URL, blob);
    });
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    const file = h.api.authenticatedMediaUrl;
    expect(file).toMatch(/^blob:/);
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(file));
    expect(el.currentTime).toBe(7);
    await h.unmount();
  });

  it('plays once the file has loaded when Space was pressed while the element took it (MH-5)', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 6 });
    // Before the first load there is no place to go on from: Space does nothing.
    await h.step(async () => {
      links[0].resolve(link('a'));
      await settle();
      await settle();
    });
    await h.step(() => h.api.setMediaElement(el));
    press({ code: 'Space', key: ' ' });
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    expect(el.play).not.toHaveBeenCalled();
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.mediaReady).toBe(false);
    press({ code: 'Space', key: ' ' });
    expect(el.play).not.toHaveBeenCalled();
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.currentTime).toBe(6);
    expect(el.play).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('a second Space while the element takes the file takes the first back', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 6 });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    press({ code: 'Space', key: ' ' });
    await h.step(() => h.api.togglePlayback());
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.play).not.toHaveBeenCalled();
    await h.unmount();
  });

  // A quick hand's second Shift+Space, or a click on a row's play button, in
  // the moment the file goes to the element was dropped (media-ui.spec.js
  // failed on it now and then).
  it('plays a stretch once the file has loaded when it was asked for while the element took it', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 6 });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.mediaReady).toBe(false);
    expect(h.api.mediaSwapping).toBe(true);
    // On from the place kept, which is inside the stretch.
    await h.step(() => h.api.playRangeFromHere({ start: 5, end: 9, id: 's-1' }));
    expect(h.api.playingNow()).toBe(true);
    expect(el.play).not.toHaveBeenCalled();
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(h.api.mediaSwapping).toBe(false);
    expect(el.currentTime).toBe(6);
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(h.api.playingSelection).toEqual({ start: 5, end: 9, id: 's-1' });
    await h.unmount();
  });

  // The stretch asked for overlaps the one played before it, whose pause left
  // the playhead inside it and handed the element the file.
  it('starts an overlapping stretch at its own start when it was asked for while the element took the file', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 0 });
    await loadRecording(h, el);
    await h.step(() => h.api.playRangeFromHere({ start: 5, end: 9, id: 'mary' }));
    el.play.mockClear();
    el.currentTime = 8;
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.mediaSwapping).toBe(true);
    await h.step(() => h.api.playRangeFromHere({ start: 7, end: 12, id: 'tom' }));
    expect(el.play).not.toHaveBeenCalled();
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.currentTime).toBe(7);
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(h.api.playingSelection).toEqual({ start: 7, end: 12, id: 'tom' });
    await h.unmount();
  });

  it('goes to the start of a stretch asked for while the element took the file, and a pause takes it back', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 6 });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    await h.step(() => h.api.playRange({ start: 20, end: 25 }));
    await h.step(() => h.api.pausePlayback());
    expect(h.api.playingNow()).toBe(false);
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.currentTime).toBe(20);
    expect(el.play).not.toHaveBeenCalled();
    await h.unmount();
  });

  // The New segment row's Shift+Space goes to the row's start this way, and
  // Shift+Left and Shift+Right move playback this way.
  it('moves playback from the place kept while the element takes the file', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 6 });
    await loadRecording(h, el);
    await h.step(() => h.api.handleDurationChange(300));
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    el.currentTime = 0;
    expect(h.api.getCurrentTime()).toBe(6);
    await h.step(() => h.api.seekBy(3));
    expect(h.api.getCurrentTime()).toBe(9);
    expect(h.api.clock.get()).toBe(9);
    await h.step(() => h.api.togglePlayback());
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.currentTime).toBe(9);
    expect(el.play).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('leaves an element played again before its pause was told to its next pause', async () => {
    const h = await mountMedia();
    const el = element({ paused: false });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    // Paused and played again: the pause is told while it plays.
    await h.step(() => el.dispatchEvent(new Event('pause')));
    expect(h.api.authenticatedMediaUrl).toBe('link:a');
    el.paused = true;
    await h.step(() => el.dispatchEvent(new Event('pause')));
    expect(h.api.authenticatedMediaUrl).toMatch(/^blob:/);
    await h.unmount();
  });

  it('keeps a click made while the element takes the file, and takes none before its first load', async () => {
    const h = await mountMedia();
    // No file read yet: nothing moves.
    expect(h.api.moveTo(7)).toBe(false);
    const el = element({ currentTime: 42 });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.mediaReady).toBe(false);
    let moved;
    await h.step(() => {
      moved = h.api.moveTo(7);
    });
    expect(moved).toBe(true);
    // The element is left alone until it has loaded.
    expect(el.currentTime).toBe(42);
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.currentTime).toBe(7);
    await h.unmount();
  });

  it('keeps a place the element already holds for the file when it has loaded', async () => {
    const h = await mountMedia();
    const el = element({ currentTime: 42 });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    el.currentTime = 9;
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    expect(el.currentTime).toBe(9);
    await h.unmount();
  });

  it('hands a playing element the file at its next pause, not in the middle of the play', async () => {
    const h = await mountMedia();
    const el = element({ paused: false });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.authenticatedMediaUrl).toBe('link:a');
    el.paused = true;
    el.currentTime = 7;
    await h.step(() => el.dispatchEvent(new Event('pause')));
    const file = h.api.authenticatedMediaUrl;
    expect(file).toMatch(/^blob:/);
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(file));
    expect(el.currentTime).toBe(7);
    await h.unmount();
  });
  // The old recording's file is never offered for the new one, not even for
  // the render before its URL is let go.
  it("never hands the element the old recording's file after a replace", async () => {
    const h = await mountMedia();
    const el = element();
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    const file = h.api.authenticatedMediaUrl;
    expect(file).toMatch(/^blob:/);
    const seen = h.seq.length;
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    expect(h.seq.slice(seen).map((s) => s.url)).not.toContain(file);
    await h.unmount();
  });

  // Replaced while it plays, with the file waiting for the pause: the pause
  // the replace makes is not taken as the old file's moment to swap in, and
  // the new recording does not start where the old one was.
  it('a replace while it plays does not carry the old position to the new recording', async () => {
    const h = await mountMedia();
    const el = element({ paused: false, currentTime: 7 });
    el.pause = vi.fn(() => {
      el.paused = true;
      el.dispatchEvent(new Event('pause'));
    });
    await loadRecording(h, el);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    expect(h.api.authenticatedMediaUrl).toBe('link:a');
    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    await h.step(async () => {
      links.at(-1).resolve(link('b'));
      await settle();
    });
    const url = h.api.authenticatedMediaUrl;
    expect(url).toBe('link:b');
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded(url));
    expect(el.currentTime).toBe(0);
    await h.unmount();
  });
  // A recording longer than the limit: useMediaOperations.envelope.test.jsx.
});

const press = (init) =>
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
  );

// Entering a transcript row plays its segment only when the reader turned
// that on (the owner, 2026-12-10: people did not like it). A stored choice
// stands either way.
describe('useMediaOperations: play segment on entry', () => {
  it('is off for a reader who never chose', async () => {
    const h = await mountMedia();
    expect(h.api.autoPlayOnFocus).toBe(false);
    await h.unmount();
  });

  it('keeps a choice stored either way', async () => {
    localStorage.setItem('plaid_igt_play_on_focus', 'true');
    const on = await mountMedia();
    expect(on.api.autoPlayOnFocus).toBe(true);
    await on.step(() => on.api.setAutoPlayOnFocus(false));
    await on.unmount();
    expect(localStorage.getItem('plaid_igt_play_on_focus')).toBe('false');
    const off = await mountMedia();
    expect(off.api.autoPlayOnFocus).toBe(false);
    await off.unmount();
  });
});

describe('useMediaOperations: the playback keys', () => {
  it('a refused play is swallowed, whichever key started it', async () => {
    const h = await mountMedia();
    const refusals = [];
    const el = fakeMediaElement(refusals);
    await loadRecording(h, el);

    // Space plays from the playhead.
    await h.step(async () => {
      press({ code: 'Space', key: ' ' });
      await settle();
    });
    // Shift+Space plays the selected stretch on from where it stopped.
    await h.step(() => h.api.setSelection({ start: 1, end: 4 }));
    await h.step(async () => {
      press({ code: 'Space', key: ' ', shiftKey: true });
      await settle();
    });

    expect(el.play).toHaveBeenCalledTimes(2);
    expect(refusals.map((r) => r.handled)).toEqual([true, true]);
    await h.unmount();
  });
});

// `isPlaying` is drawn from the element's play and pause events on the next
// render, and a key pressed before that render read the old picture: Space or
// Shift+Space just after a pause paused it again, and nothing played. What is
// done is read from the element.
describe('useMediaOperations: play or pause reads the element', () => {
  it('a key pressed before the pause is drawn plays, and one before the play is drawn pauses', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    // Drawn as playing, but the element is already paused.
    await h.step(() => h.api.handlePlayingChange(true));
    el.paused = true;
    await h.step(async () => {
      press({ code: 'Space', key: ' ' });
      await settle();
    });
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(el.pause).not.toHaveBeenCalled();
    await h.step(() => h.api.setSelection({ start: 1, end: 4 }));
    await h.step(async () => {
      press({ code: 'Space', key: ' ', shiftKey: true });
      await settle();
    });
    expect(el.play).toHaveBeenCalledTimes(2);
    expect(el.pause).not.toHaveBeenCalled();
    await h.step(() => h.api.handlePlaySelection());
    expect(el.play).toHaveBeenCalledTimes(3);
    await h.step(() => h.api.togglePlayback());
    expect(el.play).toHaveBeenCalledTimes(4);
    expect(el.pause).not.toHaveBeenCalled();
    expect(h.api.playingNow()).toBe(false);

    // Drawn as paused, but the element plays.
    await h.step(() => h.api.handlePlayingChange(false));
    el.paused = false;
    expect(h.api.playingNow()).toBe(true);
    await h.step(async () => {
      press({ code: 'Space', key: ' ' });
      await settle();
    });
    await h.step(async () => {
      press({ code: 'Space', key: ' ', shiftKey: true });
      await settle();
    });
    await h.step(() => h.api.togglePlayback());
    expect(el.pause).toHaveBeenCalledTimes(3);
    expect(el.play).toHaveBeenCalledTimes(4);
    await h.unmount();
  });
});

describe('useMediaOperations: playing one stretch', () => {
  const playing = async (h, el) => {
    await loadRecording(h, el);
    await h.step(() => h.api.handlePlayingChange(true));
    await h.step(() => h.api.playRange({ start: 1, end: 2 }));
  };

  it('stops at the end of the stretch, and loops back to its start when asked', async () => {
    const raf = fakeRaf().install();
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await playing(h, el);
    expect(el.currentTime).toBe(1);
    expect(raf.pending).toBe(1);

    // Still inside the stretch: nothing happens, and the loop goes on.
    el.currentTime = 1.5;
    await h.step(() => raf.pump());
    expect(el.pause).not.toHaveBeenCalled();
    expect(raf.pending).toBe(1);

    el.currentTime = 2.01;
    await h.step(() => raf.pump());
    expect(el.pause).toHaveBeenCalledTimes(1);
    expect(el.currentTime).toBe(2);
    expect(h.api.playingSelection).toBeNull();
    expect(raf.pending).toBe(0);
    // What the element says of the pause.
    await h.step(() => h.api.handlePlayingChange(false));

    // With looping on, the end of the stretch is its start again.
    await h.step(() => h.api.setLoopSegment(true));
    await h.step(() => h.api.playRange({ start: 1, end: 2 }));
    await h.step(() => h.api.handlePlayingChange(true));
    el.currentTime = 2.01;
    await h.step(() => raf.pump());
    expect(el.pause).toHaveBeenCalledTimes(1);
    expect(el.currentTime).toBe(1);
    expect(raf.pending).toBe(1);

    await h.unmount();
    expect(raf.pending).toBe(0);
  });

  it("a segment's edge moved while it plays is where it ends and loops", async () => {
    const raf = fakeRaf().install();
    const seg = (timeBegin, timeEnd) => [
      { id: 's1', begin: 0, end: 3, metadata: { timeBegin, timeEnd } },
    ];
    const media = '/api/v1/documents/doc-1/media?v=a';
    const h = await mountMedia({ doc: withMedia(media, { alignmentTokens: seg(1, 5) }) });
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    await h.step(() => h.api.setLoopSegment(true));
    await h.step(() => h.api.playRange({ start: 1, end: 5, id: 's1' }));
    await h.step(() => h.api.handlePlayingChange(true));
    h.doc.alignmentTokens = seg(2, 4);
    await h.setInputs({ doc: h.doc });
    el.currentTime = 3.9;
    await h.step(() => raf.pump());
    expect(el.currentTime).toBe(3.9);
    el.currentTime = 4.01;
    await h.step(() => raf.pump());
    expect(el.currentTime).toBe(2);
    await h.unmount();
  });

  it('one that reaches past the end of the recording loops, and ends with it when not looping', async () => {
    fakeRaf().install();
    const h = await mountMedia();
    const el = Object.assign(new EventTarget(), fakeMediaElement([], { duration: 10 }), {
      addEventListener: EventTarget.prototype.addEventListener,
      removeEventListener: EventTarget.prototype.removeEventListener,
    });
    await loadRecording(h, el);
    const toTheEnd = async () => {
      el.currentTime = 10;
      await h.step(() => h.api.handlePlayingChange(false));
      await h.step(() => el.dispatchEvent(new Event('ended')));
    };
    const range = { start: 8, end: 10.004, id: 's1' };
    await h.step(() => h.api.setLoopSegment(true));
    await h.step(() => h.api.playRange(range));
    await h.step(() => h.api.handlePlayingChange(true));
    await toTheEnd();
    expect(el.currentTime).toBe(8);
    expect(el.play).toHaveBeenCalledTimes(2);
    expect(h.api.playingSelection).toEqual(range);

    await h.step(() => h.api.setLoopSegment(false));
    await h.step(() => h.api.handlePlayingChange(true));
    await toTheEnd();
    expect(el.play).toHaveBeenCalledTimes(2);
    expect(h.api.playingSelection).toBeNull();
    await h.unmount();
  });
});

// Two people talking at once: the stretch asked for overlaps the one played
// before it, whose play left the playhead inside it.
describe('useMediaOperations: a stretch that overlaps the one played before', () => {
  const MARY = { start: 0.5, end: 3, id: 'mary' };
  const TOM = { start: 2.4, end: 5, id: 'tom' };
  const mounted = async (raf) => {
    raf.install();
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    await h.step(() => h.api.playRangeFromHere(MARY));
    await h.step(() => h.api.handlePlayingChange(true));
    return { h, el };
  };

  it('plays from its own start after the other played to its end', async () => {
    const raf = fakeRaf();
    const { h, el } = await mounted(raf);
    el.currentTime = 3.01;
    await h.step(() => raf.pump());
    expect(el.currentTime).toBe(3);
    await h.step(() => h.api.handlePlayingChange(false));
    await h.step(() => h.api.playRangeFromHere(TOM));
    expect(el.currentTime).toBe(2.4);
    expect(h.api.clock.get()).toBe(2.4);
    await h.unmount();
  });

  it('plays from its own start after the other was paused inside it, and then on from its own pause', async () => {
    const raf = fakeRaf();
    const { h, el } = await mounted(raf);
    el.currentTime = 2.7;
    await h.step(() => h.api.handlePlayingChange(false));
    await h.step(() => h.api.playRangeFromHere(TOM));
    expect(el.currentTime).toBe(2.4);
    // Its own pause: on from there.
    el.currentTime = 4;
    await h.step(() => h.api.playRangeFromHere(TOM));
    expect(el.currentTime).toBe(4);
    await h.unmount();
  });

  it('plays on from a place gone to since', async () => {
    const raf = fakeRaf();
    const { h, el } = await mounted(raf);
    el.currentTime = 3.01;
    await h.step(() => raf.pump());
    await h.step(() => h.api.handlePlayingChange(false));
    await h.step(() => h.api.seekBy(1));
    await h.step(() => h.api.playRangeFromHere(TOM));
    expect(el.currentTime).toBe(4);
    await h.unmount();
  });
});

// The playhead left by the row itself: it plays on from there, also once it
// has other times or another id (playFrom.test.js has every state).
describe('useMediaOperations: a row played on after it changed', () => {
  const MARY = { start: 0.5, end: 3, id: 'mary' };
  const mounted = async () => {
    const raf = fakeRaf().install();
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    await h.step(() => h.api.playRangeFromHere(MARY));
    await h.step(() => h.api.handlePlayingChange(true));
    const to = async (time) => {
      el.currentTime = time;
      await h.step(() => raf.pump());
      await h.step(() => h.api.handlePlayingChange(false));
    };
    return { h, el, to };
  };

  it('played to its end and extended, goes on from the old end', async () => {
    const { h, el, to } = await mounted();
    await to(3.01);
    await h.step(() => h.api.playRangeFromHere({ ...MARY, end: 4 }));
    expect(el.currentTime).toBe(3);
    await h.unmount();
  });

  it('paused partway or ended, goes on as the row it became', async () => {
    const { h, el, to } = await mounted();
    await to(1.5);
    await h.step(() => h.api.playedAs('mary', 'made'));
    await h.step(() => h.api.playRangeFromHere({ ...MARY, id: 'made' }));
    expect(el.currentTime).toBe(1.5);
    await h.step(() => h.api.handlePlayingChange(true));
    await to(3.01);
    await h.step(() => h.api.playedAs('made', 'merged'));
    await h.step(() => h.api.playRangeFromHere({ start: 0.5, end: 6, id: 'merged' }));
    expect(el.currentTime).toBe(3);
    await h.unmount();
  });

  it('is not handed over by another row', async () => {
    const { h, el, to } = await mounted();
    await to(1.5);
    await h.step(() => h.api.playedAs('tom', 'made'));
    await h.step(() => h.api.playRangeFromHere({ ...MARY, id: 'made' }));
    expect(el.currentTime).toBe(0.5);
    await h.unmount();
  });
});

// Pause and resume, not replay (the owner's ruling): a stretch paused partway
// is kept, so Space or the Play button plays on inside it and stops at its
// end, and Loop goes on looping.
describe('useMediaOperations: a stretch kept over a pause', () => {
  it('Space after a pause partway plays on and stops at the end', async () => {
    const raf = fakeRaf().install();
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    el.play = vi.fn(() => {
      el.paused = false;
      return Promise.resolve();
    });
    el.pause = vi.fn(() => {
      el.paused = true;
    });
    await loadRecording(h, el);
    await h.step(() => h.api.playRange({ start: 1, end: 2 }));
    await h.step(() => h.api.handlePlayingChange(true));
    el.currentTime = 1.5;
    await h.step(() => raf.pump());
    el.pause();
    await h.step(() => h.api.handlePlayingChange(false));
    expect(h.api.playingSelection).toEqual({ start: 1, end: 2 });
    await h.step(async () => {
      press({ code: 'Space', key: ' ' });
      await settle();
    });
    await h.step(() => h.api.handlePlayingChange(true));
    expect(el.currentTime).toBe(1.5);
    el.currentTime = 2.01;
    await h.step(() => raf.pump());
    expect(el.pause).toHaveBeenCalledTimes(2);
    expect(el.currentTime).toBe(2);
    await h.unmount();
  });
});

// One press, one action: the repeats of a held Space or Shift+Space do
// nothing. Each toggled again, so a long press ended wherever the count left
// it, with the Play button flickering.
describe('useMediaOperations: a held key', () => {
  it('plays or pauses once, on the first keydown', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await loadRecording(h, el);
    for (const shiftKey of [false, true]) {
      await h.step(async () => {
        press({ code: 'Space', key: ' ', shiftKey, repeat: true });
        await settle();
      });
    }
    expect(el.play).not.toHaveBeenCalled();
    el.paused = false;
    for (const shiftKey of [false, true]) {
      await h.step(async () => {
        press({ code: 'Space', key: ' ', shiftKey, repeat: true });
        await settle();
      });
    }
    expect(el.pause).not.toHaveBeenCalled();
    await h.unmount();
  });
});

const SERVICES = [
  {
    serviceId: 'asr-1',
    serviceName: 'Whisper',
    online: true,
    extras: { tasks: ['transcribe'], writes: ['segments', 'transcript'] },
  },
  {
    serviceId: 'det-1',
    serviceName: 'Detector',
    online: true,
    extras: { tasks: ['detect-speech'], writes: ['segments'] },
  },
];

describe('useMediaOperations: transcribing', () => {
  it('refuses while another service run is in flight', async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        // A run that is still out there: nothing resolves it.
        requestService: vi.fn(() => new Promise(() => {})),
      },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', { body: 'an existing transcript' });
    const h = await mountMedia({ doc, client });

    // Speech detection by a SERVICE, which takes no write lock.
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    expect(h.api.detectSpot.service?.serviceId).toBe('det-1');
    await h.step(async () => {
      h.api.handleDetectSpeech();
      await settle();
    });
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    expect(h.api.isProcessing).toBe(true);
    expect(h.api.transcribeSpot.service?.serviceId).toBe('asr-1');

    let settled = false;
    await h.step(async () => {
      h.api.handleTranscribe().then(() => {
        settled = true;
      });
      await settle();
    });

    expect(settled).toBe(true);
    expect(h.container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(doc.saveBaselineText).not.toHaveBeenCalled();
    expect(h.locks.acquire).not.toHaveBeenCalled();
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    await h.unmount();
  });
});

// The app's shell says how it went then, from the record (plaid-ui
// useAwayRuns).
describe('useMediaOperations: a transcription whose document is left', () => {
  it.each([
    ['ends', (answer) => answer.resolve({ segmentsAdded: 2 })],
    ['fails', (answer) => answer.reject(new Error('no model'))],
  ])('says nothing itself and keeps its record when it %s', async (_, settleRun) => {
    const answer = {};
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn((...args) => {
          args[6].onAccepted?.();
          return new Promise((resolve, reject) => Object.assign(answer, { resolve, reject }));
        }),
      },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', { body: '' });
    const h = await mountMedia({ doc, client });
    await h.step(() => h.api.handleTranscribe());
    const said = ['success', 'error', 'warning'].map((kind) => vi.spyOn(toast, kind));
    const { options } = h.locks.state.held;
    await h.unmount();
    options.onLeave();
    settleRun(answer);
    await settle();
    await settle();
    for (const say of said) expect(say).not.toHaveBeenCalled();
    for (const say of said) say.mockRestore();
    expect(doc.reload).not.toHaveBeenCalled();
    expect(readRunRecord('doc-1')).toMatchObject({ label: 'Transcribe' });
    clearRunRecord('doc-1');
  });

  it('names the channel on its record, and keeps none once it was said here', async () => {
    const answers = [];
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn((...args) => {
          args[6].onAccepted?.();
          return new Promise((resolve) => answers.push(resolve));
        }),
      },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', { body: '' });
    let loaded;
    doc.reload = vi.fn(() => new Promise((resolve) => (loaded = resolve)));
    const h = await mountMedia({ doc, client });
    await h.step(() =>
      h.api.handleTranscribe({
        channels: [{ channel: 0, speaker: 'Ana' }, { channel: 1 }],
      }),
    );
    expect(readRunRecord('doc-1')).toMatchObject({ part: 'Ana' });
    await h.step(() => answers[0]({ segmentsAdded: 2 }));
    expect(readRunRecord('doc-1')).toMatchObject({ part: 'Channel 2' });
    await h.step(() => answers[1]({ segmentsAdded: 1 }));
    // Its message is up and the transcript is loading: left now, no other
    // page has anything to say.
    expect(doc.reload).toHaveBeenCalled();
    expect(readRunRecord('doc-1')).toBe(null);
    await h.step(() => loaded());
    await h.unmount();
  });
});

// A study reads the audit log: a transcription, every write the service
// makes, is one service run naming the service.
describe('useMediaOperations: transcribing in the audit log', () => {
  it('is one service-run operation naming the service', async () => {
    const opts = [];
    const client = fakeClient({
      withOperation: async (_label, fn, o) => {
        opts.push(o);
        return fn();
      },
      messages: { discoverServices: vi.fn(async () => SERVICES) },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', { body: '' });
    const h = await mountMedia({ doc, client });
    expect(h.api.transcribeSpot.service?.serviceId).toBe('asr-1');
    await h.step(async () => {
      await h.api.handleTranscribe();
      await settle();
    });
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    expect(opts).toEqual([{ kind: 'service-run', ref: 'service:asr-1' }]);
    await h.unmount();
  });

  // The client holds one open operation, and an edit still saving holds one.
  // Opened then, the run's operation joined the edit's, and every write the
  // service made was recorded as that edit. The run waits for the edits made before it, then opens its own and
  // hands it to the service.
  it('waits for the edits made before it, so its operation is its own', async () => {
    const saved = deferred();
    const order = [];
    const client = fakeClient({
      withOperation: async (_label, fn) => {
        order.push('operation');
        return fn();
      },
      messages: { discoverServices: vi.fn(async () => SERVICES) },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      body: '',
      whenSaved: vi.fn(() => {
        order.push('saving');
        return saved.promise;
      }),
    });
    const h = await mountMedia({ doc, client });
    let done;
    await h.step(async () => {
      done = h.api.handleTranscribe();
      await settle();
    });
    expect(order).toEqual(['saving']);
    expect(client.messages.requestService).not.toHaveBeenCalled();
    await h.step(async () => {
      saved.resolve();
      await done;
      await settle();
    });
    expect(order).toEqual(['saving', 'operation']);
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    expect(client.messages.requestService.mock.calls[0][6]).toMatchObject({ noOperation: false });
    await h.unmount();
  });
});

describe('useMediaOperations: detecting speech', () => {
  it('refuses a second run rather than opening a progress row for one that never starts', async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        // A run the service has taken and is still working on.
        requestService: vi.fn((...args) => {
          args[6]?.onAccepted?.('req-1');
          return new Promise(() => {});
        }),
      },
    });
    const h = await mountMedia({ client });

    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    let first;
    await h.step(async () => {
      first = h.api.handleDetectSpeech();
      await settle();
    });
    // Started: the dialog closes, and the banner shows it.
    expect(await first).toBeNull();
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    expect(h.api.isProcessing).toBe(true);
    expect(h.runSlot.get()?.label).toBe('Detect speech');
    expect(h.api.vad.status).toBe('running');

    // Asked again while the first is still out. `requestService` refuses and
    // returns nothing, so the dialog used to open a run, see no result, and
    // close it again without a word: the first run's own progress row went
    // with it. Now the second does not start, and its dialog says why.
    let second;
    await h.step(async () => {
      second = h.api.handleDetectSpeech();
      await settle();
    });

    expect(await second).toBe('Another service run is in progress.');
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    expect(h.runSlot.get()?.label).toBe('Detect speech');
    expect(h.api.vad.status).toBe('running');
    await h.unmount();
    // Leaving the tab stops it, and takes it off the banner.
    expect(h.runSlot.get()).toBeNull();
  });

  // A service's proposals from a channel with no speaker carry their channel,
  // as the built-in's do, so they start with no speaker rather than following
  // the sticky one (H2-3-2).
  it("a service's per-channel proposals carry their channel", async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn(async (_p, _s, input) => ({
          segments:
            input.channel === 0 ? [{ timeBegin: 1, timeEnd: 3 }] : [{ timeBegin: 4, timeEnd: 6 }],
        })),
      },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      storedMetadata: { channelSpeakers: ['Ana', ''] },
    });
    const h = await mountMedia({ doc, client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleDetectSpeech({
        channels: [
          { channel: 0, speaker: 'Ana' },
          { channel: 1, speaker: '' },
        ],
      });
      await settle();
    });
    expect(
      h.api.vad.proposals.map((p) => [p.timeBegin, p.speaker ?? null, p.channel ?? null]),
    ).toEqual([
      [1, 'Ana', 0],
      [4, null, 1],
    ]);
    await h.unmount();
  });

  it("a service's proposals over the whole recording carry no channel", async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn(async () => ({
          segments: [{ timeBegin: 1, timeEnd: 3, channel: 1 }],
        })),
      },
    });
    const h = await mountMedia({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleDetectSpeech();
      await settle();
    });
    expect(h.api.vad.proposals).toHaveLength(1);
    expect(h.api.vad.proposals[0]).not.toHaveProperty('channel');
    await h.unmount();
  });
});

// A transcription service that needs or accepts segments is sent the
// proposals on screen, a channel's own for a run over that channel, and one that does not
// is sent none (transcribeRegions.js).
describe('useMediaOperations: transcribing inside the proposed segments', () => {
  const WITH_REGIONS = [
    {
      serviceId: 'asr-r',
      serviceName: 'Regional',
      online: true,
      extras: { tasks: ['transcribe'], writes: ['transcript'], accepts: ['segments'] },
    },
    SERVICES[1],
  ];
  // Detection proposes `found` (by channel when the input names one), and a
  // transcription reports nothing added.
  const serving = (services, found) =>
    fakeClient({
      messages: {
        discoverServices: vi.fn(async () => services),
        requestService: vi.fn(async (_p, serviceId, input) =>
          serviceId === 'det-1'
            ? { segments: found.filter((r) => (r.channel ?? null) === (input.channel ?? null)) }
            : { segmentsAdded: 0, segmentsSkipped: 0 },
        ),
      },
    });
  const transcriptions = (client) =>
    client.messages.requestService.mock.calls.filter((c) => c[1] !== 'det-1').map((c) => c[2]);
  const detect = async (h, channels) => {
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleDetectSpeech(channels ? { channels } : undefined);
      await settle();
    });
  };
  const transcribe = async (h, channels) => {
    await h.step(async () => {
      await h.api.handleTranscribe(channels ? { channels } : undefined);
      await settle();
    });
  };

  it('sends every proposal, with its times and speaker, to a service that takes them', async () => {
    const client = serving(WITH_REGIONS, [
      { timeBegin: 1, timeEnd: 3, speaker: 'Ana' },
      { timeBegin: 4, timeEnd: 6 },
    ]);
    const h = await mountMedia({ client });
    await detect(h);
    expect(h.api.transcribeSpot.service?.serviceId).toBe('asr-r');
    await transcribe(h);
    const [input] = transcriptions(client);
    expect(input.regions).toEqual([
      { timeBegin: 1, timeEnd: 3, speaker: 'Ana' },
      { timeBegin: 4, timeEnd: 6 },
    ]);
    await h.unmount();
  });

  it('sends none to a service that does not declare it', async () => {
    const client = serving(SERVICES, [{ timeBegin: 1, timeEnd: 3 }]);
    const h = await mountMedia({ client });
    await detect(h);
    await transcribe(h);
    const [input] = transcriptions(client);
    expect(input).not.toHaveProperty('regions');
    await h.unmount();
  });

  it('sends none when there are no proposals, so the whole recording is heard', async () => {
    const client = serving(WITH_REGIONS, []);
    const h = await mountMedia({ client });
    await transcribe(h);
    const [input] = transcriptions(client);
    expect(input).not.toHaveProperty('regions');
    await h.unmount();
  });

  // A run that fails partway may have written the proposals it had done, so
  // the document is read again. One still out there is not: it goes on.
  it('reads the document again after a failed run, and not after one still out', async () => {
    for (const [error, reloads] of [
      [new Error('2 of 5 segments were transcribed and written. boom'), 1],
      [Object.assign(new Error('timed out'), { pending: true }), 0],
    ]) {
      const client = fakeClient({
        messages: {
          discoverServices: vi.fn(async () => WITH_REGIONS),
          // The service took the request, then failed partway, or went quiet.
          requestService: vi.fn(async (...args) => {
            args[6]?.onAccepted?.('req-1');
            throw error;
          }),
        },
      });
      const h = await mountMedia({ client });
      await transcribe(h);
      expect(h.doc.reload).toHaveBeenCalledTimes(reloads);
      await h.unmount();
    }
  });

  // Detection as Transcribe's first step: one run, holding the document from
  // the start, its banner listing the two steps, and the service sent what
  // detection proposed. Detection's own success toast is not said.
  it("detects speech first when asked, on the run's own banner, and sends what it proposes", async () => {
    const found = [
      { timeBegin: 1, timeEnd: 3 },
      { timeBegin: 4, timeEnd: 6 },
    ];
    // Each request is taken by its service, as the server says.
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => WITH_REGIONS),
        requestService: vi.fn(async (...args) => {
          args[6]?.onAccepted?.(`req-${args[1]}`);
          return args[1] === 'det-1' ? { segments: found } : { segmentsAdded: 2 };
        }),
      },
    });
    const h = await mountMedia({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      expect(await h.api.handleTranscribe({ detectWith: h.api.detectSpot })).toBeNull();
      await settle();
    });
    const calls = client.messages.requestService.mock.calls.map((c) => c[1]);
    expect(calls).toEqual(['det-1', 'asr-r']);
    expect(transcriptions(client)[0].regions).toEqual([
      { timeBegin: 1, timeEnd: 3 },
      { timeBegin: 4, timeEnd: 6 },
    ]);
    const [lock] = h.locks.state.granted;
    expect(h.locks.acquire).toHaveBeenCalledTimes(1);
    expect(lock.options.steps).toEqual(['Detect speech', 'Transcribe']);
    expect(lock.step.mock.calls.map((c) => c[0])).toEqual([0, 1]);
    expect(lock.shown).toBe(true);
    expect(lock.release).toHaveBeenCalled();
    expect(notifySuccess).not.toHaveBeenCalledWith(expect.anything(), 'Speech detection complete');
    await h.unmount();
  });

  // A fake speaker identifier that names the speaker of each segment it is
  // handed: no such service ships, so the slot is tested with this one.
  const LABELLER = {
    serviceId: 'spk-1',
    serviceName: 'Labeller',
    online: true,
    extras: { tasks: ['detect-speech'], writes: ['speakers'], needs: ['segments'] },
  };
  const labelling = (found) =>
    fakeClient({
      messages: {
        discoverServices: vi.fn(async () => [...WITH_REGIONS, LABELLER]),
        requestService: vi.fn(async (...args) => {
          args[6]?.onAccepted?.(`req-${args[1]}`);
          if (args[1] === 'det-1') return { segments: found };
          if (args[1] === 'spk-1')
            return {
              segments: args[2].regions.map((r, i) => ({ ...r, speaker: i ? 'Ben' : 'Ana' })),
            };
          return { segmentsAdded: 2 };
        }),
      },
    });
  const handed = (client, id) =>
    client.messages.requestService.mock.calls.filter((c) => c[1] === id).map((c) => c[2]);
  const FOUND = [
    { timeBegin: 1, timeEnd: 3 },
    { timeBegin: 4, timeEnd: 6 },
  ];

  it('runs speaker identification between detection and transcription, each handed the last reply', async () => {
    const client = labelling(FOUND);
    const h = await mountMedia({ client });
    expect(h.api.speakersSpot.service?.serviceId).toBe('spk-1');
    // A speaker identifier is not a speech detection method.
    expect(h.api.detectSpot.options.map((o) => o.value)).not.toContain('service:spk-1');
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      expect(
        await h.api.handleTranscribe({
          detectWith: h.api.detectSpot,
          labelWith: h.api.speakersSpot,
        }),
      ).toBeNull();
      await settle();
    });
    const calls = client.messages.requestService.mock.calls.map((c) => c[1]);
    expect(calls).toEqual(['det-1', 'spk-1', 'asr-r']);
    expect(handed(client, 'spk-1')[0].regions).toEqual(FOUND);
    expect(transcriptions(client).at(-1).regions).toEqual([
      { timeBegin: 1, timeEnd: 3, speaker: 'Ana' },
      { timeBegin: 4, timeEnd: 6, speaker: 'Ben' },
    ]);
    const [lock] = h.locks.state.granted;
    expect(lock.options.steps).toEqual(['Detect speech', 'Identify speakers', 'Transcribe']);
    expect(lock.step.mock.calls.map((c) => c[0])).toEqual([0, 1, 2]);
    expect(lock.release).toHaveBeenCalled();
    await h.unmount();
  });

  it('without transcription, identifies the speakers of what detection found, and proposes them', async () => {
    const client = labelling(FOUND);
    const h = await mountMedia({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleFindSpeech({
        detectWith: h.api.detectSpot,
        labelWith: h.api.speakersSpot,
      });
      await settle();
    });
    await h.step(async () => {
      await settle();
    });
    expect(client.messages.requestService.mock.calls.map((c) => c[1])).toEqual(['det-1', 'spk-1']);
    expect(h.api.vad.proposals.map((p) => p.speaker)).toEqual(['Ana', 'Ben']);
    expect(h.api.vad.madeBy?.name).toBe('Labeller');
    await h.unmount();
  });

  // The identification step answers `answer` (a result, or a thrown error).
  const answering = (answer) =>
    fakeClient({
      messages: {
        discoverServices: vi.fn(async () => [...WITH_REGIONS, LABELLER]),
        requestService: vi.fn(async (...args) => {
          args[6]?.onAccepted?.(`req-${args[1]}`);
          if (args[1] === 'det-1') return { segments: FOUND };
          if (args[1] === 'spk-1') {
            if (answer instanceof Error) throw answer;
            return answer;
          }
          return { segmentsAdded: 2 };
        }),
      },
    });
  // Answering nothing, it hands on what it was handed, and the run goes on.
  it('a speaker step that replies with no segments changes no proposal, and the run transcribes what it was handed', async () => {
    const client = answering({ segments: [] });
    const h = await mountMedia({ client });
    await detect(h);
    const before = h.api.vad.proposals.map((p) => [p.timeBegin, p.timeEnd, p.speaker]);
    await h.step(async () => {
      await h.api.handleTranscribe({ labelWith: h.api.speakersSpot });
      await settle();
    });
    await h.step(async () => {
      await settle();
    });
    expect(client.messages.requestService.mock.calls.map((c) => c[1])).toEqual([
      'det-1',
      'spk-1',
      'asr-r',
    ]);
    expect(transcriptions(client).at(-1).regions).toEqual(FOUND);
    expect(h.api.vad.proposals.map((p) => [p.timeBegin, p.timeEnd, p.speaker])).toEqual(before);
    const [lock] = h.locks.state.granted;
    expect(lock.release).toHaveBeenCalled();
    await h.unmount();
  });

  for (const [what, answer] of [
    ['fails', new Error('boom')],
    ['is stopped', { stopped: true }],
  ]) {
    it(`a speaker step that ${what} changes no proposal, and nothing is transcribed`, async () => {
      const client = answering(answer);
      const h = await mountMedia({ client });
      await detect(h);
      const before = h.api.vad.proposals.map((p) => [p.timeBegin, p.timeEnd, p.speaker]);
      expect(before).toHaveLength(2);
      await h.step(async () => {
        await h.api.handleTranscribe({ labelWith: h.api.speakersSpot });
        await settle();
      });
      await h.step(async () => {
        await settle();
      });
      expect(client.messages.requestService.mock.calls.map((c) => c[1])).toEqual([
        'det-1',
        'spk-1',
      ]);
      expect(h.api.vad.proposals.map((p) => [p.timeBegin, p.timeEnd, p.speaker])).toEqual(before);
      const [lock] = h.locks.state.granted;
      expect(lock.release).toHaveBeenCalled();
      await h.unmount();
    });
  }

  it('an empty reply on its own changes nothing, and says so', async () => {
    const client = answering({ segments: [] });
    const h = await mountMedia({ client });
    await detect(h);
    await h.step(async () => {
      await h.api.handleFindSpeech({ labelWith: h.api.speakersSpot });
      await settle();
    });
    expect(h.api.vad.proposals).toHaveLength(2);
    expect(notifyInfo).toHaveBeenCalledWith(
      'No speakers were identified. The proposals on the document are unchanged.',
      'Identify speakers',
    );
    await h.unmount();
  });

  // Speech on Ana's channel only.
  const ANA_ONLY = (over) => {
    const client = labelling([]);
    client.messages.discoverServices = vi.fn(async () => [
      { ...WITH_REGIONS[0], extras: { ...WITH_REGIONS[0].extras, ...over } },
      SERVICES[1],
    ]);
    client.messages.requestService = vi.fn(async (...args) => {
      args[6]?.onAccepted?.(`req-${args[1]}`);
      if (args[1] !== 'det-1') return { segmentsAdded: 1 };
      return { segments: args[2].channel === 0 ? FOUND : [] };
    });
    return client;
  };
  const BOTH = [
    { channel: 0, speaker: 'Ana' },
    { channel: 1, speaker: 'Ben' },
  ];

  it('a channel speech was looked for on, with none found, is not transcribed whole', async () => {
    const client = ANA_ONLY({});
    const h = await mountMedia({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleTranscribe({ channels: BOTH, detectWith: h.api.detectSpot });
      await settle();
    });
    expect(handed(client, 'asr-r').map((input) => input.channel)).toEqual([0]);
    // Without detection it is: the proposals say nothing of it.
    await transcribe(h, BOTH);
    const asked = handed(client, 'asr-r').slice(1);
    expect(asked.map((input) => input.channel)).toEqual([0, 1]);
    expect(asked[1]).not.toHaveProperty('regions');
    await h.unmount();
  });

  it('a service that hears only inside segments is not asked about a channel with none', async () => {
    const client = ANA_ONLY({ needs: ['segments'], accepts: [] });
    const h = await mountMedia({ client });
    await detect(h, BOTH);
    await transcribe(h, BOTH);
    expect(handed(client, 'asr-r').map((input) => input.channel)).toEqual([0]);
    let said;
    await h.step(async () => {
      said = await h.api.handleTranscribe({ channels: [BOTH[1]] });
      await settle();
    });
    expect(said).toBe('The channels chosen have no proposed segments.');
    expect(handed(client, 'asr-r')).toHaveLength(1);
    await h.unmount();
  });

  it("a channel's new speaker is on the proposals of that channel too", async () => {
    const client = ANA_ONLY({});
    client.messages.requestService = vi.fn(async (...args) => ({
      segments: args[2].channel === 0 ? FOUND : [{ timeBegin: 2, timeEnd: 5, speaker: 'Zoe' }],
    }));
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      storedMetadata: { channelSpeakers: ['Ana', 'Ben'] },
    });
    const h = await mountMedia({ client, doc });
    await detect(h, BOTH);
    const speakers = () => h.api.vad.proposals.map((p) => [p.timeBegin, p.channel, p.speaker]);
    expect(speakers()).toEqual([
      [1, 0, 'Ana'],
      [2, 1, 'Zoe'],
      [4, 0, 'Ana'],
    ]);
    await h.step(() => h.api.setChannelSpeaker(0, 'Anna'));
    expect(speakers()).toEqual([
      [1, 0, 'Anna'],
      [2, 1, 'Zoe'],
      [4, 0, 'Anna'],
    ]);
    await h.unmount();
  });

  it("a channel's new speaker does not bring back the proposals its segments were made from", async () => {
    const client = ANA_ONLY({});
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      storedMetadata: { channelSpeakers: ['Ana', 'Ben'] },
      // Made from the first of the proposals found.
      alignmentTokens: [
        { id: 's1', begin: 0, end: 3, metadata: { timeBegin: 1, timeEnd: 3, speaker: 'Ana' } },
      ],
    });
    const h = await mountMedia({ client, doc });
    await detect(h, BOTH);
    const shown = () => h.api.vad.proposals.map((p) => [p.timeBegin, p.speaker]);
    expect(shown()).toEqual([[4, 'Ana']]);
    await h.step(() => h.api.setChannelSpeaker(0, 'Anna'));
    expect(shown()).toEqual([[4, 'Anna']]);
    await h.unmount();
  });

  it('is not asked about a channel it has no proposals for, nor at all with none', async () => {
    const client = labelling(FOUND);
    const h = await mountMedia({ client });
    await detect(h);
    let said;
    await h.step(async () => {
      said = await h.api.handleFindSpeech({
        labelWith: h.api.speakersSpot,
        channels: [{ channel: 0, speaker: 'Ana' }],
      });
      await settle();
    });
    expect(said).toBe('The channels chosen have no proposed segments.');
    expect(handed(client, 'spk-1')).toEqual([]);
    expect(h.api.vad.proposals).toHaveLength(2);
    await h.unmount();
  });

  it('identifies the speakers of the proposals on the document alone', async () => {
    const client = labelling(FOUND);
    const h = await mountMedia({ client });
    await detect(h);
    await h.step(async () => {
      await h.api.handleFindSpeech({ labelWith: h.api.speakersSpot });
      await settle();
    });
    expect(handed(client, 'spk-1')[0].regions).toEqual(FOUND);
    expect(h.api.vad.proposals.map((p) => p.speaker)).toEqual(['Ana', 'Ben']);
    await h.unmount();
  });

  it('ends the run with nothing sent when detection first proposes nothing, and says so', async () => {
    const client = serving(WITH_REGIONS, []);
    const h = await mountMedia({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleTranscribe({ detectWith: h.api.detectSpot });
      await settle();
    });
    expect(transcriptions(client)).toEqual([]);
    expect(notifyWarning).toHaveBeenCalledWith('No speech found', 'Speech detection');
    expect(h.locks.state.held).toBeNull();
    await h.unmount();
  });

  // A detection service that has taken the request and does not answer the
  // stop: Stop still ends the run and hands the document back at once.
  it('lets the document go on Stop while a detection service has not answered', async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => WITH_REGIONS),
        requestService: vi.fn((...args) => {
          args[6]?.onAccepted?.(`req-${args[1]}`);
          return new Promise(() => {});
        }),
      },
    });
    const h = await mountMedia({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      expect(await h.api.handleTranscribe({ detectWith: h.api.detectSpot })).toBeNull();
      await settle();
    });
    const lock = h.locks.state.held;
    expect(lock.shown).toBe(true);
    await h.step(async () => {
      await lock.options.onCancel();
      await settle();
    });
    expect(h.locks.state.held).toBeNull();
    expect(transcriptions(client)).toEqual([]);
    await h.unmount();
  });

  // Kept after the usual delay, the proposals would be written while the
  // service holds the document, and move its version under the service.
  it('keeps what detection first proposed on the document before the service is asked', async () => {
    const client = fakeClient({
      documents: { mediaLink },
      messages: {
        discoverServices: vi.fn(async () => WITH_REGIONS),
        requestService: vi.fn(async (...args) => {
          args[6]?.onAccepted?.(`req-${args[1]}`);
          return args[1] === 'det-1'
            ? { segments: [{ timeBegin: 1, timeEnd: 3 }] }
            : { segmentsAdded: 0 };
        }),
      },
    });
    const h = await mountMedia({ client });
    await loadRecording(h, fakeMediaElement([]));
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
      await settle();
    });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleTranscribe({ detectWith: h.api.detectSpot });
      await settle();
    });
    const keep = h.doc.setMetadataKeys.mock.calls.findIndex((c) => c[0]?.speechDetection);
    expect(keep).toBeGreaterThanOrEqual(0);
    expect(h.doc.setMetadataKeys.mock.calls[keep][0].speechDetection.regions).toEqual([1, 3]);
    const asked = client.messages.requestService.mock.calls.findIndex((c) => c[1] === 'asr-r');
    expect(h.doc.setMetadataKeys.mock.invocationCallOrder[keep]).toBeLessThan(
      client.messages.requestService.mock.invocationCallOrder[asked],
    );
    await h.unmount();
  });

  // Detection first on a document whose segments cover all it found: the run
  // ends, and says there is nothing to transcribe, not "No proposals left".
  it('says there is nothing left to transcribe when segments cover what detection first found', async () => {
    const client = serving(WITH_REGIONS, [{ timeBegin: 1, timeEnd: 3 }]);
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      alignmentTokens: [{ id: 's1', begin: 0, end: 3, metadata: { timeBegin: 0.5, timeEnd: 3.5 } }],
    });
    const h = await mountMedia({ client, doc });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      await h.api.handleTranscribe({ detectWith: h.api.detectSpot });
      await settle();
    });
    expect(transcriptions(client)).toEqual([]);
    expect(notifyWarning).toHaveBeenCalledWith(
      'Nothing left to transcribe. Every stretch speech detection found has a segment.',
      'Transcribe',
    );
    expect(notifyWarning).not.toHaveBeenCalledWith('No proposals left', expect.anything());
    expect(h.locks.state.held).toBeNull();
    await h.unmount();
  });

  it("sends each channel's run that channel's proposals, and none to a channel without", async () => {
    const client = serving(WITH_REGIONS, [
      { timeBegin: 1, timeEnd: 3, channel: 0 },
      { timeBegin: 2, timeEnd: 4, channel: 0 },
    ]);
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      storedMetadata: { channelSpeakers: ['Ana', 'Ben'] },
    });
    const h = await mountMedia({ doc, client });
    const channels = [
      { channel: 0, speaker: 'Ana' },
      { channel: 1, speaker: 'Ben' },
    ];
    await detect(h, channels);
    await transcribe(h, channels);
    const [ana, ben] = transcriptions(client);
    expect(ana).toMatchObject({ channel: 0, speaker: 'Ana' });
    expect(ana.regions).toEqual([
      { timeBegin: 1, timeEnd: 3, speaker: 'Ana' },
      { timeBegin: 2, timeEnd: 4, speaker: 'Ana' },
    ]);
    expect(ben).toMatchObject({ channel: 1, speaker: 'Ben' });
    expect(ben).not.toHaveProperty('regions');
    await h.unmount();
  });
});

// The recording is fetched whole and handed to the element after the tab
// opens, and the transcript rows draw before it arrives. A seek or a play made
// on an element with no file yet is lost: the playhead is put back to 0 when
// the file lands, and a pending play is aborted. The transport buttons wait
// for the file (MediaPlayer). The keys, a row's play and a row's play on entry
// go through here, and wait the same way.
describe('useMediaOperations: playing before the recording has loaded', () => {
  const arrive = async (h, name) => {
    await h.step(async () => {
      links[links.length - 1].resolve(link(name));
      await settle();
      await settle();
    });
  };

  const tryEverything = async (h) => {
    await h.step(() => h.api.playRange({ start: 1, end: 2 }));
    await h.step(() => h.api.playRangeFromHere({ start: 3, end: 4 }));
    await h.step(() => h.api.togglePlayback());
    await h.step(() => h.api.seekBy(1));
    await h.step(() => h.api.setSelection({ start: 5, end: 6 }));
    await h.step(async () => {
      press({ code: 'Space', key: ' ' });
      press({ code: 'Space', key: ' ', shiftKey: true });
      press({ code: 'ArrowRight', key: 'ArrowRight', shiftKey: true });
      await settle();
    });
  };

  const untouched = (h, el) => ({
    ready: h.api.mediaReady,
    at: el.currentTime,
    plays: el.play.mock.calls.length,
    shown: h.api.clock.get(),
    range: h.api.playingSelection,
  });
  const UNTOUCHED = { ready: false, at: 0, plays: 0, shown: 0, range: null };

  it('moves and plays nothing until the element has the file, then plays', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await h.step(() => h.api.setMediaElement(el));

    // The link is still on its way.
    await tryEverything(h);
    expect(untouched(h, el)).toEqual(UNTOUCHED);

    // Handed to the element, which has not read it yet.
    await arrive(h, 'a');
    expect(h.api.authenticatedMediaUrl).toBe('link:a');
    await tryEverything(h);
    expect(untouched(h, el)).toEqual(UNTOUCHED);

    // The element has read it.
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    expect(h.api.mediaReady).toBe(true);
    await h.step(() => h.api.playRange({ start: 1, end: 2 }));
    expect(el.currentTime).toBe(1);
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(h.api.playingSelection).toEqual({ start: 1, end: 2 });
    await h.step(() => h.api.seekBy(1));
    expect(el.currentTime).toBe(2);
    await h.unmount();
  });

  it("the timeline's play button pauses the selection, then plays on from where it stopped", async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await h.step(() => h.api.setMediaElement(el));
    await arrive(h, 'a');
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    await h.step(() => h.api.setSelection({ start: 5, end: 9 }));

    await h.step(() => h.api.handlePlaySelection());
    expect(el.currentTime).toBe(5);
    expect(el.play).toHaveBeenCalledTimes(1);
    // The element plays, and says so.
    el.paused = false;
    await h.step(() => h.api.handlePlayingChange(true));

    await h.step(() => h.api.handlePlaySelection());
    expect(el.pause).toHaveBeenCalledTimes(1);
    el.paused = true;
    await h.step(() => h.api.handlePlayingChange(false));

    el.currentTime = 7;
    await h.step(() => h.api.handlePlaySelection());
    expect(el.currentTime).toBe(7);
    expect(el.play).toHaveBeenCalledTimes(2);
    await h.unmount();
  });

  it('waits again while a new recording loads in place of the old one', async () => {
    const h = await mountMedia();
    const el = fakeMediaElement([]);
    await h.step(() => h.api.setMediaElement(el));
    await arrive(h, 'a');
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    expect(h.api.mediaReady).toBe(true);

    await h.setInputs({ doc: withMedia('/api/v1/documents/doc-1/media?v=b') });
    expect(h.api.mediaReady).toBe(false);
    await arrive(h, 'b');
    // The old file's metadata, reported late, is not the new file's.
    await h.step(() => h.api.handleMediaLoaded('link:a'));
    await tryEverything(h);
    expect(untouched(h, el)).toEqual(UNTOUCHED);

    await h.step(() => h.api.handleMediaLoaded('link:b'));
    expect(h.api.mediaReady).toBe(true);
    await h.unmount();
  });
});

// Stop is offered from the moment the run starts (on the banner), and its
// first phase has no request for Stop to cancel: the wait for the
// edits made before the run. A Stop pressed there used to do nothing, and the
// run went on to ask the service.
describe('useMediaOperations: stopping a transcription before the service is asked', () => {
  it('from the banner while earlier edits save, it ends and writes nothing', async () => {
    const saved = deferred();
    const operations = [];
    const client = fakeClient({
      withOperation: async (label, fn) => {
        operations.push(label);
        return fn();
      },
      messages: { discoverServices: vi.fn(async () => SERVICES) },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      body: '',
      whenSaved: vi.fn(() => saved.promise),
    });
    const h = await mountMedia({ doc, client });
    let settled = false;
    await h.step(async () => {
      h.api.handleTranscribe().then(() => {
        settled = true;
      });
      await settle();
    });
    expect(h.locks.state.held?.label).toBe('Transcribe');

    await h.step(async () => {
      await h.locks.state.held.options.onCancel();
      await settle();
      await settle();
    });
    expect(settled).toBe(true);
    expect(h.locks.state.held).toBeNull();
    expect(operations).toEqual([]);
    expect(client.messages.requestService).not.toHaveBeenCalled();
    expect(doc.reload).not.toHaveBeenCalled();
    expect(notifyInfo).toHaveBeenCalledWith('Stopped. The transcript is unchanged.', 'Transcribe');

    // The edits landing later start nothing.
    await h.step(async () => {
      saved.resolve();
      await settle();
    });
    expect(client.messages.requestService).not.toHaveBeenCalled();
    await h.unmount();
  });

  // N2-SERVICES-1: the run used to ask "Replace existing transcript?" and
  // clear the whole text before asking the service, so every word, gloss
  // and translation went, and a failed run left the document empty.
  it('on a document with text, asks nothing and clears nothing: the service writes into it', async () => {
    const client = fakeClient({
      messages: { discoverServices: vi.fn(async () => SERVICES) },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      body: 'an existing transcript',
      saveBaselineText: vi.fn(async () => true),
    });
    const h = await mountMedia({ doc, client });
    await h.step(async () => {
      await h.api.handleTranscribe();
      await settle();
    });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(doc.saveBaselineText).not.toHaveBeenCalled();
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    await h.unmount();
  });
});

// Someone else deletes or replaces the recording while this page plays it.
// The page learns it when it reads the document again (its next write is
// refused as changed elsewhere, since the recording's change moved the
// document's version), and says so.
describe('useMediaOperations: the recording changed elsewhere', () => {
  const A = '/api/v1/documents/doc-1/media?v=1-4';
  const B = '/api/v1/documents/doc-1/media?v=2-4';

  it('says a recording deleted elsewhere is gone', async () => {
    const h = await mountMedia({ doc: withMedia(A) });
    await h.setInputs({ doc: withMedia(null) });
    expect(notifyWarning).toHaveBeenCalledWith('Deleted elsewhere.', 'Recording deleted');
    await h.unmount();
  });

  it('says a recording replaced elsewhere was replaced', async () => {
    const h = await mountMedia({ doc: withMedia(A) });
    await h.setInputs({ doc: withMedia(B) });
    expect(notifyWarning).toHaveBeenCalledWith('Replaced elsewhere.', 'Recording replaced');
    await h.unmount();
  });

  it('says nothing of a recording that appears, or of another document', async () => {
    const h = await mountMedia({ doc: withMedia(null) });
    await h.setInputs({ doc: withMedia(A) });
    await h.setInputs({ doc: withMedia(null, { document: { id: 'doc-2' } }) });
    expect(notifyWarning).not.toHaveBeenCalled();
    await h.unmount();
  });

  it("says nothing of this page's own delete", async () => {
    const deleting = deferred();
    const doc = withMedia(A, { deleteMedia: vi.fn(() => deleting.promise) });
    const h = await mountMedia({ doc });
    let done;
    await h.step(async () => {
      done = h.api.handleDeleteMedia();
      await settle();
    });
    const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].find(
      (b) => b.textContent === 'Delete',
    );
    await h.step(async () => {
      confirm.click();
      await settle();
    });
    expect(doc.deleteMedia).toHaveBeenCalled();
    // The delete shows at once, before the server answers.
    await h.setInputs({ doc: withMedia(null, { deleteMedia: doc.deleteMedia }) });
    await h.step(async () => {
      deleting.resolve(true);
      await done;
    });
    expect(notifyWarning).not.toHaveBeenCalled();
    await h.unmount();
  });
});

// Split and merge from the timeline's card and the keys outside a text box:
// the segment is the selected one or the one playback is in, the time is the
// recording's own clock, and a question comes only when something would go.
describe('useMediaOperations: split and merge', () => {
  const SEGMENTS = [
    { id: 's1', begin: 0, end: 9, metadata: { timeBegin: 0, timeEnd: 4, speaker: 'Tom' } },
    { id: 's2', begin: 10, end: 14, metadata: { timeBegin: 4, timeEnd: 6, speaker: 'Ana' } },
  ];
  const NO_LOSS = { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } };
  const mountWith = async (over) => {
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      alignmentTokens: SEGMENTS,
      segmentSplitPlan: vi.fn((id) => ({ segment: SEGMENTS[0], at: 5, loss: NO_LOSS, id })),
      splitSegment: vi.fn(async () => true),
      segmentMergePlan: vi.fn(() => ({
        next: SEGMENTS[1],
        speaker: 'Tom',
        times: { timeBegin: 0, timeEnd: 6 },
        loss: { speaker: null, keys: [] },
      })),
      mergeSegment: vi.fn(async () => true),
      ...over,
    });
    const h = await mountMedia({ doc });
    const el = fakeMediaElement([], { currentTime: 2.5 });
    await loadRecording(h, el);
    return Object.assign(h, { el });
  };
  const dialog = () => document.querySelector('[role="alertdialog"]');
  const answer = async (h, label) => {
    const button = [...dialog().querySelectorAll('button')].find((b) => b.textContent === label);
    await h.step(async () => {
      button.click();
      await settle();
    });
  };

  it('Alt+Enter splits the segment playback is in at the clock, asking nothing, and selects the left half', async () => {
    const h = await mountWith();
    await h.step(async () => {
      press({ key: 'Enter', code: 'Enter', altKey: true });
      await settle();
    });
    expect(dialog()).toBeNull();
    expect(h.doc.segmentSplitPlan).toHaveBeenCalledWith('s1', { time: 2.5, at: null });
    expect(h.doc.splitSegment).toHaveBeenCalledWith('s1', { time: 2.5, at: 5 });
    expect(h.api.selection).toMatchObject({ kind: 'segment', id: 's1' });
    await h.unmount();
  });

  it('a split of the segment playing moves its stop to the split', async () => {
    const h = await mountWith();
    await h.step(() => h.api.playRangeFromHere({ start: 0, end: 4 }));
    h.el.paused = false;
    expect(h.api.playingSelection).toEqual({ start: 0, end: 4 });
    await h.step(async () => {
      await h.api.handleSplitSegment('s1');
    });
    expect(h.api.playingSelection).toEqual({ start: 0, end: 2.5 });
    await h.unmount();
  });

  // Paused at the split, the left half would end where playback rests, and the
  // next play stopped at once: the Play button flipped and nothing was heard.
  it('a split at playback of a segment paused partway lets its stretch go', async () => {
    const h = await mountWith();
    await h.step(() => h.api.playRangeFromHere({ start: 0, end: 4 }));
    expect(h.el.paused).toBe(true);
    await h.step(async () => {
      await h.api.handleSplitSegment('s1');
    });
    expect(h.api.playingSelection).toBeNull();
    await h.unmount();
  });

  it('a caret in the row says where the text is cut', async () => {
    const h = await mountWith();
    await h.step(async () => {
      await h.api.handleSplitSegment('s1', { offset: 4 });
    });
    expect(h.doc.segmentSplitPlan).toHaveBeenCalledWith('s1', { time: 2.5, at: 4 });
    await h.unmount();
  });

  // B1: with the caret at the end of the text the plan cuts no words, and the
  // split, given the plan's empty cut, planned again from no caret and cut the
  // words in proportion to the time.
  it('a caret at the end of the text reaches the split, so no word is cut', async () => {
    const h = await mountWith({
      segmentSplitPlan: vi.fn(() => ({ segment: SEGMENTS[0], at: null, loss: NO_LOSS })),
    });
    await h.step(async () => {
      await h.api.handleSplitSegment('s1', { offset: 9 });
    });
    expect(h.doc.splitSegment).toHaveBeenCalledWith('s1', { time: 2.5, at: 9 });
    await h.unmount();
  });

  it('asks before a split that deletes annotations, and splits nothing on Cancel', async () => {
    const h = await mountWith({
      segmentSplitPlan: vi.fn(() => ({
        segment: SEGMENTS[0],
        at: 5,
        loss: { ...NO_LOSS, annotations: 2 },
      })),
    });
    let done;
    await h.step(async () => {
      done = h.api.handleSplitSegment();
      await settle();
    });
    expect(dialog().textContent).toContain('Deletes 2 annotations that cross the split.');
    await answer(h, 'Cancel');
    expect(await done).toBe(false);
    expect(h.doc.splitSegment).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('merges the selected segment with the next, asking when its speaker would go', async () => {
    const h = await mountWith({
      segmentMergePlan: vi.fn(() => ({
        next: SEGMENTS[1],
        speaker: 'Tom',
        times: { timeBegin: 0, timeEnd: 6 },
        loss: { speaker: 'Ana', keys: [] },
      })),
    });
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    await h.step(async () => {
      press({ key: 'm', code: 'KeyM', altKey: true });
      await settle();
    });
    expect(h.doc.segmentMergePlan).toHaveBeenCalledWith('s1', { nextId: 's2' });
    expect(dialog().textContent).toContain("Removes speaker Ana. The merged segment is Tom's.");
    await answer(h, 'Merge');
    expect(h.doc.mergeSegment).toHaveBeenCalledWith('s1', { nextId: 's2' });
    expect(h.api.selection).toMatchObject({ kind: 'segment', id: 's1' });
    await h.unmount();
  });

  it('Alt+Enter and Alt+M work while a transport button has focus, and not in a dialog', async () => {
    const h = await mountWith();
    // One of the tab's own buttons.
    const tab = document.createElement('div');
    tab.setAttribute('data-media-keys', '');
    const button = document.createElement('button');
    button.textContent = 'Skip forward 5 seconds';
    tab.appendChild(button);
    document.body.appendChild(tab);
    const pressOn = (target, init) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      );
    await h.step(async () => {
      pressOn(button, { key: 'Enter', code: 'Enter', altKey: true });
      await settle();
    });
    expect(h.doc.splitSegment).toHaveBeenCalledWith('s1', { time: 2.5, at: 5 });
    await h.step(async () => {
      pressOn(button, { key: 'm', code: 'KeyM', altKey: true });
      await settle();
    });
    expect(h.doc.mergeSegment).toHaveBeenCalledTimes(1);
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    const inDialog = document.createElement('button');
    box.appendChild(inDialog);
    document.body.appendChild(box);
    await h.step(async () => {
      pressOn(inDialog, { key: 'Enter', code: 'Enter', altKey: true });
      await settle();
    });
    expect(h.doc.splitSegment).toHaveBeenCalledTimes(1);
    tab.remove();
    box.remove();
    await h.unmount();
  });

  it('says playback is in two segments when it is in cross-talk and none is selected', async () => {
    notifyError.mockClear();
    const crossTalk = [
      SEGMENTS[0],
      { id: 's3', begin: 10, end: 14, metadata: { timeBegin: 2, timeEnd: 6, speaker: 'Ana' } },
    ];
    const h = await mountWith({ alignmentTokens: crossTalk });
    await h.step(async () => {
      press({ key: 'Enter', code: 'Enter', altKey: true });
      await settle();
    });
    expect(h.doc.splitSegment).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith(
      'Playback is in two segments. Select one.',
      'Not split',
    );
    await h.unmount();
  });

  it('says why when a merge is refused, and writes nothing', async () => {
    const h = await mountWith({
      segmentMergePlan: vi.fn(() => ({ error: 'This is the last segment.' })),
    });
    let ok;
    await h.step(async () => {
      ok = await h.api.handleMergeSegment('s2');
    });
    expect(ok).toBe(false);
    expect(dialog()).toBeNull();
    expect(h.doc.mergeSegment).not.toHaveBeenCalled();
    await h.unmount();
  });
});

// A click on a segment's or a proposal's block selects it and leaves the
// caret where it was. S, M and Shift+M act on the selected one from outside a
// text box, Enter goes into its row, and Space plays even on a button.
describe('useMediaOperations: the selected segment', () => {
  const SEGMENTS = [
    { id: 's1', begin: 0, end: 9, metadata: { timeBegin: 0, timeEnd: 4, speaker: 'Tom' } },
    { id: 's2', begin: 10, end: 14, metadata: { timeBegin: 4, timeEnd: 6, speaker: 'Tom' } },
  ];
  const NO_LOSS = { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } };
  const mountWith = async (over = {}) => {
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      alignmentTokens: SEGMENTS,
      segmentSplitPlan: vi.fn(() => ({ segment: SEGMENTS[0], at: 5, loss: NO_LOSS })),
      splitSegment: vi.fn(async () => true),
      segmentMergePlan: vi.fn(() => ({
        next: SEGMENTS[1],
        speaker: 'Tom',
        times: { timeBegin: 0, timeEnd: 6 },
        loss: { speaker: null, keys: [] },
      })),
      mergeSegment: vi.fn(async () => true),
      ...over,
    });
    const h = await mountMedia({ doc });
    const el = fakeMediaElement([], { currentTime: 2.5 });
    await loadRecording(h, el);
    return Object.assign(h, { el });
  };

  it('a click on a block selects it and moves playback there, the caret staying put', async () => {
    const h = await mountWith();
    await h.step(() => h.api.selectBlock('s2', 5.2));
    expect(h.api.selection).toEqual({ start: 4, end: 6, kind: 'segment', id: 's2' });
    expect(h.el.currentTime).toBe(5.2);
    expect(h.el.play).not.toHaveBeenCalled();
    expect(h.api.segmentFocusRequest).toBeNull();
    await h.unmount();
  });

  // ASTRA F1: two speakers over the same times. The block picked is the one
  // selected, so Alt+Delete deletes it and not the other.
  it('selects the block picked among two at the same times, and Alt+Delete takes that one', async () => {
    const ana = {
      id: 'ana',
      begin: 0,
      end: 3,
      metadata: { timeBegin: 10, timeEnd: 12, speaker: 'Ana' },
    };
    const bo = {
      id: 'bo',
      begin: 4,
      end: 6,
      metadata: { timeBegin: 10, timeEnd: 12, speaker: 'Bo' },
    };
    const h = await mountWith({ alignmentTokens: [ana, bo] });
    const removed = vi.fn(() => true);
    await h.step(() => h.api.setRemoveRow(removed));
    await h.step(() => h.api.selectBlock('bo', 11));
    expect(h.api.selection).toEqual({ start: 10, end: 12, kind: 'segment', id: 'bo' });
    await h.step(() => press({ key: 'Delete', code: 'Delete', altKey: true }));
    expect(removed).toHaveBeenCalledWith('bo', { focus: true });
    await h.unmount();
  });

  it('a segment paused partway and merged into the one before it plays on from the pause', async () => {
    const h = await mountWith();
    await h.step(() => h.api.playRangeFromHere({ start: 4, end: 6, id: 's2' }));
    h.el.currentTime = 5;
    await h.step(() => h.api.handleMergePrevious('s2'));
    expect(h.doc.mergeSegment).toHaveBeenCalledWith('s1', { nextId: 's2' });
    await h.step(() => h.api.playRangeFromHere({ start: 0, end: 6, id: 's1' }));
    expect(h.el.currentTime).toBe(5);
    await h.unmount();
  });

  it('with Play segment on entry, a click plays the block from its start', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setAutoPlayOnFocus(true));
    await h.step(() => h.api.selectBlock('s2', 5.2));
    expect(h.el.currentTime).toBe(4);
    expect(h.el.play).toHaveBeenCalled();
    expect(h.api.playingSelection).toEqual({ start: 4, end: 6, id: 's2' });
    await h.unmount();
  });

  it('S splits the selected segment at playback', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    await h.step(async () => {
      press({ key: 's', code: 'KeyS' });
      await settle();
    });
    expect(h.doc.splitSegment).toHaveBeenCalledWith('s1', { time: 2.5, at: 5 });
    await h.unmount();
  });

  it('M merges the selected segment with the next, Shift+M with the previous', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    await h.step(async () => {
      press({ key: 'm', code: 'KeyM' });
      await settle();
    });
    expect(h.doc.mergeSegment).toHaveBeenLastCalledWith('s1', { nextId: 's2' });
    await h.step(() => h.api.setSelection({ start: 4, end: 6, kind: 'segment', id: 's2' }));
    await h.step(async () => {
      press({ key: 'M', code: 'KeyM', shiftKey: true });
      await settle();
    });
    expect(h.doc.mergeSegment).toHaveBeenCalledTimes(2);
    expect(h.doc.mergeSegment).toHaveBeenLastCalledWith('s1', { nextId: 's2' });
    await h.unmount();
  });

  it('Shift+M on the first segment says so and merges nothing', async () => {
    notifyError.mockClear();
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    await h.step(async () => {
      press({ key: 'M', code: 'KeyM', shiftKey: true });
      await settle();
    });
    expect(h.doc.mergeSegment).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith('This is the first segment.', 'Not merged');
    await h.unmount();
  });

  it('S and M do nothing with no segment selected, or a stretch, or in a text box', async () => {
    const h = await mountWith();
    await h.step(async () => {
      press({ key: 's', code: 'KeyS' });
      await settle();
    });
    await h.step(() => h.api.setSelection({ start: 1, end: 3, free: true }));
    await h.step(async () => {
      press({ key: 'm', code: 'KeyM' });
      await settle();
    });
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    const box = document.createElement('textarea');
    document.body.appendChild(box);
    await h.step(async () => {
      box.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true, cancelable: true }),
      );
      await settle();
    });
    box.remove();
    expect(h.doc.splitSegment).not.toHaveBeenCalled();
    expect(h.doc.mergeSegment).not.toHaveBeenCalled();
    await h.unmount();
  });

  // REV M2: a selected block was split by S typed on a link in the app's
  // header, and merged by M on a button in the assistant's panel.
  it('S, M, Shift+M and Enter do nothing from outside the tab', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    const header = document.createElement('a');
    header.href = '#vocab';
    const panel = document.createElement('button');
    document.body.append(header, panel);
    const keysToTry = [
      { key: 's', code: 'KeyS' },
      { key: 'm', code: 'KeyM' },
      { key: 'M', code: 'KeyM', shiftKey: true },
      { key: 'Enter', code: 'Enter' },
      { key: 'Enter', code: 'Enter', altKey: true },
    ];
    for (const target of [header, panel]) {
      for (const init of keysToTry) {
        await h.step(async () => {
          target.dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
          );
          await settle();
        });
      }
    }
    header.remove();
    panel.remove();
    expect(h.doc.splitSegment).not.toHaveBeenCalled();
    expect(h.doc.mergeSegment).not.toHaveBeenCalled();
    expect(h.api.segmentFocusRequest).toBeFalsy();
    // From the page itself, S still splits.
    await h.step(async () => {
      press({ key: 's', code: 'KeyS' });
      await settle();
    });
    expect(h.doc.splitSegment).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('Enter goes into the row of the selected segment', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 4, end: 6, kind: 'segment', id: 's2' }));
    await h.step(() => press({ key: 'Enter', code: 'Enter' }));
    expect(h.api.segmentFocusRequest?.id).toBe('s2');
    await h.unmount();
  });

  // B4: Alt+Down on a button scrolled the page.
  it('Alt+Down and Alt+Up outside a row go into the row after or before the selected one', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 0, end: 4, kind: 'segment', id: 's1' }));
    let down;
    await h.step(() => {
      down = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        code: 'ArrowDown',
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    expect(h.api.segmentFocusRequest?.id).toBe('s2');
    await h.step(() => h.api.setSelection({ start: 4, end: 6, kind: 'segment', id: 's2' }));
    await h.step(() => press({ key: 'ArrowUp', code: 'ArrowUp', altKey: true }));
    expect(h.api.segmentFocusRequest?.id).toBe('s1');
    await h.unmount();
  });

  it("Space on one of the tab's buttons plays, and does not press it again", async () => {
    const h = await mountWith();
    const tab = document.createElement('div');
    tab.setAttribute('data-media-keys', '');
    const button = document.createElement('button');
    tab.appendChild(button);
    document.body.appendChild(tab);
    let event;
    await h.step(() => {
      event = new KeyboardEvent('keydown', {
        key: ' ',
        code: 'Space',
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(h.el.play).toHaveBeenCalled();
    tab.remove();
    await h.unmount();
  });

  // REV N6: Shift+Space on a focused button pressed it as well.
  it("Shift+Space on one of the tab's buttons plays, and does not press it", async () => {
    const h = await mountWith();
    const tab = document.createElement('div');
    tab.setAttribute('data-media-keys', '');
    const button = document.createElement('button');
    tab.appendChild(button);
    document.body.appendChild(tab);
    let event;
    await h.step(() => {
      event = new KeyboardEvent('keydown', {
        key: ' ',
        code: 'Space',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(h.el.play).toHaveBeenCalled();
    tab.remove();
    await h.unmount();
  });
});

// Where playback was left is kept per document, and the recording goes on
// from there when the document opens again.
describe('useMediaOperations: the playback position kept', () => {
  beforeEach(() => localStorage.removeItem('plaid_igt_playback_position'));
  afterEach(() => localStorage.removeItem('plaid_igt_playback_position'));
  const mountKept = () =>
    mountMedia({ doc: withMedia('/api/v1/documents/doc-1/media?v=a', { id: 'doc-1' }) });

  it('a pause keeps the position, and the next load goes on from it', async () => {
    const h = await mountKept();
    const el = fakeMediaElement([], { currentTime: 0 });
    await loadRecording(h, el);
    el.currentTime = 7.5;
    await h.step(() => h.api.handlePlayingChange(true));
    await h.step(() => h.api.handlePlayingChange(false));
    await h.unmount();

    const again = await mountKept();
    const fresh = fakeMediaElement([], { currentTime: 0 });
    await loadRecording(again, fresh);
    expect(fresh.currentTime).toBe(7.5);
    expect(again.api.clock.get()).toBe(7.5);
    await again.unmount();
  });

  // An element that fires what it is sent, as the tab's listeners hear it.
  const playingElement = (over = {}) =>
    Object.assign(new EventTarget(), fakeMediaElement([], over), {
      addEventListener: EventTarget.prototype.addEventListener,
      removeEventListener: EventTarget.prototype.removeEventListener,
    });
  const keptPosition = () =>
    JSON.parse(localStorage.getItem('plaid_igt_playback_position') || '[]').find(
      ([id]) => id === 'doc-1',
    )?.[1].seconds ?? null;

  it('a tab left while playing goes on from where it was (MH-3)', async () => {
    const h = await mountKept();
    const el = playingElement({ currentTime: 0 });
    await loadRecording(h, el);
    el.paused = false;
    el.currentTime = 3.2;
    await h.step(() => h.api.handlePlayingChange(true));
    await h.unmount();
    expect(keptPosition()).toBe(3.2);

    const again = await mountKept();
    const fresh = fakeMediaElement([], { currentTime: 0 });
    await loadRecording(again, fresh);
    expect(fresh.currentTime).toBe(3.2);
    await again.unmount();
  });

  // The element drops its place with the source it had, and is at 0 until it
  // has read the next one.
  const takeFile = async (h, el, { pause = false } = {}) => {
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
    });
    if (pause) {
      el.paused = true;
      await h.step(() => el.dispatchEvent(new Event('pause')));
    }
    expect(h.api.authenticatedMediaUrl).toMatch(/^blob:/);
    expect(h.api.mediaReady).toBe(false);
    el.currentTime = 0;
  };

  it('a tab left at the pause that hands the element the whole file goes on from there', async () => {
    const h = await mountKept();
    const el = playingElement({ currentTime: 0 });
    await loadRecording(h, el);
    el.paused = false;
    await h.step(() => h.api.handlePlayingChange(true));
    el.currentTime = 31.4;
    await takeFile(h, el, { pause: true });
    await h.unmount();
    expect(keptPosition()).toBe(31.4);
  });

  it('a place asked for while the element takes the whole file is kept when the tab is left', async () => {
    const h = await mountKept();
    const el = playingElement({ currentTime: 0 });
    await loadRecording(h, el);
    el.currentTime = 7.5;
    await takeFile(h, el);
    await h.step(() => h.api.moveTo(20));
    await h.unmount();
    expect(keptPosition()).toBe(20);
  });

  it('keeps the place while playing, every two seconds of it, and when the page is hidden', async () => {
    const h = await mountKept();
    const el = playingElement({ currentTime: 0 });
    await loadRecording(h, el);
    el.paused = false;
    await h.step(() => h.api.handlePlayingChange(true));
    const tick = (time) => {
      el.currentTime = time;
      el.dispatchEvent(new Event('timeupdate'));
    };
    tick(1);
    expect(keptPosition()).toBe(1);
    tick(2.5);
    expect(keptPosition()).toBe(1);
    tick(3);
    expect(keptPosition()).toBe(3);
    el.currentTime = 3.6;
    window.dispatchEvent(new Event('pagehide'));
    expect(keptPosition()).toBe(3.6);
    // The page stays, as from the back/forward cache: runRecord.js's flag goes down.
    window.dispatchEvent(new Event('pageshow'));
    await h.unmount();
  });

  it('playback put back to the start is kept there', async () => {
    const h = await mountKept();
    const el = playingElement({ currentTime: 0 });
    await loadRecording(h, el);
    el.currentTime = 7.5;
    el.dispatchEvent(new Event('seeked'));
    el.currentTime = 0;
    el.dispatchEvent(new Event('seeked'));
    expect(keptPosition()).toBe(0);
    // An element with no file yet is at 0 and keeps nothing.
    el.currentTime = 6;
    el.dispatchEvent(new Event('seeked'));
    await h.unmount();
    const again = await mountKept();
    const fresh = playingElement({ currentTime: 0 });
    await again.step(() => again.api.setMediaElement(fresh));
    fresh.dispatchEvent(new Event('seeked'));
    expect(keptPosition()).toBe(6);
    await again.unmount();
  });

  it('a recording put in the place of another starts at its start', async () => {
    const h = await mountKept();
    const el = playingElement({ currentTime: 0 });
    await loadRecording(h, el);
    el.currentTime = 7.5;
    el.dispatchEvent(new Event('seeked'));
    expect(keptPosition()).toBe(7.5);
    // The old one is still in the element when the document names the new one.
    await h.setInputs({
      doc: withMedia('/api/v1/documents/doc-1/media?v=b', { id: 'doc-1' }),
    });
    el.dispatchEvent(new Event('seeked'));
    await h.step(async () => {
      links.at(-1).resolve(link('b'));
      await settle();
    });
    el.currentTime = 0;
    await h.step(() => h.api.handleMediaLoaded('link:b'));
    expect(el.currentTime).toBe(0);
    await h.unmount();
  });

  it('a position past the end of the recording is not taken', async () => {
    localStorage.setItem(
      'plaid_igt_playback_position',
      JSON.stringify([['doc-1', { seconds: 99, version: 'a' }]]),
    );
    const h = await mountKept();
    const el = fakeMediaElement([], { currentTime: 0, duration: 10 });
    await loadRecording(h, el);
    expect(el.currentTime).toBe(0);
    await h.unmount();
  });
});

// Split and merge of speech detection's proposals, from the keys and the
// card: a proposal has no text, so a split makes two and a merge with the
// next proposal makes one. With a segment, the segment's time is stretched
// over the proposal, which goes. "Next" is next in the transcript's order.
// What changes is kept on the document at once.
describe('useMediaOperations: split and merge of proposals', () => {
  // Proposals 1-3, 3-5 and 8-9 s, and a segment 5.5-7 s between them.
  const S1 = {
    id: 's1',
    begin: 0,
    end: 3,
    metadata: { timeBegin: 5.5, timeEnd: 7, speaker: 'Ana' },
  };
  const kept = (regions) => ({
    speechDetection: { media: 'print:a', method: null, regions, dismissed: [] },
  });
  const mountWith = async (over = {}, at = 2) => {
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      alignmentTokens: [S1],
      storedMetadata: kept([1, 3, 3, 5, 8, 9]),
      segmentTimesProblem: vi.fn(() => null),
      ...over,
    });
    const h = await mountMedia({ doc });
    await loadRecording(h, fakeMediaElement([], { currentTime: at }));
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
      await settle();
      await settle();
    });
    return h;
  };
  const ids = (h) => h.api.vad.proposals.map((p) => p.id);
  // What was last kept on the document, as its flat list of times.
  const keptTimes = async (h) => {
    await h.step(async () => {
      await new Promise((r) => setTimeout(r, 5));
      await settle();
    });
    const calls = h.doc.setMetadataKeys.mock.calls;
    return calls.at(-1)?.[0]?.speechDetection?.regions ?? null;
  };

  // The audit log's name for the last of those writes.
  const keptAs = (h) => h.doc.setMetadataKeys.mock.calls.at(-1)?.[1];

  it('Alt+Enter splits the proposal playback is in, at the clock, and keeps it', async () => {
    const h = await mountWith();
    expect(ids(h)).toEqual(['vad-1.000-3.000', 'vad-3.000-5.000', 'vad-8.000-9.000']);
    await h.step(async () => {
      press({ key: 'Enter', code: 'Enter', altKey: true });
      await settle();
    });
    expect(ids(h)).toEqual([
      'vad-1.000-2.000',
      'vad-2.000-3.000',
      'vad-3.000-5.000',
      'vad-8.000-9.000',
    ]);
    expect(h.api.selection).toEqual({ start: 1, end: 2, kind: 'proposal', id: 'vad-1.000-2.000' });
    expect(await keptTimes(h)).toEqual([1, 2, 2, 3, 3, 5, 8, 9]);
    expect(keptAs(h)).toBe('Split proposed segment');
    await h.unmount();
  });

  it('a proposal split while it plays is its left half playing, up to the split', async () => {
    const raf = fakeRaf().install();
    const h = await mountWith();
    const el = h.api.mediaElement;
    // The whole file has gone to the element by now.
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    await h.step(() => h.api.playRange({ start: 1, end: 3, id: 'vad-1.000-3.000' }));
    el.paused = false;
    await h.step(() => h.api.handlePlayingChange(true));
    el.currentTime = 2;
    await h.step(async () => {
      await h.api.handleSplitSegment('vad-1.000-3.000');
    });
    expect(h.api.playingSelection).toEqual({ start: 1, end: 2, id: 'vad-1.000-2.000' });
    el.currentTime = 2.01;
    await h.step(() => raf.pump());
    expect(el.pause).toHaveBeenCalled();
    expect(el.currentTime).toBe(2);
    await h.unmount();
  });

  it('Alt+Down and Alt+Up step through the proposals for a reader too', async () => {
    const h = await mountMedia({
      doc: withMedia('/api/v1/documents/doc-1/media?v=a', {
        alignmentTokens: [S1],
        storedMetadata: kept([1, 3, 3, 5, 8, 9]),
      }),
      ctx: { readOnly: true, canWrite: false },
    });
    await loadRecording(h, fakeMediaElement([], { currentTime: 2 }));
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
      await settle();
      await settle();
    });
    expect(ids(h)).toHaveLength(3);
    // The whole file has gone to the element by now.
    await h.step(() => h.api.handleMediaLoaded(h.api.authenticatedMediaUrl));
    const go = (key) => h.step(() => press({ key, code: key, altKey: true }));
    // Playback is in the first proposal.
    await go('ArrowDown');
    expect(h.api.segmentFocusRequest.id).toBe(ids(h)[1]);
    await h.step(() => h.api.setSelection({ start: 8, end: 9, kind: 'proposal', id: ids(h)[2] }));
    await go('ArrowUp');
    expect(h.api.segmentFocusRequest.id).toBe('s1');
    await h.unmount();
  });

  it('refuses a split of a proposal at its edge as a segment is refused', async () => {
    notifyError.mockClear();
    const h = await mountWith({}, 1.005);
    let ok;
    await h.step(async () => {
      ok = await h.api.handleSplitSegment('vad-1.000-3.000');
    });
    expect(ok).toBe(false);
    expect(notifyError).toHaveBeenCalledWith(
      'Playback is too close to the edge of the segment.',
      'Not split',
    );
    expect(ids(h)).toHaveLength(3);
    await h.unmount();
  });

  it('merges a proposal with the next proposal into one over both', async () => {
    const h = await mountWith();
    await h.step(async () => {
      await h.api.handleMergeSegment('vad-1.000-3.000');
    });
    expect(ids(h)).toEqual(['vad-1.000-5.000', 'vad-8.000-9.000']);
    expect(h.api.selection).toEqual({ start: 1, end: 5, kind: 'proposal', id: 'vad-1.000-5.000' });
    expect(await keptTimes(h)).toEqual([1, 5, 8, 9]);
    expect(keptAs(h)).toBe('Merge proposed segments');
    await h.unmount();
  });

  // One write, the segment's times: the segment hides the proposal it
  // covers, and the kept proposals are not written.
  it('stretches the next segment back over a proposal, in one write', async () => {
    const h = await mountWith();
    await h.step(async () => {
      await h.api.handleMergeSegment('vad-3.000-5.000');
    });
    expect(h.doc.updateAlignmentBounds).toHaveBeenCalledWith('s1', { timeBegin: 3, timeEnd: 7 });
    expect(h.api.selection).toMatchObject({ kind: 'segment', id: 's1' });
    // The proposal the segment took over is no longer kept (REV S1).
    expect(await keptTimes(h)).toEqual([1, 3, 8, 9]);
    expect(keptAs(h)).toBe('Merge proposed segment into segment');
    await h.unmount();
  });

  // REV S1: a split at the end of a segment's text, a merge with the half it
  // gave up, and again, stored one more copy of that half each time.
  it('a split at the end and a merge, repeated, keep no copy of the half', async () => {
    let shown = null;
    const tokens = () => shown.alignmentTokens;
    const setEnd = (end) => {
      shown.alignmentTokens = [{ ...S1, metadata: { ...S1.metadata, timeEnd: end } }];
    };
    const h = await mountWith(
      {
        segmentSplitPlan: vi.fn(() => ({
          segment: tokens()[0],
          time: 6,
          at: null,
          times: { timeBegin: 5.5, timeEnd: 6 },
          proposal: { timeBegin: 6, timeEnd: 7 },
          loss: { annotations: 0, links: 0 },
        })),
        splitSegment: vi.fn(async () => {
          setEnd(6);
          return true;
        }),
        updateAlignmentBounds: vi.fn(async (_id, times) => {
          setEnd(times.timeEnd);
          return true;
        }),
      },
      6,
    );
    shown = h.doc;
    for (const round of [1, 2, 3]) {
      await h.step(async () => {
        await h.api.handleSplitSegment('s1');
      });
      expect(await keptTimes(h), `split ${round}`).toEqual([1, 3, 3, 5, 6, 7, 8, 9]);
      expect(keptAs(h)).toBe('Add proposed segment');
      await h.step(async () => {
        await h.api.handleMergeSegment('s1');
      });
      expect(await keptTimes(h), `merge ${round}`).toEqual([1, 3, 3, 5, 8, 9]);
      expect(tokens()[0].metadata.timeEnd).toBe(7);
    }
    await h.unmount();
  });

  it("refuses to stretch a segment over another speaker's proposal", async () => {
    notifyError.mockClear();
    const h = await mountWith({
      storedMetadata: {
        speechDetection: {
          media: 'print:a',
          method: null,
          regions: [8, 9],
          speakers: ['Ben'],
          dismissed: [],
        },
      },
    });
    let ok;
    await h.step(async () => {
      ok = await h.api.handleMergeSegment('s1');
    });
    expect(ok).toBe(false);
    expect(notifyError).toHaveBeenCalledWith(
      'The two segments have different speakers.',
      'Not merged',
    );
    expect(h.doc.updateAlignmentBounds).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('stretches a segment over the next proposal, from the keys with the segment selected', async () => {
    const h = await mountWith();
    await h.step(() => h.api.setSelection({ start: 5.5, end: 7, kind: 'segment', id: 's1' }));
    await h.step(async () => {
      press({ key: 'm', code: 'KeyM', altKey: true });
      await settle();
    });
    expect(h.doc.updateAlignmentBounds).toHaveBeenCalledWith('s1', { timeBegin: 5.5, timeEnd: 9 });
    await h.unmount();
  });

  it('says why when the stretched segment may not take the times, and changes nothing', async () => {
    notifyError.mockClear();
    const h = await mountWith({
      segmentTimesProblem: vi.fn(() => 'The previous segment ends at 0:04.000.'),
    });
    let ok;
    await h.step(async () => {
      ok = await h.api.handleMergeSegment('vad-3.000-5.000');
    });
    expect(ok).toBe(false);
    expect(notifyError).toHaveBeenCalledWith(
      'The previous segment ends at 0:04.000.',
      'Not merged',
    );
    expect(h.doc.updateAlignmentBounds).not.toHaveBeenCalled();
    expect(ids(h)).toHaveLength(3);
    await h.unmount();
  });

  it('leaves the proposal when the segment write is refused before it shows', async () => {
    const h = await mountWith({ updateAlignmentBounds: vi.fn(async () => false) });
    await h.step(async () => {
      await h.api.handleMergeSegment('vad-3.000-5.000');
    });
    expect(ids(h)).toHaveLength(3);
    await h.unmount();
  });

  // ASTRA gap 2: with nothing kept on the document and no print by range,
  // the half was dropped (no print was ever read), and nothing was kept.
  it('proposes the half with no print yet, and reads the whole file to keep it', async () => {
    let shown = null;
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      alignmentTokens: [S1],
      segmentTimesProblem: vi.fn(() => null),
      segmentSplitPlan: vi.fn(() => ({
        segment: S1,
        time: 6,
        at: null,
        times: { timeBegin: 5.5, timeEnd: 6 },
        proposal: { timeBegin: 6, timeEnd: 7 },
        loss: { annotations: 0, links: 0 },
      })),
      splitSegment: vi.fn(async () => {
        shown.alignmentTokens = [{ ...S1, metadata: { ...S1.metadata, timeEnd: 6 } }];
        return true;
      }),
    });
    const h = await mountMedia({ doc });
    shown = h.doc;
    await loadRecording(h, fakeMediaElement([], { currentTime: 6 }));
    await h.step(async () => {
      await settle();
      await settle();
    });
    await h.step(async () => {
      await h.api.handleSplitSegment('s1');
      await settle();
    });
    expect(h.api.vad.proposals.map((p) => p.id)).toEqual(['vad-6.000-7.000']);
    // Kept once the whole file is read and printed.
    expect(fetches).toHaveLength(1);
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
      await settle();
      await settle();
    });
    expect(await keptTimes(h)).toEqual([6, 7]);
    await h.unmount();
  });

  it('proposes the half a segment of one word gives up, with its speaker', async () => {
    // The split shows the segment's new times, as the document's would.
    let shown = null;
    const h = await mountWith(
      {
        segmentSplitPlan: vi.fn(() => ({
          segment: S1,
          time: 6,
          at: null,
          times: { timeBegin: 5.5, timeEnd: 6 },
          proposal: { timeBegin: 6, timeEnd: 7 },
          loss: { annotations: 0, links: 0 },
        })),
        splitSegment: vi.fn(async () => {
          shown.alignmentTokens = [{ ...S1, metadata: { ...S1.metadata, timeEnd: 6 } }];
          return true;
        }),
      },
      6,
    );
    shown = h.doc;
    await h.step(async () => {
      await h.api.handleSplitSegment('s1');
    });
    expect(h.doc.splitSegment).toHaveBeenCalledWith('s1', { time: 6, at: null });
    expect(h.api.vad.proposals.find((p) => p.timeBegin === 6)).toMatchObject({
      timeEnd: 7,
      speaker: 'Ana',
    });
    expect(h.api.selection).toMatchObject({ kind: 'segment', id: 's1' });
    await h.unmount();
  });

  // A recording whose print is unknown keeps no proposals: the split goes,
  // and its other half is left a gap.
  it('splits a one-word segment without proposing the other half when proposals cannot be kept', async () => {
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      alignmentTokens: [S1],
      segmentSplitPlan: vi.fn(() => ({
        segment: S1,
        time: 6,
        at: null,
        times: { timeBegin: 5.5, timeEnd: 6 },
        proposal: { timeBegin: 6, timeEnd: 7 },
        loss: { annotations: 0, links: 0 },
      })),
      splitSegment: vi.fn(async () => true),
    });
    const h = await mountMedia({ doc });
    await loadRecording(h, fakeMediaElement([], { currentTime: 6 }));
    let ok;
    await h.step(async () => {
      ok = await h.api.handleSplitSegment('s1');
    });
    expect(ok).toBe(true);
    expect(doc.splitSegment).toHaveBeenCalled();
    expect(h.api.vad.proposals).toEqual([]);
    await h.unmount();
  });

  it('names a proposal when playback is in a segment and a proposal', async () => {
    notifyError.mockClear();
    // Ben's proposal over Ana's segment, shown as cross-talk.
    const h2 = await mountWith(
      {
        storedMetadata: {
          speechDetection: {
            media: 'print:a',
            method: null,
            regions: [5, 6.5],
            speakers: ['Ben'],
            dismissed: [],
          },
        },
      },
      6,
    );
    expect(h2.api.vad.proposals).toHaveLength(1);
    await h2.step(async () => {
      await h2.api.handleSplitSegment();
    });
    expect(notifyError).toHaveBeenCalledWith(
      'Playback is in more than one segment or proposed segment. Select one.',
      'Not split',
    );
    await h2.unmount();
  });

  it('a caret at the start of the text reaches the plan', async () => {
    const h = await mountWith(
      {
        segmentSplitPlan: vi.fn(() => ({ error: 'x' })),
      },
      6,
    );
    await h.step(async () => {
      await h.api.handleSplitSegment('s1', { offset: 0 });
    });
    expect(h.doc.segmentSplitPlan).toHaveBeenCalledWith('s1', { time: 6, at: 0 });
    await h.unmount();
  });
});

// A recording with a speaker on each channel is transcribed one channel at a
// time: a request per chosen channel, each carrying the channel and its
// speaker beside the ids, all under the one operation.
describe('useMediaOperations: transcribing per channel', () => {
  it('asks the service once per channel, with channel and speaker, in one operation', async () => {
    const opts = [];
    const client = fakeClient({
      withOperation: async (_label, fn, o) => {
        opts.push(o);
        return fn();
      },
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn(async () => ({ segmentsAdded: 1, segmentsSkipped: 0 })),
      },
    });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', {
      body: '',
      storedMetadata: { channelSpeakers: ['Ana', ''] },
    });
    const h = await mountMedia({ doc, client });
    expect(h.api.channelSpeakers).toEqual(['Ana', '']);
    await h.step(async () => {
      await h.api.handleTranscribe({
        channels: [
          { channel: 0, speaker: 'Ana' },
          { channel: 1, speaker: '' },
        ],
      });
      await settle();
    });
    const calls = client.messages.requestService.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][2]).toMatchObject({ documentId: 'doc-1', channel: 0, speaker: 'Ana' });
    expect(calls[1][2]).toMatchObject({ documentId: 'doc-1', channel: 1, speaker: '' });
    expect(opts).toEqual([{ kind: 'service-run', ref: 'service:asr-1' }]);
    await h.unmount();
  });

  it('with no channels sends one request with no channel in it', async () => {
    const client = fakeClient({ messages: { discoverServices: vi.fn(async () => SERVICES) } });
    const doc = withMedia('/api/v1/documents/doc-1/media?v=a', { body: '' });
    const h = await mountMedia({ doc, client });
    await h.step(async () => {
      await h.api.handleTranscribe();
      await settle();
    });
    const [call] = client.messages.requestService.mock.calls;
    expect(call[2]).not.toHaveProperty('channel');
    expect(call[2]).not.toHaveProperty('speaker');
    await h.unmount();
  });
});

// Cancel on the upload card: the upload's signal is aborted (the document
// drops the send, see IgtDocument.uploadMedia) and the card is idle at once.
describe('useMediaOperations: cancelling an upload', () => {
  it('aborts the upload and leaves the card idle, and a later upload is not reset by it', async () => {
    const doc = withMedia(null);
    const sends = [];
    doc.uploadMedia = vi.fn((file, { signal }) => {
      const d = deferred();
      sends.push({ file, signal, ...d });
      return d.promise;
    });
    const h = await mountMedia({ doc });
    await h.step(async () => {
      h.api.handleMediaUpload(new File(['x'], 'first.wav'));
      await settle();
    });
    expect(h.api.isUploading).toBe(true);
    expect(h.api.uploadProgress).toMatchObject({ name: 'first.wav' });

    await h.step(() => h.api.cancelUpload());
    expect(sends[0].signal.aborted).toBe(true);
    expect(h.api.isUploading).toBe(false);
    expect(h.api.uploadProgress).toBeNull();

    await h.step(async () => {
      h.api.handleMediaUpload(new File(['y'], 'second.wav'));
      await settle();
    });
    await h.step(async () => {
      sends[0].resolve(false);
      await settle();
    });
    expect(h.api.isUploading).toBe(true);
    expect(h.api.uploadProgress).toMatchObject({ name: 'second.wav' });
    expect(sends[1].signal.aborted).toBe(false);
    await h.step(async () => {
      sends[1].resolve(true);
      await settle();
    });
    expect(h.api.isUploading).toBe(false);
    await h.unmount();
  });

  // The upload lives with the document, not the tab: a Media tab mounted
  // again while it goes shows its bar, takes no second file, and its Cancel
  // stops it.
  it('a tab mounted again while the upload goes shows it, and Cancel there stops it', async () => {
    const doc = withMedia(null);
    const sends = [];
    doc.uploadMedia = vi.fn((file, { signal, onProgress }) => {
      const d = deferred();
      sends.push({ file, signal, onProgress, ...d });
      return d.promise;
    });
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'), {
        channelSpeakers: ['Ana', 'Ben'],
      });
      await settle();
    });
    await first.step(() => sends[0].onProgress({ loaded: 1, total: 2 }));
    await first.unmount();

    const again = await mountMedia({ doc });
    expect(again.api.isUploading).toBe(true);
    expect(again.api.uploadProgress).toMatchObject({
      name: 'talk.wav',
      loaded: 1,
      total: 2,
      perSpeaker: true,
    });
    await again.step(() => sends[0].onProgress({ loaded: 2, total: 2 }));
    expect(again.api.uploadProgress).toMatchObject({ loaded: 2 });

    await again.step(() => again.api.cancelUpload());
    expect(sends[0].signal.aborted).toBe(true);
    expect(again.api.isUploading).toBe(false);
    expect(again.api.uploadProgress).toBeNull();
    await again.step(async () => {
      sends[0].resolve(false);
      await settle();
    });
    await again.unmount();
  });
  // Leaving the document for the project's list and coming back loads the
  // document again, as another model, while the first one's queue goes on
  // sending. The card of the new one shows the same upload, and when it ends
  // the new one reads the document, since the recording was written by the
  // other.
  it('the document loaded again while the upload goes shows it, and reads itself when it ends', async () => {
    const doc = withMedia(null);
    const sends = [];
    doc.uploadMedia = vi.fn((file, { signal, onProgress }) => {
      const d = deferred();
      sends.push({ file, signal, onProgress, ...d });
      return d.promise;
    });
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'));
      await settle();
    });
    await first.step(() => sends[0].onProgress({ loaded: 1, total: 2 }));
    await first.unmount();

    const loadedAgain = withMedia(null);
    loadedAgain.reload = vi.fn(async () => {});
    loadedAgain.uploadMedia = vi.fn();
    const again = await mountMedia({ doc: loadedAgain });
    expect(again.api.isUploading).toBe(true);
    expect(again.api.uploadProgress).toMatchObject({ name: 'talk.wav', loaded: 1, total: 2 });
    await again.step(() => sends[0].onProgress({ loaded: 2, total: 2 }));
    expect(again.api.uploadProgress).toMatchObject({ loaded: 2 });
    expect(loadedAgain.reload).not.toHaveBeenCalled();

    await again.step(async () => {
      sends[0].resolve(true);
      await settle();
    });
    expect(again.api.isUploading).toBe(false);
    expect(loadedAgain.reload).toHaveBeenCalledTimes(1);
    await again.unmount();
  });

  it('Cancel on the document loaded again stops the upload the first one sends', async () => {
    const doc = withMedia(null);
    const sends = [];
    doc.uploadMedia = vi.fn((file, { signal }) => {
      const d = deferred();
      sends.push({ file, signal, ...d });
      return d.promise;
    });
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'));
      await settle();
    });
    await first.unmount();

    const loadedAgain = withMedia(null);
    loadedAgain.reload = vi.fn(async () => {});
    const again = await mountMedia({ doc: loadedAgain });
    await again.step(() => again.api.cancelUpload());
    expect(sends[0].signal.aborted).toBe(true);
    expect(again.api.isUploading).toBe(false);
    await again.step(async () => {
      sends[0].resolve(false);
      await settle();
    });
    await again.unmount();
  });

  // The Media tab need not be open when the upload ends: the document loaded
  // again reads itself the next time its Media tab is.
  it('the document loaded again reads itself when the upload ended while its Media tab was closed', async () => {
    const doc = withMedia(null, { document: { id: 'doc-ended-away' } });
    const sends = [];
    doc.uploadMedia = vi.fn(() => {
      const d = deferred();
      sends.push(d);
      return d.promise;
    });
    doc.reload = vi.fn(async () => {});
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'));
      await settle();
    });
    await first.unmount();
    sends[0].resolve(true);
    await settle();

    const loadedAgain = withMedia(null, { document: { id: 'doc-ended-away' } });
    loadedAgain.reload = vi.fn(async () => {});
    const again = await mountMedia({ doc: loadedAgain });
    expect(again.api.isUploading).toBe(false);
    expect(loadedAgain.reload).toHaveBeenCalledTimes(1);
    await again.unmount();

    const third = await mountMedia({ doc: loadedAgain });
    expect(loadedAgain.reload).toHaveBeenCalledTimes(1);
    await third.unmount();
    expect(doc.reload).not.toHaveBeenCalled();
  });

  it('the model that sent the upload does not read itself when its Media tab opens after the end', async () => {
    const doc = withMedia(null, { document: { id: 'doc-ended-same' } });
    const sends = [];
    doc.uploadMedia = vi.fn(() => {
      const d = deferred();
      sends.push(d);
      return d.promise;
    });
    doc.reload = vi.fn(async () => {});
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'));
      await settle();
    });
    await first.unmount();
    sends[0].resolve(true);
    await settle();
    const again = await mountMedia({ doc });
    expect(doc.reload).not.toHaveBeenCalled();
    await again.unmount();
  });

  // A conversion to MP3 goes on when the tab is left, as an upload does: the
  // tab mounted again shows it, and the upload that follows it.
  it('a tab mounted again while a recording converts shows the conversion, then the upload', async () => {
    const converting = deferred();
    let progressed;
    transcodeToMp3.mockImplementationOnce((file, { onProgress }) => {
      progressed = onProgress;
      return converting.promise;
    });
    const doc = withMedia(null, { document: { id: 'doc-converting' } });
    const sends = [];
    doc.uploadMedia = vi.fn((file) => {
      const d = deferred();
      sends.push({ file, ...d });
      return d.promise;
    });
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'), { convert: true });
      await settle();
    });
    expect(first.api.convertProgress).toMatchObject({ name: 'talk.wav', fraction: 0 });
    expect(first.api.isUploading).toBe(false);
    await first.unmount();

    const again = await mountMedia({ doc });
    expect(again.api.convertProgress).toMatchObject({ name: 'talk.wav', fraction: 0 });
    await again.step(() => progressed(0.5));
    expect(again.api.convertProgress).toMatchObject({ fraction: 0.5 });
    expect(again.api.isUploading).toBe(false);

    await again.step(async () => {
      converting.resolve(new File(['z'], 'talk.mp3'));
      await settle();
    });
    expect(again.api.convertProgress).toBeNull();
    expect(again.api.uploadProgress).toMatchObject({ name: 'talk.mp3' });
    await again.step(async () => {
      sends[0].resolve(true);
      await settle();
    });
    expect(again.api.isUploading).toBe(false);
    await again.unmount();
  });

  // Cancel during a conversion to MP3 stops the conversion itself, on the tab
  // mounted again as on the first: nothing goes up and nothing is said, even
  // when the conversion answers late or fails once it is stopped.
  it.each([
    ['answers null once stopped', (c) => c.resolve(null)],
    ['fails once stopped', (c) => c.reject(new Error('decode failed'))],
    ['finishes all the same', (c) => c.resolve(new File(['z'], 'talk.mp3'))],
  ])('Cancel during a conversion stops it, and nothing is uploaded when it %s', async (_, end) => {
    const converting = deferred();
    let signal;
    transcodeToMp3.mockImplementationOnce((file, options) => {
      signal = options.signal;
      return converting.promise;
    });
    notifyError.mockClear();
    const doc = withMedia(null, { document: { id: `doc-convert-cancel-${_}` } });
    doc.uploadMedia = vi.fn(async () => true);
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'), { convert: true });
      await settle();
    });
    expect(signal?.aborted).toBe(false);
    await first.unmount();

    const again = await mountMedia({ doc });
    expect(again.api.convertProgress).toMatchObject({ name: 'talk.wav' });
    await again.step(() => again.api.cancelUpload());
    expect(signal.aborted).toBe(true);
    expect(again.api.convertProgress).toBeNull();
    expect(again.api.isUploading).toBe(false);
    await again.step(async () => {
      end(converting);
      await settle();
    });
    expect(doc.uploadMedia).not.toHaveBeenCalled();
    expect(notifyError).not.toHaveBeenCalled();
    expect(again.api.convertProgress).toBeNull();
    expect(again.api.isUploading).toBe(false);
    await again.unmount();
  });

  // A version from History is the same document as it was: it has no upload.
  it('a past version of the document shows no upload', async () => {
    const doc = withMedia(null);
    const sends = [];
    doc.uploadMedia = vi.fn(() => {
      const d = deferred();
      sends.push(d);
      return d.promise;
    });
    const first = await mountMedia({ doc });
    await first.step(async () => {
      first.api.handleMediaUpload(new File(['xy'], 'talk.wav'));
      await settle();
    });

    const past = withMedia(null, { asOf: '2026-11-01T00:00:00Z' });
    past.reload = vi.fn(async () => {});
    const then = await mountMedia({ doc: past });
    expect(then.api.isUploading).toBe(false);
    await first.step(async () => {
      sends[0].resolve(true);
      await settle();
    });
    expect(past.reload).not.toHaveBeenCalled();
    await then.unmount();
    await first.unmount();
  });
});

// Speech detection's runs, as the owner asked (2026-12-11): the dialog closes
// once the run has started, and the run shows on the banner with its clock and
// Stop. The built-in has started when Detect is pressed: the model loads on the
// banner, so no wait is without its Stop. A stop nobody asked for says why.
describe('useMediaOperations: a speech detection run', () => {
  const LEFT = 'Stopped when the Media tab was left. The proposals on the document are unchanged.';
  const mountLoaded = async (opts = {}) => {
    model.runs.length = 0;
    notifyError.mockClear();
    const h = await mountMedia(opts);
    await loadRecording(h, fakeMediaElement([], { currentTime: 0 }));
    await h.step(async () => {
      fetches[0].resolve(recording('a'));
      await settle();
      await settle();
      await settle();
    });
    return h;
  };
  const message = (h) => h.runSlot.get()?.message;

  it('the built-in starts at once, loading the model on the banner, and Stop ends a model that never loads', async () => {
    const h = await mountLoaded();
    let launched = 'waiting';
    await h.step(async () => {
      h.api.handleDetectSpeech().then((r) => {
        launched = r;
      });
      await settle();
    });
    expect(launched).toBeNull();
    expect(h.runSlot.get()?.label).toBe('Detect speech');
    expect(message(h)).toBe('Loading the speech model…');
    expect(h.runSlot.get().cancel).toBeTypeOf('function');

    // The model never answers. Stop ends the run at once.
    await h.step(async () => {
      h.runSlot.get().cancel();
      await settle();
      await settle();
    });
    expect(h.runSlot.get()).toBeNull();
    expect(notifyInfo).toHaveBeenCalledWith(
      'Stopped. The proposals on the document are unchanged.',
      'Speech detection',
    );
    expect(h.api.vad.status).toBe('idle');
    await h.unmount();
  });

  // As Transcribe's first step: the model loads on Transcribe's banner, not a
  // banner of its own, and Stop there stops the detection and the run, so no
  // transcription is asked for.
  it("as Transcribe's first step it reports on that run's banner, and its Stop ends the run", async () => {
    const client = fakeClient({
      documents: { mediaLink },
      messages: {
        discoverServices: vi.fn(async () => [
          {
            serviceId: 'asr-r',
            serviceName: 'Regional',
            online: true,
            extras: { tasks: ['transcribe'], writes: ['transcript'], needs: ['segments'] },
          },
        ]),
        requestService: vi.fn(async () => ({ segmentsAdded: 0 })),
      },
    });
    const h = await mountLoaded({ client });
    let launched = 'waiting';
    await h.step(async () => {
      h.api.handleTranscribe({ detectWith: h.api.detectSpot }).then((r) => {
        launched = r;
      });
      await settle();
    });
    expect(launched).toBeNull();
    expect(h.runSlot.get()).toBeNull();
    const lock = h.locks.state.held;
    expect(lock.shown).toBe(true);
    expect(lock.status).toBe('Loading the speech model…');
    await h.step(async () => {
      await lock.options.onCancel();
      await settle();
      await settle();
    });
    expect(client.messages.requestService).not.toHaveBeenCalled();
    expect(h.locks.state.held).toBeNull();
    expect(notifyInfo).toHaveBeenCalledWith(
      'Stopped. The proposals on the document are unchanged.',
      'Speech detection',
    );
    await h.unmount();
  });

  // The worker goes with the tab, and the run with it: said as the run's.
  it("as Transcribe's first step, leaving the tab ends the run and says nothing was transcribed", async () => {
    const client = fakeClient({
      documents: { mediaLink },
      messages: {
        discoverServices: vi.fn(async () => [
          {
            serviceId: 'asr-r',
            serviceName: 'Regional',
            online: true,
            extras: { tasks: ['transcribe'], writes: ['transcript'], needs: ['segments'] },
          },
        ]),
        requestService: vi.fn(async () => ({ segmentsAdded: 0 })),
      },
    });
    const h = await mountLoaded({ client });
    await h.step(async () => {
      h.api.handleTranscribe({ detectWith: h.api.detectSpot });
      await settle();
    });
    expect(h.locks.state.held).not.toBeNull();
    await h.unmount();
    await settle();
    await settle();
    expect(client.messages.requestService).not.toHaveBeenCalled();
    expect(h.locks.state.held).toBeNull();
    expect(notifyInfo).toHaveBeenCalledWith(
      'Stopped when the Media tab was left, before transcribing. The transcript is unchanged.',
      'Transcribe',
    );
  });

  it('says when the model has loaded, and a model that does not load ends in an error toast', async () => {
    const h = await mountLoaded();
    await h.step(async () => {
      h.api.handleDetectSpeech();
      await settle();
    });
    await h.step(() => model.runs[0].ready());
    expect(message(h)).toBe('Detecting speech…');
    await h.step(async () => {
      model.runs[0].reject(new Error('The model did not load.'));
      await settle();
      await settle();
    });
    expect(h.runSlot.get()).toBeNull();
    expect(notifyError).toHaveBeenCalledWith('The model did not load.', 'Speech detection failed');
    await h.unmount();
  });

  it('names the channel it is on, and loads the model again for each', async () => {
    const h = await mountLoaded();
    const channels = [
      { channel: 0, speaker: 'Ana' },
      { channel: 1, speaker: 'Ben' },
    ];
    await h.step(async () => {
      h.api.handleDetectSpeech({ channels });
      await settle();
    });
    expect(h.runSlot.get().steps).toEqual(['Ana', 'Ben']);
    await h.step(() => model.runs[0].ready());
    expect(message(h)).toBe('Detecting speech…');
    await h.step(async () => {
      model.runs[0].resolve({ probs: new Float32Array(4), lengthSamples: 2048 });
      await settle();
      await settle();
    });
    expect(h.runSlot.get().stepIndex).toBe(1);
    expect(message(h)).toBe('Loading the speech model…');
    await h.step(() => model.runs[1].ready());
    expect(message(h)).toBe('Detecting speech…');
    await h.unmount();
  });

  it('says once that leaving the tab stopped it, and takes it off the banner', async () => {
    const h = await mountLoaded();
    await h.step(async () => {
      h.api.handleDetectSpeech();
      await settle();
    });
    await h.unmount();
    await settle();
    await settle();
    expect(h.runSlot.get()).toBeNull();
    expect(notifyInfo.mock.calls.filter(([m]) => m === LEFT)).toEqual([[LEFT, 'Speech detection']]);
    expect(notifyInfo.mock.calls).toHaveLength(1);
  });

  it("a service's run stops when the document's proposals change under it, and what it finds is not taken", async () => {
    let answer;
    const client = fakeClient({
      documents: { mediaLink },
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn(
          (...args) =>
            new Promise((resolve) => {
              args[6]?.onAccepted?.('req-1');
              answer = resolve;
            }),
        ),
      },
    });
    const h = await mountLoaded({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    await h.step(async () => {
      h.api.handleDetectSpeech();
      await settle();
    });
    expect(h.runSlot.get()?.message).toBe('Detecting speech…');

    // A History version with proposals of its own opens.
    h.doc.storedMetadata = {
      speechDetection: { media: 'print:a', method: null, regions: [2, 4], dismissed: [] },
    };
    await h.step(async () => {
      await h.setInputs({ doc: h.doc });
      await settle();
    });
    expect(client.messages.cancelServiceRequest).toHaveBeenCalledTimes(1);
    // The service finishes anyway: its regions are not taken.
    await h.step(async () => {
      answer({ segments: [{ timeBegin: 7, timeEnd: 8 }] });
      await settle();
      await settle();
    });
    expect(h.api.vad.proposals.map((p) => p.id)).toEqual(['vad-2.000-4.000']);
    expect(h.runSlot.get()).toBeNull();
    expect(notifyInfo).toHaveBeenCalledWith(
      'Stopped because other proposals are shown now, from a History version or a change made elsewhere.',
      'Speech detection',
    );
    await h.unmount();
  });

  it('a request lost on its way to the server did not start, and says what the network did', async () => {
    const client = fakeClient({
      documents: { mediaLink },
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn(async () => {
          throw Object.assign(new Error('Service request could not be sent: Failed to fetch'), {
            pending: true,
            lostAnswer: true,
          });
        }),
      },
    });
    const h = await mountLoaded({ client });
    await h.step(() => h.api.detectSpot.choose('service:det-1'));
    let said;
    await h.step(async () => {
      said = await h.api.handleDetectSpeech();
    });
    expect(said).toBe('Failed to reach the server. Check your connection and try again.');
    expect(h.runSlot.get()).toBeNull();
    await h.unmount();
  });
});

// Transcribe while its dialog waits for the service to take the run: the lock
// is held (the document is read-only), but its banner, with a Stop the open
// dialog would cover, is up only once the run has been taken.
describe('useMediaOperations: Transcribe starting', () => {
  it('holds the lock without its banner until the service has taken the run', async () => {
    let accept;
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn((...args) => {
          accept = () => args[6]?.onAccepted?.('req-1');
          return new Promise(() => {});
        }),
      },
    });
    const h = await mountMedia({ client });
    let launched = 'waiting';
    await h.step(async () => {
      h.api.handleTranscribe().then((r) => {
        launched = r;
      });
      await settle();
    });
    const lock = h.locks.state.held;
    expect(lock.options.shown).toBe(false);
    expect(lock.shown).toBe(false);
    expect(launched).toBe('waiting');
    await h.step(async () => {
      accept();
      await settle();
    });
    expect(lock.shown).toBe(true);
    expect(launched).toBeNull();
    await h.unmount();
  });

  it('shows its banner when the dialog is closed while it waits, and Stop there lets the request go', async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        // The server never answers.
        requestService: vi.fn(() => new Promise(() => {})),
      },
    });
    const h = await mountMedia({ client });
    let launched = 'waiting';
    await h.step(async () => {
      h.api.handleTranscribe().then((r) => {
        launched = r;
      });
      await settle();
    });
    const lock = h.locks.state.held;
    expect(lock.shown).toBe(false);
    await h.step(() => h.api.showTranscribeRun());
    expect(lock.shown).toBe(true);
    await h.step(async () => {
      await lock.options.onCancel();
      await settle();
      await settle();
    });
    expect(h.locks.state.held).toBeNull();
    expect(launched).toBeNull();
    expect(readRunRecord('doc-1')).toBeNull();
    expect(notifyInfo).toHaveBeenCalledWith('Stopped. The transcript is unchanged.', 'Transcribe');
    await h.unmount();
  });

  // Lost with every rejoin (pending): the server may have taken it, so the
  // run is kept for a reload to rejoin, as one the server took is.
  it('a request lost on its way says what the network did and keeps the run for a reload', async () => {
    const client = fakeClient({
      messages: {
        discoverServices: vi.fn(async () => SERVICES),
        requestService: vi.fn(async () => {
          throw Object.assign(new Error('Service request could not be sent: Failed to fetch'), {
            pending: true,
            lostAnswer: true,
          });
        }),
      },
    });
    const h = await mountMedia({ client });
    let said;
    await h.step(async () => {
      said = await h.api.handleTranscribe();
      await settle();
    });
    expect(said).toBe('Failed to reach the server. Check your connection and try again.');
    expect(readRunRecord('doc-1')).toMatchObject({ label: 'Transcribe' });
    expect(h.locks.state.held).toBeNull();
    await h.unmount();
  });
});

// Reading ahead (readAhead.js): the start of a stretch is read while paused,
// never while playing nor when the player holds it, and a seek of the
// player's elsewhere lets the read go.
describe('useMediaOperations: reading ahead', () => {
  const setUp = async () => {
    readAheadFake.start = vi.fn();
    readAheadFake.stop = vi.fn();
    readAheadFake.at = null;
    readAheadFake.held = new Set();
    const listeners = {};
    const held = [];
    const el = fakeMediaElement([], {
      duration: 3600,
      buffered: {
        get length() {
          return held.length;
        },
        start: (i) => held[i][0],
        end: (i) => held[i][1],
      },
      addEventListener: vi.fn((type, fn) => (listeners[type] ??= new Set()).add(fn)),
      removeEventListener: vi.fn((type, fn) => listeners[type]?.delete(fn)),
    });
    const fire = (type) => listeners[type]?.forEach((fn) => fn());
    const h = await mountMedia();
    await loadRecording(h, el);
    return { h, el, held, fire };
  };
  // Enter a row and let its read finish.
  const readFully = async (h, time) => {
    await h.step(() => h.api.readAhead(time));
    readAheadFake.held.add(time);
  };

  it('reads ahead while paused, not while playing nor what the player holds, and stops on a far seek', async () => {
    const { h, el, held, fire } = await setUp();
    await h.step(() => h.api.readAhead(120));
    expect(readAheadFake.start).toHaveBeenCalledWith('link:a', 120);

    el.paused = false;
    await h.step(() => h.api.readAhead(200));
    expect(readAheadFake.start).toHaveBeenCalledTimes(1);

    el.paused = true;
    held.push([0, 30]);
    await h.step(() => h.api.readAhead(10));
    expect(readAheadFake.start).toHaveBeenCalledTimes(1);

    // A play inside the stretch joins the read.
    el.currentTime = 121;
    fire('seeking');
    expect(readAheadFake.stop).not.toHaveBeenCalled();
    // Sent elsewhere, the player has the line to itself.
    el.currentTime = 60;
    fire('seeking');
    expect(readAheadFake.stop).toHaveBeenCalledTimes(1);
    fire('seeking');
    expect(readAheadFake.stop).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('counts a read only once it has finished: a burst of entries counts nothing', async () => {
    const { h } = await setUp();
    // Held Alt+Down: each entry replaces the last before any of it came in.
    for (let i = 0; i < 100; i++) await h.step(() => h.api.readAhead(10 + 11 * i));
    expect(readAheadFake.start).toHaveBeenCalledTimes(100);
    // All 60 places are still free.
    for (let i = 0; i < 60; i++) await readFully(h, 2000 + 11 * i);
    await h.step(() => h.api.readAhead(3000));
    expect(readAheadFake.start).toHaveBeenCalledTimes(160);
    await h.unmount();
  });

  it('neither counts nor seeks for a stretch already held, so going back and forth costs nothing', async () => {
    const { h } = await setUp();
    await readFully(h, 40);
    await readFully(h, 62);
    for (let i = 0; i < 70; i++) await h.step(() => h.api.readAhead(i % 2 ? 62 : 40));
    expect(readAheadFake.start).toHaveBeenCalledTimes(2);
    // Two counted: 58 more may be read, and then no more.
    for (let i = 0; i < 58; i++) await readFully(h, 200 + 11 * i);
    expect(readAheadFake.start).toHaveBeenCalledTimes(60);
    await h.step(() => h.api.readAhead(3000));
    expect(readAheadFake.start).toHaveBeenCalledTimes(60);
    await h.unmount();
  });

  it('stops at 60 finished reads not then played, and a play of the last gives one back', async () => {
    const { h, el, fire } = await setUp();
    for (let i = 0; i < 60; i++) await readFully(h, 10 + 11 * i);
    // The 61st entry counts the 60th, and is not read.
    await h.step(() => h.api.readAhead(2000));
    expect(readAheadFake.start).toHaveBeenCalledTimes(60);
    el.currentTime = 10 + 11 * 59;
    fire('playing');
    await h.step(() => h.api.readAhead(2100));
    expect(readAheadFake.start).toHaveBeenCalledTimes(61);
    await h.unmount();
  });

  it('does not count a read the player plays while it is under way', async () => {
    const { h, el, fire } = await setUp();
    for (let i = 0; i < 59; i++) await readFully(h, 10 + 11 * i);
    await h.step(() => h.api.readAhead(1000));
    el.currentTime = 1000;
    fire('playing');
    readAheadFake.held.add(1000);
    // Still one place: the 60th is read, and counted at the next entry.
    await readFully(h, 2000);
    expect(readAheadFake.start).toHaveBeenCalledTimes(61);
    await h.step(() => h.api.readAhead(2100));
    expect(readAheadFake.start).toHaveBeenCalledTimes(61);
    await h.unmount();
  });
});
