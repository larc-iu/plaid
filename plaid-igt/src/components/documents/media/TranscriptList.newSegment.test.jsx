import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { createPlaybackClock } from './playbackClock.js';
import { notifyError } from '@/utils/feedback';
import { setStickySpeaker } from './stickySpeaker.js';

vi.mock('@/utils/feedback', async (importOriginal) => ({
  ...(await importOriginal()),
  notifyError: vi.fn(),
}));

// The new-segment row under the transcript. It makes a segment over the
// stretch dragged out on the timeline when there is one, else from the end of
// the last segment to playback. Its text is typed, or is words of the baseline
// no segment holds yet, picked with Existing text. This is what the timeline's
// popover did, and where each of its parts went.

// The segment shows at once, as the document shows it.
const made = (doc, { timeBegin, timeEnd }) => {
  const at = doc.body.length;
  doc.alignmentTokens = [
    ...doc.alignmentTokens,
    { id: 'made', begin: at, end: at, metadata: { timeBegin, timeEnd } },
  ];
  doc.dataVersion++;
  return true;
};

function makeDoc({ body, tokens }) {
  return {
    id: 'doc-1',
    body,
    dataVersion: 0,
    isSaving: false,
    alignmentTokens: tokens,
    reviewable: () => false,
    knownSpeakers: ['Ana'],
    subscribe: () => () => {},
    getSnapshot: () => 0,
    createAlignment: vi.fn(async function (args) {
      return made(this, args);
    }),
    alignBaseline: vi.fn(async function (args) {
      return made(this, args);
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
    expect(row(r.container)).toBeNull();
    await r.rerender(element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })));
    expect(row(r.container).dataset.newSegment).toBe('stretch');
    expect(row(r.container).textContent).toContain('0:04.000');
    expect(row(r.container).textContent).toContain('0:06.500');
    expect(document.activeElement).toBe(newText(r.container));
    await r.unmount();
  });

  it('Enter makes the segment over the stretch, and selects it in its place', async () => {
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
    expect(ops.setSelection).toHaveBeenLastCalledWith({
      start: 4,
      end: 6.5,
      kind: 'segment',
      id: 'made',
    });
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
    expect(doc.createAlignment).toHaveBeenCalled();
    expect(ops.handleClearSelection).not.toHaveBeenCalled();
    // The row still shows the stretch and the text, ready to save again.
    expect(row(r.container).dataset.newSegment).toBe('stretch');
    expect(row(r.container).textContent).toContain('0:04.000');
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

  // REV M1: Shift+Space played on from wherever playback was.
  it('Shift+Space plays the stretch', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
    const r = await renderComponent(element(doc, ops));
    await r.step(() => press(newText(r.container), ' ', { code: 'Space', shiftKey: true }));
    expect(ops.playRangeFromHere).toHaveBeenCalledWith({ start: 4, end: 6.5 });
    expect(ops.togglePlayback).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('a segment selected is not a stretch for the row, which is not drawn for it', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 0, end: 1.5, kind: 'segment', id: 'a' } })),
    );
    expect(row(r.container)).toBeNull();
    await r.unmount();
  });
});

