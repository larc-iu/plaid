// A transcript row whose edit loses to another writer's change of the same
// segment (Luke's ruling Q1): the row shows the stored text with "Yours: X ·
// Enter to keep yours" under it, a toast names the change, leaving the row
// sends nothing, and Enter sends the refused text over the stored one. The
// document is the real one, against a server that keeps what it stores
// (test/segmentServer.js).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { anyDocumentSaving, useSavingGuard } from '@ui/hooks/useSavingGuard.js';
import { hasUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '@/domain/test-helpers.js';
import { digestOf, segmentServer } from '@/test/segmentServer.js';
import { createPlaybackClock } from './playbackClock.js';

const clockAt = (time) => {
  const clock = createPlaybackClock();
  clock.set(time);
  return clock;
};

const toasts = vi.hoisted(() => ({ warn: [], error: [] }));
vi.mock('@/utils/feedback', () => ({
  notifyWarning: (message) => toasts.warn.push(message),
  notifyError: (message, title) => toasts.error.push({ message, title }),
}));

const seg = (id, begin, end, timeBegin, timeEnd) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd },
});

// Three segments over "one two three", a second each.
const RAW = () =>
  buildRawDoc({
    body: 'one two three',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 13 },
    ],
    morphemes: [],
    alignmentTokens: [seg('a-1', 0, 3, 0, 1), seg('a-2', 4, 7, 1, 2), seg('a-3', 8, 13, 2, 3)],
  });

const open = (server) => {
  const doc = makeIgtDoc({
    raw: structuredClone(server.stored),
    client: server.client,
    user: { id: 'a' },
  });
  doc.onError = (message, err, title) => toasts.error.push({ message, err, title });
  return doc;
};

const makeOps = (doc) => ({
  mediaReady: true,
  clock: clockAt(0),
  duration: 10,
  getCurrentTime: () => null,
  segmentFocusRequest: null,
  isPlaying: false,
  playingNow: () => false,
  playingSelection: null,
  selection: null,
  setSelection: vi.fn(),
  setPopoverOpened: vi.fn(),
  playRange: vi.fn(),
  playRangeFromHere: vi.fn(),
  pausePlayback: vi.fn(),
  togglePlayback: vi.fn(),
  autoPlayOnFocus: false,
  setAutoPlayOnFocus: vi.fn(),
  handleDeleteAlignment: (id, opts) => doc.deleteAlignment(id, opts),
  playbackRate: 1,
  handlePlaybackRateChange: vi.fn(),
});

