import v8 from 'node:v8';
import vm from 'node:vm';
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { settle } from '@/domain/test-helpers.js';

// A transcript row skips a render when only its segment's offsets moved (an
// edit earlier in the text), and renders when anything it shows changed. It
// holds its segment's id and metadata, never the segment, so its handlers act
// on the segment as stored. Renders are counted through useEditLog, which every row calls once
// per render with its text.

const renders = [];
vi.mock('@ui/hooks/useEditLog.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    useEditLog: (text) => {
      renders.push(text);
      return real.useEditLog(text);
    },
  };
});

const { DocumentProvider } = await import('../contexts/DocumentContext.jsx');
const { TranscriptList } = await import('./TranscriptList.jsx');
const { createPlaybackClock } = await import('./playbackClock.js');
const { heldCellEngine } = await import('@ui/domain/cells/heldCells.js');

// One document for the whole test, changed in place and announced, as the
// DocumentModel is: a new object would be another document.
const makeDoc = ({ body, tokens }) => {
  const listeners = new Set();
  let version = 0;
  const doc = {
    body,
    isSaving: false,
    alignmentTokens: tokens,
    reviewable: () => false,
    knownSpeakers: ['Ana'],
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => version,
    dataVersion: 0,
    // What a write does to the document: new data, one version on, announced.
    show(next) {
      Object.assign(doc, next);
      version += 1;
      doc.dataVersion = version;
      for (const fn of listeners) fn();
    },
    cellWrite: (fn) => Promise.resolve(fn()).then((value) => ({ landed: true, value })),
    editAlignment: vi.fn(async () => true),
    segmentEditLoss: vi.fn(() => ({
      stretches: [],
      loss: { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } },
    })),
    updateAlignmentSpeaker: vi.fn(async () => true),
    updateAlignmentBounds: vi.fn(async () => true),
    createAlignment: vi.fn(async () => true),
    segmentDeleteLoss: vi.fn(() => ({
      annotations: 0,
      links: 0,
      shortened: { annotations: 0, links: 0 },
    })),
  };
  return doc;
};

const makeOps = (over = {}) => ({
  clock: createPlaybackClock(),
  mediaReady: true,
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
  handleDeleteAlignment: vi.fn(),
  handleSplitSegment: vi.fn(async () => true),
  handleMergeSegment: vi.fn(async () => true),
  playbackRate: 1,
  handlePlaybackRateChange: vi.fn(),
  ...over,
});

const element = (doc, ops, readOnly = false) => (
  <DocumentProvider value={{ doc, readOnly }}>
    <TranscriptList mediaOps={ops} readOnly={readOnly} />
  </DocumentProvider>
);

const press = (el, key, init = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(ev);
  return ev;
};
const rowTextareas = (root) => all(root, 'textarea[aria-label^="Segment"]');
const timeOf = (root, n, which) =>
  root.querySelector(`[role="button"][aria-label^="Segment ${n} ${which},"]`).textContent;

// "ab cd": segment a over "ab", b over "cd". An edit to a's text moves b's
// offsets and leaves b's metadata the very object it was.
const metaA = { timeBegin: 0, timeEnd: 1 };
const metaB = { timeBegin: 1, timeEnd: 2, speaker: 'Ana' };
const before = [
  { id: 'a', begin: 0, end: 2, metadata: metaA },
  { id: 'b', begin: 3, end: 5, metadata: metaB },
];