// Luke 2026-12-12: "the 'new segment' thing shouldn't be visible unless i'm
// actually working on a new segment". The row is drawn while a stretch is
// marked, while it has the focus, and while it holds typed text, and always
// in a document with no rows at all.
describe('when the new-segment row is drawn', () => {
  const lastText = (root) => root.querySelector('[data-segment-id="a"] textarea');
  const speakerBox = (root) => root.querySelector('input[aria-label="New segment speaker"]');
  const leave = (r) => r.step(() => document.activeElement?.blur());

  it('is not drawn on open in a document with rows, and is in one with none', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    expect(row(r.container)).toBeNull();
    await r.unmount();
    const empty = await renderComponent(element(makeDoc({ body: '', tokens: [] }), makeOps()));
    expect(row(empty.container).dataset.newSegment).toBe('playback');
    expect(empty.container.textContent).toContain('No segments yet. Add one below');
    await empty.unmount();
  });

  it('is not drawn for proposals alone', async () => {
    const doc = makeDoc({ body: '', tokens: [] });
    const ops = makeOps({
      vad: { proposals: [{ id: 'vad-1', timeBegin: 1, timeEnd: 2 }], dismiss: vi.fn() },
    });
    const r = await renderComponent(element(doc, ops));
    expect(row(r.container)).toBeNull();
    await r.unmount();
  });

  it('comes with a stretch and goes when the stretch is let go and the caret has left', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    await r.rerender(element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })));
    expect(row(r.container).dataset.newSegment).toBe('stretch');
    // A press on the timeline takes the caret out of the row, and a press
    // outside the stretch lets it go.
    await leave(r);
    expect(row(r.container)).not.toBeNull();
    await r.rerender(element(doc, makeOps()));
    expect(row(r.container)).toBeNull();
    await r.unmount();
  });

  // REV-FREEDRAG M2: Escape left the focus on the page, where Space played
  // the whole recording and S and M acted on nothing.
  it('Escape empties it, lets the stretch go and goes back to the last row, and it goes', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
    const r = await renderComponent(element(doc, ops));
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Escape'));
    expect(ops.handleClearSelection).toHaveBeenCalled();
    expect(document.activeElement).toBe(lastText(r.container));
    await r.rerender(element(doc, makeOps()));
    expect(row(r.container)).toBeNull();
    await r.unmount();
  });

  it('Escape in a document with no rows keeps the caret in it', async () => {
    const r = await renderComponent(element(makeDoc({ body: '', tokens: [] }), makeOps()));
    await r.step(() => newText(r.container).focus());
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Escape'));
    expect(newText(r.container).value).toBe('');
    expect(document.activeElement).toBe(newText(r.container));
    await r.unmount();
  });

  // REV-FREEDRAG M1: words picked in Existing text went with the row when a
  // press on the timeline took the caret out of it.
  it.each([
    ['reached by Enter', null],
    ['over a stretch', { start: 4, end: 6.5, free: true }],
  ])('keeps Existing text and the words picked when left, %s', async (how, selection) => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps({ selection, currentTime: 5 })));
    if (!selection) {
      const last = lastText(r.container);
      await r.step(() => last.focus());
      await r.step(() => press(last, 'Enter'));
    }
    await r.step(() => existing(r.container).click());
    const box = r.container.querySelector('textarea[aria-label="Baseline text"]');
    await r.step(() => {
      box.focus();
      box.setSelectionRange(1, 8);
      box.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(row(r.container).textContent).toContain('Segment: “cat sat”');
    // A press on the timeline: the caret leaves, and a stretch is let go.
    await leave(r);
    await r.rerender(element(doc, makeOps({ currentTime: 5 })));
    expect(existing(r.container).getAttribute('aria-pressed')).toBe('true');
    expect(row(r.container).textContent).toContain('Segment: “cat sat”');
    await r.unmount();
  });

  it('Enter in the last row reaches it, and Alt+Up goes back', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    doc.editAlignment = vi.fn(async () => true);
    const r = await renderComponent(element(doc, makeOps()));
    const last = lastText(r.container);
    await r.step(() => last.focus());
    await r.step(() => press(last, 'Enter'));
    expect(document.activeElement).toBe(newText(r.container));
    expect(row(r.container).dataset.newSegment).toBe('playback');
    // Empty and left by Alt+Up, it goes.
    await r.step(() => press(newText(r.container), 'ArrowUp', { altKey: true }));
    expect(document.activeElement).toBe(lastText(r.container));
    expect(row(r.container)).toBeNull();
    await r.unmount();
  });

  // Luke 2026-12-12: the arrows do not reach a row that is not drawn.
  it.each([
    ['ArrowDown', {}],
    ['ArrowDown', { altKey: true }],
  ])(
    '%s %o from the end of the last row keeps the caret there and draws nothing',
    async (key, mods) => {
      const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
      const r = await renderComponent(element(doc, makeOps()));
      const last = lastText(r.container);
      await r.step(() => {
        last.focus();
        last.setSelectionRange(last.value.length, last.value.length);
      });
      await r.step(() => press(last, key, mods));
      expect(document.activeElement).toBe(last);
      expect(row(r.container)).toBeNull();
      await r.unmount();
    },
  );

  it.each([
    ['ArrowDown', {}],
    ['ArrowDown', { altKey: true }],
  ])(
    '%s %o from the end of the last row steps into it when it is drawn already',
    async (key, mods) => {
      const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
      const ops = makeOps({ selection: { start: 4, end: 6.5, free: true } });
      const r = await renderComponent(element(doc, ops));
      const last = lastText(r.container);
      await r.step(() => {
        last.focus();
        last.setSelectionRange(last.value.length, last.value.length);
      });
      await r.step(() => press(last, key, mods));
      expect(document.activeElement).toBe(newText(r.container));
      await r.unmount();
    },
  );

  // T2 M1: Enter did nothing and said nothing, and Shift+Space played from
  // 0:00, so a person typed one sentence after another into the one box.
  it('with playback before its start, Enter keeps the text and says why, and Shift+Space plays from its start', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    doc.editAlignment = vi.fn(async () => true);
    const ops = makeOps({ currentTime: 0.4, getCurrentTime: () => 0.4, seekBy: vi.fn() });
    const r = await renderComponent(element(doc, ops));
    const last = lastText(r.container);
    await r.step(() => last.focus());
    await r.step(() => press(last, 'Enter'));
    notifyError.mockClear();
    // Nothing typed: nothing to say.
    await r.step(() => press(newText(r.container), 'Enter'));
    expect(notifyError).not.toHaveBeenCalled();
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Enter'));
    expect(notifyError).toHaveBeenCalledWith(
      'Playback must be past 0:01.500.',
      'Segment not saved',
    );
    expect(doc.createAlignment).not.toHaveBeenCalled();
    expect(newText(r.container).value).toBe('dog');
    await r.step(() => press(newText(r.container), ' ', { code: 'Space', shiftKey: true }));
    expect(ops.seekBy).toHaveBeenCalledTimes(1);
    expect(ops.seekBy.mock.calls[0][0]).toBeCloseTo(1.1);
    expect(ops.togglePlayback).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  // T2 M3: the rows did not move, and the segment selected before the run
  // stayed the one selected, with its Split, Merge and delete buttons.
  it('selects the segment made up to playback', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    doc.editAlignment = vi.fn(async () => true);
    const ops = makeOps({ currentTime: 5 });
    const r = await renderComponent(element(doc, ops));
    const last = lastText(r.container);
    await r.step(() => last.focus());
    await r.step(() => press(last, 'Enter'));
    await r.step(() => setValue(newText(r.container), 'dog'));
    await r.step(() => press(newText(r.container), 'Enter'));
    expect(ops.setSelection).toHaveBeenLastCalledWith({
      start: 1.5,
      end: 5,
      kind: 'segment',
      id: 'made',
    });
    expect(document.activeElement).toBe(newText(r.container));
    await r.unmount();
  });

  it('with playback past its start, Shift+Space plays on from playback', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    doc.editAlignment = vi.fn(async () => true);
    const ops = makeOps({ currentTime: 5, getCurrentTime: () => 5, seekBy: vi.fn() });
    const r = await renderComponent(element(doc, ops));
    const last = lastText(r.container);
    await r.step(() => last.focus());
    await r.step(() => press(last, 'Enter'));
    await r.step(() => press(newText(r.container), ' ', { code: 'Space', shiftKey: true }));
    expect(ops.seekBy).not.toHaveBeenCalled();
    expect(ops.togglePlayback).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  it('stays while it holds typed text or a typed speaker, and goes once emptied and left', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })),
    );
    await r.step(() => setValue(newText(r.container), 'dog'));
    await leave(r);
    await r.rerender(element(doc, makeOps()));
    expect(newText(r.container).value).toBe('dog');
    await r.step(() => setValue(newText(r.container), ''));
    expect(row(r.container)).toBeNull();

    await r.rerender(element(doc, makeOps({ selection: { start: 4, end: 6.5, free: true } })));
    await r.step(() => setValue(speakerBox(r.container), 'Ben'));
    await leave(r);
    await r.rerender(element(doc, makeOps()));
    expect(speakerBox(r.container).value).toBe('Ben');
    await r.unmount();
  });
});