const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (el, key, init = {}) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const blur = (el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

const row = (root, n) => root.querySelector(`textarea[aria-label="Segment ${n} text"]`);
const noteOf = (root, n) => {
  const id = row(root, n).getAttribute('aria-describedby');
  return id ? root.querySelector(`#${id}`)?.textContent : null;
};
const writes = (server) => server.sent.length;
// The lasting lines of row edits whose segment is gone.
const unsavedOf = (root) => all(root, 'ul[aria-label="Not saved"] li').map((li) => li.textContent);

async function mount(server) {
  const doc = open(server);
  const r = await renderComponent(
    <DocumentProvider value={{ doc, readOnly: false }}>
      <TranscriptList mediaOps={makeOps(doc)} />
    </DocumentProvider>,
  );
  // Until every write has its answer, the toasts included.
  const drain = () =>
    r.step(async () => {
      for (let i = 0; i < 5 || doc.isSaving; i += 1) await settle();
    });
  return { doc, r, drain };
}

// Type `value` into row `n` and press Enter.
const typeAndEnter = async (r, n, value) => {
  await r.step(() => row(r.container, n).focus());
  await r.step(() => setValue(row(r.container, n), value));
  await r.step(async () => {
    press(row(r.container, n), 'Enter');
    await settle();
  });
};

beforeEach(() => {
  resetIds();
  toasts.warn.length = 0;
  toasts.error.length = 0;
});

// Luke, 2026-10-15: after a split or merge of its segment the refused text
// was typed for a segment that is gone. It shows under the row to copy from,
// Enter does not write it, and Escape lets it go.
describe('a transcript row whose edit lost to a merge of its segment', () => {
  it('says the segment changed, shows the typed text, and keeps nothing on Enter', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherMerges('a-1', 'a-2');
    await typeAndEnter(r, 1, 'uno');
    await drain();

    expect(row(r.container, 1).value).toBe('one two');
    expect(noteOf(r.container, 1)).toBe('Yours: uno · Esc to keep theirs');
    expect(toasts.warn).toEqual(['b changed this segment to one two.']);

    const before = writes(server);
    await r.step(() => row(r.container, 1).focus());
    await r.step(async () => {
      press(row(r.container, 1), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one two three');
    expect(noteOf(r.container, 1)).toBe('Yours: uno · Esc to keep theirs');

    await r.step(() => press(row(r.container, 1), 'Escape'));
    expect(noteOf(r.container, 1)).toBe(null);
    await r.unmount();
  });
});

describe('a transcript row whose edit lost to a split of its segment', () => {
  it('says the segment changed, and keeps nothing on Enter', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherSplits('a-2', 1, 1.5);
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(row(r.container, 2).value).toBe('t');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Esc to keep theirs');
    const before = writes(server);
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one two three');
    await r.unmount();
  });
});

// A neighbour split, deleted or merged leaves this segment's own extent as it
// was: a retype of it meanwhile is the plain conflict, and Enter keeps yours
// (H16-UI-CORE-2).
describe('a transcript row retyped elsewhere while a neighbour was re-cut', () => {
  // `n` is the row a-2 is drawn in once the change elsewhere is read.
  const keepsYours = async (server, r, drain, n) => {
    expect(row(r.container, n).value).toBe('deux');
    expect(noteOf(r.container, n)).toBe('Yours: dos · Enter to keep yours');
    await r.step(() => row(r.container, n).focus());
    await r.step(async () => {
      press(row(r.container, n), 'Enter');
      await settle();
    });
    await drain();
    expect(noteOf(r.container, n)).toBe(null);
    expect(server.segments().find((t) => t.id === 'a-2')).toBeTruthy();
  };

  it('the segment before split: Enter keeps yours', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherSplits('a-1', 1, 0.5, 'c');
    server.otherRetypes('a-2', 'deux', 'c');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    await keepsYours(server, r, drain, 3);
    expect(server.body).toBe('one dos three');
    await r.unmount();
  });

  it('the segment after deleted with its text: Enter keeps yours', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRetypes('a-2', 'deux', 'c');
    const layer = server.stored.textLayers[0].tokenLayers.find((l) => l.id === 'alignL');
    layer.tokens = layer.tokens.filter((t) => t.id !== 'a-3');
    server.otherSaves([{ type: 'delete', index: 8, value: 6 }], 'c');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    await keepsYours(server, r, drain, 2);
    expect(server.body).toBe('one dos');
    await r.unmount();
  });
});