describe('a transcript row and the segment it holds', () => {
  it('does not render again when only its offsets moved, and its split acts on the segment as stored', async () => {
    const ops = makeOps();
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const r = await renderComponent(element(doc, ops));
    renders.length = 0;
    // a's text became "abxyz": b moved three code points on, nothing else.
    const after = [
      { id: 'a', begin: 0, end: 5, metadata: metaA },
      { id: 'b', begin: 6, end: 8, metadata: metaB },
    ];
    await r.step(() => doc.show({ body: 'abxyz cd', alignmentTokens: after }));
    // Row a shows other text and renders, row b does not.
    expect(renders).toContain('abxyz');
    expect(renders).not.toContain('cd');
    // A split in b names b and the caret in its text, which the document
    // turns into offsets from what it stores now.
    const b = rowTextareas(r.container)[1];
    await r.step(() => b.focus());
    await r.step(() => b.setSelectionRange(1, 1));
    await r.step(async () => {
      press(b, 'Enter', { altKey: true });
      await settle();
    });
    expect(ops.handleSplitSegment).toHaveBeenCalledWith('b', { offset: 1 });
    await r.unmount();
  });

  it('plays and selects its segment as stored once its offsets and times moved', async () => {
    const ops = makeOps();
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const r = await renderComponent(element(doc, ops));
    // b moved three code points on, and a write changed its end in place:
    // the row draws again for the time, and its handlers read the store.
    const after = [
      { id: 'a', begin: 0, end: 5, metadata: metaA },
      { id: 'b', begin: 6, end: 8, metadata: { ...metaB, timeEnd: 2.5 } },
    ];
    await r.step(() => doc.show({ body: 'abxyz cd', alignmentTokens: after }));
    const b = rowTextareas(r.container)[1];
    await r.step(() => b.focus());
    expect(ops.setSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 1, end: 2.5 }),
    );
    const play = r.container.querySelectorAll(
      '[data-segment-id="b"] button[aria-label^="Play"]',
    )[0];
    await r.step(() => play.click());
    expect(ops.playRangeFromHere).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 1, end: 2.5 }),
    );
    await r.unmount();
  });

  it('brings its box into view on the timeline when entered, not when the focus moves inside it', async () => {
    const ops = makeOps({ revealOnTimeline: vi.fn() });
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const r = await renderComponent(element(doc, ops));
    const [a, b] = rowTextareas(r.container);
    await r.step(() => b.focus());
    expect(ops.revealOnTimeline).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 1, end: 2 }),
    );
    // From b's speaker back into b's text: the row already had the focus.
    const speaker = r.container.querySelector('input[aria-label="Segment 2 speaker"]');
    await r.step(() => speaker.focus());
    await r.step(() => b.focus());
    expect(ops.revealOnTimeline).toHaveBeenCalledTimes(1);
    // Into another row.
    await r.step(() => a.focus());
    expect(ops.revealOnTimeline).toHaveBeenCalledTimes(2);
    expect(ops.revealOnTimeline).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 0, end: 1 }),
    );
    await r.unmount();
  });

  it('does not count the window or the tab coming back as entering the row', async () => {
    const ops = makeOps({ revealOnTimeline: vi.fn() });
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const r = await renderComponent(element(doc, ops));
    const [a, b] = rowTextareas(r.container);
    await r.step(() => b.focus());
    expect(ops.revealOnTimeline).toHaveBeenCalledTimes(1);
    // What Chrome sends on the element that had the focus when the window
    // goes and comes back: no element the focus came from.
    const away = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await r.step(() => {
      b.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
      b.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
      b.dispatchEvent(new FocusEvent('focus', { relatedTarget: null }));
      b.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: null }));
    });
    away.mockRestore();
    expect(ops.revealOnTimeline).toHaveBeenCalledTimes(1);
    // Another row is an entry, and back into the first one is another.
    await r.step(() => a.focus());
    await r.step(() => b.focus());
    expect(ops.revealOnTimeline).toHaveBeenCalledTimes(3);
    await r.unmount();
  });

  it('turns its play button on once the recording can play, without drawing the row again', async () => {
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const shared = makeOps({ mediaReady: false });
    const r = await renderComponent(element(doc, shared));
    const plays = () => [...r.container.querySelectorAll('button[aria-label="Play segment"]')];
    expect(plays()).toHaveLength(2);
    expect(plays().every((b) => b.disabled)).toBe(true);
    renders.length = 0;
    await r.rerender(element(doc, { ...shared, mediaReady: true }));
    expect(plays().every((b) => !b.disabled)).toBe(true);
    expect(renders).toEqual([]);
    await r.unmount();
  });

  it('renders again when its text, times, speaker, provenance, playback mark or read-only state change', async () => {
    const ops = makeOps();
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const r = await renderComponent(element(doc, ops));
    const show = async (tokens, body = 'ab cd', readOnly = false) => {
      renders.length = 0;
      await r.step(() => doc.show({ body, alignmentTokens: tokens }));
      await r.rerender(element(doc, ops, readOnly));
    };
    // Text: the same segment over other characters.
    await show(before, 'ab ce');
    expect(rowTextareas(r.container)[1].value).toBe('ce');
    // Times.
    await show([before[0], { ...before[1], metadata: { ...metaB, timeEnd: 2.5 } }], 'ab ce');
    expect(timeOf(r.container, 2, 'end')).toBe('0:02.500');
    // Speaker.
    await show([before[0], { ...before[1], metadata: { ...metaB, speaker: 'Kim' } }], 'ab ce');
    expect(r.container.querySelector('input[aria-label="Segment 2 speaker"]').value).toBe('Kim');
    // Provenance: a service's segment carries the machine mark.
    await show(
      [before[0], { ...before[1], metadata: { ...metaB, speaker: 'Kim', prov: 'inferred' } }],
      'ab ce',
    );
    expect(renders).toContain('ce');
    expect(rowTextareas(r.container)[1].classList.contains('plaid-prov--machine')).toBe(true);
    // The playing row's mark, from the clock.
    renders.length = 0;
    await r.step(() => ops.clock.set(1.2));
    expect(renders).toContain('ce');
    // Read-only: the text is no longer a box.
    await show(before, 'ab ce', true);
    expect(rowTextareas(r.container)).toEqual([]);
    expect(r.container.textContent).toContain('ce');
    await r.unmount();
  });

  it("leaves the document's cell engine reading the document once the tab is gone", async () => {
    // The engine is the document's and outlives the tab. What it reads with
    // is made from the document alone, so it holds nothing of the tab.
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const r = await renderComponent(element(doc, makeOps()));
    await r.unmount();
    const engine = heldCellEngine(doc, 'grid', () => null);
    expect(engine._readNow('segment:b')).toBe('cd');
    expect(engine._shapeNow('segment:b')).toMatchObject({ text: 'cd', before: 'a', after: null });
    await r.step(() => doc.show({ body: 'ab ce' }));
    expect(engine._readNow('segment:b')).toBe('ce');
  });

  it('lets the tab go once it is gone, though the document and its engine stay', async () => {
    // What a closure made in the tab would keep alive: the playback state it
    // was given, and with it the whole tab. Collected, it was kept by nothing.
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc');
    const doc = makeDoc({ body: 'ab cd', tokens: before });
    const mount = async () => {
      const ops = makeOps();
      const r = await renderComponent(element(doc, ops));
      await r.unmount();
      return new WeakRef(ops);
    };
    const ops = await mount();
    expect(heldCellEngine(doc, 'grid', () => null)._readNow('segment:b')).toBe('cd');
    for (let i = 0; i < 10 && ops.deref(); i++) {
      await new Promise((done) => setTimeout(done, 0));
      gc();
    }
    expect(ops.deref()).toBeUndefined();
  });
});