describe('the speaker saved last, over a stretch dragged from inside a segment', () => {
  // "the" is Ana's, 0 to 1.5 s, and Ana is the speaker saved last.
  const ANA = [
    { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.5, speaker: 'Ana' } },
  ];
  const speakerBox = (root) => root.querySelector('input[aria-label="New segment speaker"]');

  it('is not offered over a segment of that speaker, and the save asks for none', async () => {
    setStickySpeaker('doc-1', 'Ana');
    const doc = makeDoc({ body: 'the cat sat', tokens: ANA });
    const ops = makeOps({ selection: { start: 1, end: 3, free: true } });
    const r = await renderComponent(element(doc, ops));
    expect(speakerBox(r.container).value).toBe('');
    await r.step(() => setValue(newText(r.container), 'hm'));
    await r.step(() => press(newText(r.container), 'Enter'));
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'hm',
      timeBegin: 1,
      timeEnd: 3,
      speaker: '',
    });
    await r.unmount();
    // Still the speaker saved last, for the next stretch clear of her.
    const next = await renderComponent(
      element(doc, makeOps({ selection: { start: 4, end: 6, free: true } })),
    );
    expect(speakerBox(next.container).value).toBe('Ana');
    await next.unmount();
    setStickySpeaker('doc-1', '');
  });

  it('is offered over a segment of another speaker', async () => {
    setStickySpeaker('doc-1', 'Ben');
    const doc = makeDoc({ body: 'the cat sat', tokens: ANA });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 1, end: 3, free: true } })),
    );
    expect(speakerBox(r.container).value).toBe('Ben');
    await r.unmount();
    setStickySpeaker('doc-1', '');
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
    expect(ops.setSelection).toHaveBeenLastCalledWith({
      start: 4,
      end: 6.5,
      kind: 'segment',
      id: 'made',
    });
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