describe('a transcript row whose edit lost to another change of its segment', () => {
  it('shows the stored text, the refused one under it, and a toast naming the change', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRetypes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(row(r.container, 2).value).toBe('deux');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    // A text save names the text, not the segment, so the log names nobody.
    expect(toasts.warn).toEqual(['Someone changed this to deux.']);
    expect(toasts.error).toEqual([]);
    expect(server.body).toBe('one deux three');
    await r.unmount();
  });

  it('leaving the row sends nothing, and Enter sends the refused text once over the stored one', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRetypes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    const before = writes(server);

    await r.step(() => row(r.container, 2).focus());
    await r.step(() => blur(row(r.container, 2)));
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one deux three');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');

    const stored = server.digest;
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before + 1);
    const [text] = server.sent.at(-1).ops;
    expect(text.kind).toBe('texts.edit');
    expect(text.args[3].base).toBe(stored);
    expect(stored).toBe(digestOf('one deux three'));
    expect(server.body).toBe('one dos three');
    expect(row(r.container, 2).value).toBe('dos');
    expect(noteOf(r.container, 2)).toBe(null);
    await r.unmount();
  });

  it('Escape lets the refused text go, and so does typing', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRetypes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    server.otherRetypes('a-3', 'trois');
    await typeAndEnter(r, 3, 'tres');
    await drain();
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    expect(noteOf(r.container, 3)).toBe('Yours: tres · Enter to keep yours');

    await r.step(() => row(r.container, 2).focus());
    await r.step(() => press(row(r.container, 2), 'Escape'));
    expect(noteOf(r.container, 2)).toBe(null);
    expect(row(r.container, 2).value).toBe('deux');

    await r.step(() => row(r.container, 3).focus());
    await r.step(() => setValue(row(r.container, 3), 'trois!'));
    expect(noteOf(r.container, 3)).toBe(null);
    const before = writes(server);
    // Enter after typing sends what was typed, not the refused text.
    await r.step(async () => {
      press(row(r.container, 3), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before + 1);
    expect(server.body).toBe('one deux trois!');
    await r.unmount();
  });

  it('an edit of a segment whose text nobody else touched lands where the segment is now, with no note', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherEdits('a-1', 'uno');
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(server.body).toBe('uno dos three');
    expect(row(r.container, 1).value).toBe('uno');
    expect(row(r.container, 2).value).toBe('dos');
    expect(all(r.container, '[role="status"]')).toHaveLength(0);
    expect(toasts.warn).toEqual([]);
    expect(toasts.error).toEqual([]);
    await r.unmount();
  });

  it('deleting a segment with its text after someone else changed that text is refused, and the row comes back', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherEdits('a-2', 'deux');
    const before = writes(server);
    const [, second] = all(r.container, 'button[aria-label="Delete segment"]');
    await r.step(async () => {
      second.click();
      await settle();
    });
    await drain();

    expect(writes(server)).toBe(before + 1); // the refused batch, and nothing after it
    expect(server.body).toBe('one deux three');
    expect(server.segments()).toHaveLength(3);
    expect(row(r.container, 2).value).toBe('deux');
    expect(toasts.error.map((t) => t.title)).toEqual(['Failed to delete segment']);
    expect(toasts.error[0].err.status).toBe(409);
    await r.unmount();
  });

  it('two speakers over one time span each have their own note: Enter in the other row keeps its text', async () => {
    const speaking = (id, begin, end, speaker) => ({
      id,
      text: 'text-1',
      begin,
      end,
      metadata: { timeBegin: 1, timeEnd: 2, speaker },
    });
    const server = segmentServer(
      buildRawDoc({
        body: 'one two three',
        words: [],
        morphemes: [],
        alignmentTokens: [
          seg('a-1', 0, 3, 0, 1),
          speaking('a-2', 4, 7, 'A'),
          speaking('a-3', 8, 13, 'B'),
        ],
      }),
    );
    const { r, drain } = await mount(server);
    expect([row(r.container, 2).value, row(r.container, 3).value]).toEqual(['two', 'three']);
    server.otherRetypes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    expect(row(r.container, 2).value).toBe('deux');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    expect(noteOf(r.container, 3)).toBe(null);

    // Enter in speaker B's row, nothing typed: nothing of speaker A's is sent.
    const before = writes(server);
    await r.step(() => row(r.container, 3).focus());
    await r.step(async () => {
      press(row(r.container, 3), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one deux three');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    await r.unmount();
  });
});

describe('a refused row edit whose segment cannot be told apart (second review)', () => {
  const speaking = (id, begin, end, speaker) => ({
    id,
    text: 'text-1',
    begin,
    end,
    metadata: { timeBegin: 1, timeEnd: 2, speaker },
  });
  const alignLayer = (server) =>
    server.stored.textLayers[0].tokenLayers.find((l) => l.id === 'alignL');

  it('A’s segment deleted with its text and B’s changed: no note on B’s row, and Enter there sends nothing (R6-bis)', async () => {
    const server = segmentServer(
      buildRawDoc({
        body: 'one two three',
        words: [],
        morphemes: [],
        alignmentTokens: [
          seg('a-1', 0, 3, 0, 1),
          speaking('a-2', 4, 7, 'A'),
          speaking('a-3', 8, 13, 'B'),
        ],
      }),
    );
    const { r, drain } = await mount(server);
    server.otherEdits('a-3', 'tres');
    alignLayer(server).tokens = alignLayer(server).tokens.filter((t) => t.id !== 'a-2');
    server.otherSaves([{ type: 'delete', index: 3, value: 4 }]);
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(row(r.container, 2).value).toBe('tres');
    expect(noteOf(r.container, 2)).toBe(null);
    expect(toasts.error.map((t) => t.message)).toEqual(['Not saved: dos']);
    expect(unsavedOf(r.container)).toEqual(['Not saved, 0:01.000 to 0:02.000: dos']);
    const before = writes(server);
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one tres');
    expect(server.segments()[1].metadata.speaker).toBe('B');
    await r.unmount();
  });

  it('its text and its end changed elsewhere: the row shows the stored text with yours under it (T1)', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRetypes('a-3', 'tres!');
    server.otherRelabels('a-3', { timeEnd: 2.7 }, 'c');
    await typeAndEnter(r, 3, 'MINE3');
    await drain();

    expect(row(r.container, 3).value).toBe('tres!');
    expect(noteOf(r.container, 3)).toBe('Yours: MINE3 · Enter to keep yours');
    expect(toasts.error).toEqual([]);

    await r.step(() => row(r.container, 3).focus());
    await r.step(async () => {
      press(row(r.container, 3), 'Enter');
      await settle();
    });
    await drain();
    expect(server.body).toBe('one two MINE3');
    expect(server.segments()[2].metadata.timeEnd).toBe(2.7);
    await r.unmount();
  });
});

