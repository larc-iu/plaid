import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { createPlaybackClock } from './playbackClock.js';

// The new-segment row under the transcript. It makes a segment over the
// stretch dragged out on the timeline when there is one, else from the end of
// the last segment to playback. Its text is typed, or is words of the baseline
// no segment holds yet, picked with Existing text. This is what the timeline's
// popover did, and where each of its parts went.

function makeDoc({ body, tokens }) {
  return {
    id: 'doc-1',
    body,
    dataVersion: 0,
    isSaving: false,
    alignmentTokens: tokens,
    knownSpeakers: ['Ana'],
    subscribe: () => () => {},
    getSnapshot: () => 0,
    createAlignment: vi.fn(async function () {
      this.dataVersion++;
      return true;
    }),
    alignBaseline: vi.fn(async function () {
      this.dataVersion++;
      return true;
    }),
    segmentEditLoss: vi.fn(),
    segmentDeleteLoss: vi.fn(),
  };
}

const makeOps = (over = {}) => {
  const clock = createPlaybackClock();
  clock.set(over.currentTime ?? 0);
  return {
    mediaReady: true,
    duration: 30,
    getCurrentTime: () => null,
    segmentFocusRequest: null,
    isPlaying: false,
    playingNow: () => false,
    playingSelection: null,
    selection: null,
    setSelection: vi.fn(),
    handleClearSelection: vi.fn(),
    playRange: vi.fn(),
    playRangeFromHere: vi.fn(),
    pausePlayback: vi.fn(),
    togglePlayback: vi.fn(),
    autoPlayOnFocus: false,
    setAutoPlayOnFocus: vi.fn(),
    playbackRate: 1,
    handlePlaybackRateChange: vi.fn(),
    ...over,
    clock,
  };
};

// One segment over "the", and "cat sat" free after it.
const TOKENS = [{ id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.5 } }];

const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (el, key, init = {}) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const element = (doc, ops) => (
  <DocumentProvider value={{ doc, readOnly: false }}>
    <TranscriptList mediaOps={ops} />
  </DocumentProvider>
);
const newText = (root) => root.querySelector('textarea[aria-label="New segment text"]');
const row = (root) => root.querySelector('[data-new-segment]');
const existing = (root) =>
  all(root, 'button').find((b) => b.textContent.trim() === 'Existing text');

describe('the new-segment row and a stretch marked on the timeline', () => {
  it("shows the stretch's times and takes the caret", async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    expect(row(r.container).dataset.newSegment).toBe('playback');
    await r.rerender(element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })));
    expect(row(r.container).dataset.newSegment).toBe('stretch');
    expect(row(r.container).textContent).toContain('0:04.000');
    expect(row(r.container).textContent).toContain('0:06.500');
    expect(document.activeElement).toBe(newText(r.container));
    await r.unmount();
  });

  it('Enter makes the segment over the stretch, and lets the stretch go', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
    const r = await renderComponent(element(doc, ops));
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Enter'));
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'dog',
      timeBegin: 4,
      timeEnd: 6.5,
      speaker: '',
    });
    expect(ops.handleClearSelection).toHaveBeenCalled();
    expect(newText(r.container).value).toBe('');
    await r.unmount();
  });

  it('a refused segment keeps the text and the stretch', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    doc.createAlignment = vi.fn(async () => false);
    const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
    const r = await renderComponent(element(doc, ops));
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Enter'));
    expect(ops.handleClearSelection).not.toHaveBeenCalled();
    expect(newText(r.container).value).toBe('dog');
    await r.unmount();
  });

  it('Escape clears what was typed and the stretch', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
    const r = await renderComponent(element(doc, ops));
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Escape'));
    expect(newText(r.container).value).toBe('');
    expect(ops.handleClearSelection).toHaveBeenCalled();
    await r.unmount();
  });

  // A popover closed by a new drag opened again with the text in it. The row
  // never closes, so the text stays through a new stretch.
  it('keeps what was typed through a new stretch', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 4, end: 6, free: true } })),
    );
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.rerender(element(doc, makeOps({ selection: { start: 7, end: 9, free: true } })));
    expect(newText(r.container).value).toBe('dog');
    await r.unmount();
  });

  it('a segment selected is not a stretch for the row', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps({ selection: { start: 0, end: 1.5 } })));
    expect(row(r.container).dataset.newSegment).toBe('playback');
    await r.unmount();
  });
});

describe('Existing text', () => {
  it('makes the segment from the words picked, snapped to whole words', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
    const r = await renderComponent(element(doc, ops));
    await r.step(() => existing(r.container).click());
    const box = r.container.querySelector('textarea[aria-label="Baseline text"]');
    expect(box.getAttribute('aria-readonly')).toBe('true');
    expect(box.value).toBe(' cat sat');
    // "at s" picked snaps out to "cat sat".
    await r.step(() => {
      box.setSelectionRange(3, 6);
      box.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(row(r.container).textContent).toContain('Segment: “cat sat”');
    await r.step(() => press(box, 'Enter'));
    expect(doc.alignBaseline).toHaveBeenCalledWith({
      begin: 4,
      end: 11,
      timeBegin: 4,
      timeEnd: 6.5,
      speaker: '',
    });
    expect(ops.handleClearSelection).toHaveBeenCalled();
    await r.unmount();
  });

  it('asks for the words before it saves', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })),
    );
    await r.step(() => existing(r.container).click());
    expect(row(r.container).textContent).toContain('Select the words this segment covers.');
    const box = r.container.querySelector('textarea[aria-label="Baseline text"]');
    await r.step(() => press(box, 'Enter'));
    expect(doc.alignBaseline).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('is off, with the reason, when every word is in a segment', async () => {
    const doc = makeDoc({
      body: 'the',
      tokens: [{ id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.5 } }],
    });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })),
    );
    expect(existing(r.container).disabled).toBe(true);
    await r.unmount();
  });

  it('pressed again goes back to the typed text', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })),
    );
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => existing(r.container).click());
    expect(newText(r.container)).toBeNull();
    await r.step(() => existing(r.container).click());
    expect(newText(r.container).value).toBe('dog');
    await r.unmount();
  });
});