// A segment selected on the timeline: its row is marked, and the caret stays
// where it was. A click on the row's own ground goes into its text.
describe('the row of the selected segment', () => {
  const TWO = [
    { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.5 } },
    { id: 'b', begin: 4, end: 7, metadata: { timeBegin: 2, timeEnd: 3 } },
  ];
  const rowOf = (root, id) => root.querySelector(`[data-segment-id="${id}"]`);

  it('is marked, without the caret going into it', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TWO });
    const r = await renderComponent(element(doc, makeOps()));
    const before = document.activeElement;
    await r.rerender(
      element(doc, makeOps({ selection: { start: 2, end: 3, kind: 'segment', id: 'b' } })),
    );
    expect(rowOf(r.container, 'b').hasAttribute('data-selected')).toBe(true);
    expect(rowOf(r.container, 'a').hasAttribute('data-selected')).toBe(false);
    expect(document.activeElement).toBe(before);
    await r.unmount();
  });

  it('a stretch marks no row', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TWO });
    const r = await renderComponent(
      element(doc, makeOps({ selection: { start: 2, end: 3, free: true } })),
    );
    expect(r.container.querySelector('[data-selected]')).toBeNull();
    await r.unmount();
  });

  it("a click on the row's ground puts the caret at the end of its text", async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TWO });
    const r = await renderComponent(element(doc, makeOps()));
    const row = rowOf(r.container, 'b');
    await r.step(() => row.click());
    const text = row.querySelector('textarea');
    expect(document.activeElement).toBe(text);
    expect(text.selectionStart).toBe(text.value.length);
    await r.unmount();
  });
});

// B7: a row emptied and left was put back without a word.
describe('a row emptied of its text', () => {
  it('is put back, and says a segment needs text', async () => {
    const doc = makeDoc({ body: 'the cat sat', tokens: TOKENS });
    doc.editAlignment = vi.fn(async () => true);
    const r = await renderComponent(element(doc, makeOps()));
    const text = r.container.querySelector('[data-segment-id="a"] textarea');
    await r.step(() => text.focus());
    await r.step(() => setValue(text, ''));
    await r.step(() => press(text, 'Enter'));
    expect(notifyError).toHaveBeenCalledWith(
      'A segment needs text. Delete it with the bin.',
      'Text not saved',
    );
    expect(doc.editAlignment).not.toHaveBeenCalled();
    expect(text.value).toBe('the');
    await r.unmount();
  });
});