describe('a refused row edit whose segment is gone (B1, F5)', () => {
  const speaking = (id, begin, end, metadata) => ({ id, text: 'text-1', begin, end, metadata });
  const alignLayer = (server) =>
    server.stored.textLayers[0].tokenLayers.find((l) => l.id === 'alignL');
  const twoSpeakers = () =>
    segmentServer(
      buildRawDoc({
        body: 'one two three',
        words: [],
        morphemes: [],
        alignmentTokens: [
          seg('a-1', 0, 3, 0, 1),
          speaking('a-2', 4, 7, { timeBegin: 1, timeEnd: 2, speaker: 'A' }),
          speaking('a-3', 8, 13, { timeBegin: 2, timeEnd: 3, speaker: 'B' }),
        ],
      }),
    );

  it('made again elsewhere: no note on any row, a lasting line with the text, and Enter sends nothing', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRemakes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(row(r.container, 2).value).toBe('deux');
    expect(noteOf(r.container, 2)).toBe(null);
    expect(toasts.error.map((t) => t.message)).toEqual(['Not saved: dos']);
    expect(unsavedOf(r.container)).toEqual(['Not saved, 0:01.000 to 0:02.000: dos']);

    const before = writes(server);
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one deux three');
    await r.unmount();
  });

  it('the line goes when dismissed, and leaving asks while it is there', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    server.otherRemakes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    expect(hasUnsavedDraft()).toBe('The text of a transcript line');
    const dismiss = r.container.querySelector('ul[aria-label="Not saved"] button');
    expect(dismiss.getAttribute('aria-label')).toBe('Dismiss');
    await r.step(() => dismiss.click());
    expect(unsavedOf(r.container)).toEqual([]);
    expect(hasUnsavedDraft()).toBe(null);
    await r.unmount();
  });

  it('the line outlasts the list: shown again when the view comes back, and a reload asks while it is there (B1-list)', async () => {
    const server = segmentServer(RAW());
    const { doc, r, drain } = await mount(server);
    server.otherRemakes('a-2', 'deux');
    await typeAndEnter(r, 2, 'dos');
    await drain();
    await r.unmount();
    expect(doc.holdsUnsaved).toBe(true);

    // The document's screen holds it, as DocumentDetail does.
    const Held = () => {
      useSavingGuard(doc);
      return null;
    };
    const again = await renderComponent(
      <DocumentProvider value={{ doc, readOnly: false }}>
        <Held />
        <TranscriptList mediaOps={makeOps(doc)} />
      </DocumentProvider>,
    );
    expect(unsavedOf(again.container)).toEqual(['Not saved, 0:01.000 to 0:02.000: dos']);
    expect(anyDocumentSaving()).toBe(true);
    await again.step(() =>
      again.container.querySelector('ul[aria-label="Not saved"] button').click(),
    );
    expect(unsavedOf(again.container)).toEqual([]);
    expect(doc.holdsUnsaved).toBe(false);
    expect(anyDocumentSaving()).toBe(false);
    await again.unmount();
  });

  it('deleted, and a new segment of its speaker made over part of its time: Enter there keeps it (B1)', async () => {
    const server = twoSpeakers();
    const { r, drain } = await mount(server);
    alignLayer(server).tokens = alignLayer(server).tokens.filter((t) => t.id !== 'a-2');
    server.otherSaves([
      { type: 'delete', index: 4, value: 3 },
      { type: 'insert', index: 4, value: 'nuevo' },
    ]);
    alignLayer(server).tokens.splice(1, 0, {
      id: 'b-new',
      text: 'text-1',
      begin: 4,
      end: 9,
      metadata: { timeBegin: 1.2, timeEnd: 1.8, speaker: 'A' },
    });
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(row(r.container, 2).value).toBe('nuevo');
    expect(noteOf(r.container, 2)).toBe(null);
    expect(toasts.warn).toEqual([]);
    expect(unsavedOf(r.container)).toEqual(['Not saved, 0:01.000 to 0:02.000: dos']);
    const before = writes(server);
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(writes(server)).toBe(before);
    expect(server.body).toBe('one nuevo three');
    await r.unmount();
  });

  it('its token deleted and a new overlapping segment of its speaker at the end: nothing written over it (B2)', async () => {
    const server = twoSpeakers();
    const { r, drain } = await mount(server);
    alignLayer(server).tokens = alignLayer(server).tokens.filter((t) => t.id !== 'a-2');
    server.otherSaves([{ type: 'insert', index: 13, value: ' later' }]);
    alignLayer(server).tokens.push({
      id: 'b-new',
      text: 'text-1',
      begin: 14,
      end: 19,
      metadata: { timeBegin: 1.9, timeEnd: 3, speaker: 'A' },
    });
    await typeAndEnter(r, 2, 'dos');
    await drain();

    expect(all(r.container, 'textarea[aria-label^="Segment "]').map((t) => t.value)).toEqual([
      'one',
      'later',
      'three',
    ]);
    expect(unsavedOf(r.container)).toEqual(['Not saved, 0:01.000 to 0:02.000: dos']);
    for (const n of [2, 3]) {
      const before = writes(server);
      await r.step(() => row(r.container, n).focus());
      await r.step(async () => {
        press(row(r.container, n), 'Enter');
        await settle();
      });
      await drain();
      expect(writes(server)).toBe(before);
    }
    expect(server.body).toBe('one two three later');
    await r.unmount();
  });
});

describe('two pages edit the same row (Q1 on a row)', () => {
  it('the later edit shows the stored text with its own under it, the same segment keeps both rows, and Enter stores it', async () => {
    const server = segmentServer(RAW());
    const { r, drain } = await mount(server);
    // Another user's page edits row 2 from its own transcript.
    const theirs = makeIgtDoc({
      raw: structuredClone(server.stored),
      client: server.connect('b'),
      user: { id: 'b' },
    });
    expect(await theirs.editAlignment('a-2', { text: 'deux', timeBegin: 1, timeEnd: 2 })).toBe(
      true,
    );
    while (theirs.isSaving) await settle();

    await typeAndEnter(r, 2, 'dos');
    await drain();
    expect(row(r.container, 2).value).toBe('deux');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    expect(toasts.warn).toEqual(['b changed this to deux.']);
    expect(unsavedOf(r.container)).toEqual([]);
    expect(server.segments().map((t) => t.id)).toEqual(['a-1', 'a-2', 'a-3']);

    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(server.body).toBe('one dos three');
    expect(server.segments().map((t) => t.id)).toEqual(['a-1', 'a-2', 'a-3']);
    expect(noteOf(r.container, 2)).toBe(null);
    await r.unmount();
  });

  it('a letter typed at the end of a row keeps the word’s morpheme and gloss (M1)', async () => {
    // One morpheme per word (buildRawDoc's default), a gloss on the second.
    const raw = buildRawDoc({
      body: 'one two three',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 13 },
      ],
      alignmentTokens: [seg('a-1', 0, 3, 0, 1), seg('a-2', 4, 7, 1, 2), seg('a-3', 8, 13, 2, 3)],
    });
    const morphL = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
    morphL.spanLayers[0].spans = [{ id: 'g-2', tokens: ['m-2'], value: 'TWO' }];
    const server = segmentServer(raw);
    const { r, drain } = await mount(server);
    await typeAndEnter(r, 2, 'two!');
    await drain();
    const stored = server.stored.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
    expect(server.body).toBe('one two! three');
    expect(stored.tokens.map((t) => t.id)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(stored.spanLayers[0].spans).toEqual([{ id: 'g-2', tokens: ['m-2'], value: 'TWO' }]);
    expect(row(r.container, 2).value).toBe('two!');
    await r.unmount();
  });
});
