import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { pendingId, recordSettled } from '@ui/domain/pendingIds.js';
import { applyTextOps, gapsToOps, writerPolicy } from '@larc-iu/plaid-client';
import { settle } from '@/domain/test-helpers.js';
import { createPlaybackClock } from './playbackClock.js';

const clockAt = (time) => {
  const clock = createPlaybackClock();
  clock.set(time);
  return clock;
};

// The transcript rows against a fake document: what a row shows, what a
// keystroke writes, and where focus goes next. The real mutations are covered
// in mutations/alignment.js; here they are spies that succeed.

function makeDoc({ body, tokens }) {
  const listeners = new Set();
  return {
    body,
    isSaving: false,
    alignmentTokens: tokens,
    reviewable: (metadata) => writerPolicy(null).reviewable(metadata),
    knownSpeakers: ['Ana'],
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => 0,
    // A row's text write answers its outcome, as DocumentModel's does.
    cellWrite: (fn) =>
      Promise.resolve(fn()).then((value) =>
        value === false
          ? { landed: false, status: null, error: null, readBack: true }
          : { landed: true, value },
      ),
    editAlignment: vi.fn(async () => true),
    // What a row edit takes (IgtDocument.segmentEditLoss): nothing here.
    segmentEditLoss: vi.fn(() => ({
      stretches: [],
      loss: { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } },
    })),
    updateAlignmentSpeaker: vi.fn(async () => true),
    updateAlignmentBounds: vi.fn(async () => true),
    createAlignment: vi.fn(async () => true),
    // What a segment's trash with its text takes (IgtDocument.segmentDeleteLoss).
    segmentDeleteLoss: vi.fn(() => ({
      annotations: 0,
      links: 0,
      shortened: { annotations: 0, links: 0 },
    })),
  };
}

const makeOps = (over = {}) => ({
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
  autoPlayOnFocus: true,
  setAutoPlayOnFocus: vi.fn(),
  handleDeleteAlignment: vi.fn(),
  playbackRate: 1,
  handlePlaybackRateChange: vi.fn(),
  ...over,
  // Where playback is: the transcript reads it from the clock.
  clock: clockAt(over.currentTime ?? 0),
});

// Out of time order on purpose: the list must sort.
const TOKENS = [
  { id: 'b', begin: 4, end: 7, metadata: { timeBegin: 1.5, timeEnd: 3 } },
  { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.5, speaker: 'Ana' } },
];

// Type into a controlled field the way a user does: through the native setter
// (past React's value tracker) and an input event.
const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (el, key, init = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(ev);
  return ev;
};
// React's onBlur listens for `focusout` at the root, not the non-bubbling
// `blur`, so this is what moving focus away looks like to a component.
const blur = (el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

const element = (doc, ops, readOnly = false) => (
  <DocumentProvider value={{ doc, readOnly }}>
    <TranscriptList mediaOps={ops} readOnly={readOnly} />
  </DocumentProvider>
);

const rowTextareas = (root) => all(root, 'textarea[aria-label^="Segment"]');
const newTextarea = (root) => root.querySelector('textarea[aria-label="New segment text"]');
const timeGroup = (root, n, which) =>
  root.querySelector(`[role="group"][aria-label="Segment ${n} ${which}"]`);
const timeBox = (root, n, which, unit) =>
  root.querySelector(`input[aria-label="Segment ${n} ${which} ${unit}"]`);
// A row's start or end at rest: plain text, named with its value.
const timeText = (root, n, which) =>
  root.querySelector(`[role="button"][aria-label^="Segment ${n} ${which},"]`);
// A click on a time, as the mouse makes it: the press, then the click.
// The New segment row is drawn only while a new segment is being made: in a
// document with rows, a person reaches it by Enter in the last row.
const openNew = async (r) => {
  const texts = all(r.container, '[data-segment-id] textarea');
  const last = texts[texts.length - 1];
  await r.step(() => last.focus());
  await r.step(async () => {
    press(last, 'Enter');
    await settle();
  });
};
// Where the last row is an empty proposal, Enter in it goes nowhere: a
// stretch is marked on the timeline, which puts the caret in the row, and let
// go again, so the row stays for the caret alone, with no stretch.
const openNewByStretch = async (r, doc, ops) => {
  await r.rerender(element(doc, { ...ops, selection: { start: 4.5, end: 4.9, free: true } }));
  await r.rerender(element(doc, ops));
};
const clickTime = (root, n, which) => {
  const el = timeText(root, n, which);
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(down);
  el.click();
  return down;
};

describe('TranscriptList', () => {
  it('marks the row playback is in, following the clock', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ currentTime: 0.5 });
    const r = await renderComponent(element(doc, ops));
    const marked = () =>
      all(r.container, '[data-segment-id]')
        .filter((row) => row.className.includes('border-primary/60'))
        .map((row) => row.dataset.segmentId);
    expect(marked()).toEqual(['a']);
    await r.step(() => ops.clock.set(2));
    expect(marked()).toEqual(['b']);
    await r.step(() => ops.clock.set(5));
    expect(marked()).toEqual([]);
    await r.unmount();
  });

  // REV M5: a scroll of the rows by hand while playing was undone at the next
  // segment. It now holds until the next seek or play.
  it('stops following playback after a scroll by hand, until the next play', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ currentTime: 0.5 });
    const r = await renderComponent(element(doc, ops));
    const row = (id) => r.container.querySelector(`[data-segment-id="${id}"]`);
    const box = row('a').parentElement.closest('.overflow-y-auto');
    Object.defineProperty(box, 'clientHeight', { value: 100, configurable: true });
    // Row b sits 400 px down the box, out of sight.
    row('b').getBoundingClientRect = () => ({ top: 400 - box.scrollTop, height: 40 });
    box.getBoundingClientRect = () => ({ top: 0, height: 100 });
    box.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    box.scrollTop = 0;
    await r.step(() => ops.clock.set(2));
    expect(box.scrollTop).toBe(0);
    // Play again, and the rows follow.
    const media = document.createElement('video');
    document.body.appendChild(media);
    media.dispatchEvent(new Event('play'));
    media.remove();
    await r.step(() => ops.clock.set(0.5));
    await r.step(() => ops.clock.set(2));
    expect(box.scrollTop).toBe(375);
    await r.unmount();
  });

  // REV R2-N1: a click in the gap between rows stopped the following, as a
  // press on the scroll bar does.
  it('a press between rows is not a scroll by hand, one on the scroll bar is', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ currentTime: 0.5 });
    const r = await renderComponent(element(doc, ops));
    const row = (id) => r.container.querySelector(`[data-segment-id="${id}"]`);
    const box = row('a').parentElement.closest('.overflow-y-auto');
    Object.defineProperty(box, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(box, 'clientWidth', { value: 300, configurable: true });
    row('b').getBoundingClientRect = () => ({ top: 400 - box.scrollTop, height: 40 });
    box.getBoundingClientRect = () => ({ top: 0, left: 0, height: 100, width: 310 });
    const press = (clientX) =>
      box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX }));
    press(150);
    await r.step(() => ops.clock.set(2));
    expect(box.scrollTop).toBe(375);
    await r.step(() => ops.clock.set(0.5));
    // The reveal measures again for a few frames: let them pass.
    await r.step(() => new Promise((done) => setTimeout(done, 150)));
    box.scrollTop = 0;
    press(305);
    await r.step(() => ops.clock.set(2));
    expect(box.scrollTop).toBe(0);
    await r.unmount();
  });

  // A row entered by a press of the pointer was moved to its quarter under
  // the pointer: the click on its play button missed and the rows jumped.
  it('a row entered stays put when in view or pressed, and comes into view otherwise', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps({ currentTime: 0 })));
    const row = (id) => r.container.querySelector(`[data-segment-id="${id}"]`);
    const box = row('a').parentElement.closest('.overflow-y-auto');
    Object.defineProperty(box, 'clientHeight', { value: 100, configurable: true });
    box.getBoundingClientRect = () => ({ top: 0, height: 100 });
    const at = (top) => {
      row('b').getBoundingClientRect = () => ({ top: top - box.scrollTop, height: 40 });
      Object.defineProperty(row('b'), 'offsetHeight', { value: 40, configurable: true });
      box.scrollTop = 0;
    };
    const text = () => row('b').querySelector('textarea');
    const enter = async () => {
      await r.step(() => text().blur());
      await r.step(() => row('a').querySelector('textarea').focus());
      await r.step(() => text().focus());
    };
    // Wholly in view, half way down: it stays.
    at(50);
    await enter();
    expect(box.scrollTop).toBe(0);
    // Half out at the bottom, entered by a press on it: it stays.
    at(80);
    await r.step(() => row('a').querySelector('textarea').focus());
    await r.step(() => {
      text().dispatchEvent(new Event('pointerdown', { bubbles: true }));
      text().focus();
    });
    expect(box.scrollTop).toBe(0);
    await r.step(() => new Promise((done) => setTimeout(done, 20)));
    // The same row entered by the keyboard: a quarter of the way down.
    await enter();
    expect(box.scrollTop).toBe(55);
    await r.unmount();
  });

  it('lists segments in time order with millisecond times and the stored text', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    expect(rowTextareas(r.container).map((t) => t.value)).toEqual(['the', 'cat']);
    const times = all(r.container, '[data-time-edit]').map((g) => g.textContent);
    expect(times).toEqual(['0:00.000', '0:01.500', '0:01.500', '0:03.000']);
    // Plain text, no boxes, until a time is opened.
    expect(all(r.container, '[role="group"]')).toHaveLength(0);
    expect(timeText(r.container, 2, 'start').getAttribute('aria-label')).toBe(
      'Segment 2 start, 0:01.500',
    );
    expect(all(r.container, 'input[aria-label="Segment 1 speaker"]')[0].value).toBe('Ana');
    expect(r.container.textContent).toContain('2 segments');
    await r.unmount();
  });

  // The rows draw from the document before the recording has arrived, and a
  // play made on an element with no file is lost. The row's play waits, as
  // the player's transport does.
  it("a row's play is off until the recording has loaded", async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const plays = (root) =>
      all(root, 'button[aria-label="Play segment"]').map((b) => (b.disabled ? 'off' : 'on'));
    const r = await renderComponent(element(doc, makeOps({ mediaReady: false })));
    expect(plays(r.container)).toEqual(['off', 'off']);
    await r.rerender(element(doc, makeOps({ mediaReady: true })));
    expect(plays(r.container)).toEqual(['on', 'on']);
    await r.unmount();
  });

  it('moving into a row selects its stretch and plays it, unless play-on-focus is off', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    await r.step(() => rowTextareas(r.container)[1].focus());
    expect(ops.setSelection).toHaveBeenCalledWith(expect.objectContaining({ start: 1.5, end: 3 }));
    expect(ops.playRange).toHaveBeenCalledWith(expect.objectContaining({ start: 1.5, end: 3 }));
    await r.unmount();

    const quiet = makeOps({ autoPlayOnFocus: false });
    const r2 = await renderComponent(element(doc, quiet));
    await r2.step(() => rowTextareas(r2.container)[0].focus());
    expect(quiet.setSelection).toHaveBeenCalledWith(
      expect.objectContaining({ start: 0, end: 1.5 }),
    );
    expect(quiet.playRange).not.toHaveBeenCalled();
    await r2.unmount();
  });

  it('a timeline click on a segment lands in its row with the caret at the end, and plays it', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    await r.rerender(element(doc, makeOps({ segmentFocusRequest: { id: 'b', at: 1 } })));
    const second = rowTextareas(r.container)[1];
    expect(document.activeElement).toBe(second);
    expect(second.selectionStart).toBe(second.value.length);
    await r.unmount();
  });

  it('Shift+ArrowUp/Down changes the playback speed from inside a row', async () => {
    // The whole point of the transcript loop is that the hand never leaves the
    // keyboard, and speed was the one control with no key at all. Shift, like
    // the tab's other transport keys; Alt+Up/Down is the row move.
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ playbackRate: 1 });
    const r = await renderComponent(element(doc, ops));
    const second = rowTextareas(r.container)[1];
    await r.step(() => second.focus());

    const faster = press(second, 'ArrowUp', { shiftKey: true });
    expect(faster.defaultPrevented).toBe(true);
    expect(ops.handlePlaybackRateChange).toHaveBeenLastCalledWith(1.25);

    const slower = press(second, 'ArrowDown', { shiftKey: true });
    expect(slower.defaultPrevented).toBe(true);
    expect(ops.handlePlaybackRateChange).toHaveBeenLastCalledWith(0.75);

    // Ctrl/Cmd+Arrow is the platform's, and Alt+Arrow is a row move.
    ops.handlePlaybackRateChange.mockClear();
    press(second, 'ArrowUp', { ctrlKey: true });
    press(second, 'ArrowUp', { metaKey: true });
    expect(ops.handlePlaybackRateChange).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('Alt+ArrowUp/Down move between rows from anywhere in the row', async () => {
    // The bare arrows leave a row only from the ends of its text; Alt+Arrow is
    // the row move whatever the caret is doing, and from a time box too.
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    const [first, second] = rowTextareas(r.container);
    await r.step(() => {
      first.focus();
      first.setSelectionRange(1, 1); // mid-text
    });
    await r.step(async () => {
      press(first, 'ArrowDown', { altKey: true });
      await settle();
    });
    expect(document.activeElement).toBe(second);
    expect(ops.handlePlaybackRateChange).not.toHaveBeenCalled();

    await r.step(() => clickTime(r.container, 2, 'start'));
    const ms = timeBox(r.container, 2, 'start', 'milliseconds');
    await r.step(() => ms.focus());
    await r.step(async () => {
      press(ms, 'ArrowUp', { altKey: true });
      await settle();
    });
    expect(document.activeElement).toBe(first);
    await r.unmount();
  });

  it('Shift+Space in a row plays on within its segment (never from its start), and Ctrl+Space no longer does', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ autoPlayOnFocus: false });
    const r = await renderComponent(element(doc, ops));
    const second = rowTextareas(r.container)[1];
    await r.step(() => second.focus());
    const shifted = press(second, ' ', { code: 'Space', shiftKey: true });
    expect(shifted.defaultPrevented).toBe(true);
    // The resume-or-restart operation, not the seek-to-start one that
    // play-on-entry uses.
    expect(ops.playRangeFromHere).toHaveBeenCalledWith(
      expect.objectContaining({ start: 1.5, end: 3 }),
    );
    expect(ops.playRange).not.toHaveBeenCalled();
    const ctrl = press(second, ' ', { code: 'Space', ctrlKey: true });
    expect(ctrl.defaultPrevented).toBe(false);
    expect(ops.playRangeFromHere).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  // `isPlaying` is a picture of the element drawn on the next render after
  // its play or pause event, and a chord pressed before that render read the
  // old picture: it paused a recording already paused, and nothing played.
  it('Shift+Space reads whether the recording plays from the element, not from the last render', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const segment = { start: 1.5, end: 3 };
    const paused = makeOps({
      autoPlayOnFocus: false,
      isPlaying: true,
      playingNow: () => false,
      playingSelection: segment,
    });
    const r = await renderComponent(element(doc, paused));
    const second = rowTextareas(r.container)[1];
    await r.step(() => second.focus());
    press(second, ' ', { code: 'Space', shiftKey: true });
    expect(paused.pausePlayback).not.toHaveBeenCalled();
    expect(paused.playRangeFromHere).toHaveBeenCalledWith(expect.objectContaining(segment));
    await r.unmount();

    const playing = makeOps({
      autoPlayOnFocus: false,
      isPlaying: false,
      playingNow: () => true,
      playingSelection: segment,
    });
    const r2 = await renderComponent(element(doc, playing));
    const again = rowTextareas(r2.container)[1];
    await r2.step(() => again.focus());
    press(again, ' ', { code: 'Space', shiftKey: true });
    expect(playing.pausePlayback).toHaveBeenCalledTimes(1);
    expect(playing.playRangeFromHere).not.toHaveBeenCalled();
    await r2.unmount();
  });

  it('Alt+Enter in a row saves it, then splits its segment between the words at the caret; Alt+M merges it with the next', async () => {
    const doc = makeDoc({
      body: 'the big cat',
      tokens: [
        { id: 'a', begin: 0, end: 7, metadata: { timeBegin: 0, timeEnd: 1.5 } },
        { id: 'b', begin: 8, end: 11, metadata: { timeBegin: 1.5, timeEnd: 3 } },
      ],
    });
    const ops = makeOps({
      autoPlayOnFocus: false,
      handleSplitSegment: vi.fn(async () => true),
      handleMergeSegment: vi.fn(async () => true),
    });
    const r = await renderComponent(element(doc, ops));
    const first = rowTextareas(r.container)[0];
    await r.step(() => first.focus());
    // A change not saved yet, and the caret after its first word, past the
    // spaces the save trims off the front.
    await r.step(() => setValue(first, '  the bog'));
    await r.step(() => first.setSelectionRange(6, 6));
    let split;
    await r.step(async () => {
      split = press(first, 'Enter', { altKey: true });
      await settle();
    });
    expect(split.defaultPrevented).toBe(true);
    expect(doc.editAlignment).toHaveBeenCalledTimes(1);
    expect(ops.handleSplitSegment).toHaveBeenCalledWith('a', { offset: 4 });
    expect(doc.editAlignment.mock.invocationCallOrder[0]).toBeLessThan(
      ops.handleSplitSegment.mock.invocationCallOrder[0],
    );
    // Enter's own job, the move to the next row, is not done.
    expect(document.activeElement).toBe(first);

    await r.step(async () => {
      press(first, 'm', { altKey: true, code: 'KeyM' });
      await settle();
    });
    expect(ops.handleMergeSegment).toHaveBeenCalledWith('a');
    await r.unmount();
  });

  // ASTRA F2: the ribbon's Split cut the stored text, then the blur saved the
  // draft onto the left half. It goes by the row now, as Alt+Enter does.
  it('splits by the ribbon as by Alt+Enter: the row saved first, cut at the caret', async () => {
    const doc = makeDoc({
      body: 'the big cat',
      tokens: [
        { id: 'a', begin: 0, end: 7, metadata: { timeBegin: 0, timeEnd: 1.5 } },
        { id: 'b', begin: 8, end: 11, metadata: { timeBegin: 1.5, timeEnd: 3 } },
      ],
    });
    let reshapeRow = null;
    const ops = makeOps({
      autoPlayOnFocus: false,
      handleSplitSegment: vi.fn(async () => true),
      setReshapeRow: (fn) => {
        reshapeRow = fn;
      },
    });
    const r = await renderComponent(element(doc, ops));
    const first = rowTextareas(r.container)[0];
    await r.step(() => first.focus());
    await r.step(() => setValue(first, 'red swift fox'));
    await r.step(() => first.setSelectionRange(9, 9));
    let taken;
    await r.step(async () => {
      taken = reshapeRow('a', 'media.split');
      await settle();
    });
    expect(taken).toBe(true);
    expect(doc.editAlignment).toHaveBeenCalledTimes(1);
    expect(ops.handleSplitSegment).toHaveBeenCalledWith('a', { offset: 9 });
    expect(doc.editAlignment.mock.invocationCallOrder[0]).toBeLessThan(
      ops.handleSplitSegment.mock.invocationCallOrder[0],
    );
    // Refused, the save stops the split.
    doc.editAlignment.mockImplementation(async () => false);
    await r.step(() => setValue(first, 'red swift foxes'));
    await r.step(async () => {
      reshapeRow('a', 'media.split');
      await settle();
    });
    expect(ops.handleSplitSegment).toHaveBeenCalledTimes(1);
    expect(reshapeRow('zz', 'media.split')).toBe(false);
    await r.unmount();
  });

  it('Enter saves a changed row with its times and speaker, then moves to the next row', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const [first, second] = rowTextareas(r.container);
    await r.step(() => first.focus());
    await r.step(() => setValue(first, 'thee'));
    await r.step(async () => {
      press(first, 'Enter');
      await settle();
    });
    expect(doc.editAlignment).toHaveBeenCalledTimes(1);
    expect(doc.editAlignment).toHaveBeenCalledWith('a', {
      text: 'thee',
      timeBegin: 0,
      timeEnd: 1.5,
      speaker: 'Ana',
      edits: { over: 'the', gaps: expect.any(Array) },
      // What it was found to delete, and so asked nothing about.
      asked: { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } },
    });
    // The edits typed, over the stored text.
    const { gaps } = doc.editAlignment.mock.calls[0][1].edits;
    expect(applyTextOps('the', gapsToOps(gaps))).toBe('thee');
    expect(document.activeElement).toBe(second);
    await r.unmount();
  });

  // Every write shows before the server answers. A mutation that has shown
  // its edit has moved the document on (`dataVersion`), and the row moves on
  // with it: the server's answer is still out here, and never comes.
  describe('while the server has not answered', () => {
    const held = (doc) => {
      doc.dataVersion = 0;
      const show = () => {
        doc.dataVersion += 1;
        return new Promise(() => {});
      };
      doc.editAlignment = vi.fn(show);
      doc.updateAlignmentSpeaker = vi.fn(show);
      doc.createAlignment = vi.fn(show);
      return doc;
    };

    it('Enter on an edited row moves on at once', async () => {
      const doc = held(makeDoc({ body: 'the cat', tokens: TOKENS }));
      const r = await renderComponent(element(doc, makeOps()));
      const [first, second] = rowTextareas(r.container);
      await r.step(() => first.focus());
      await r.step(() => setValue(first, 'thee'));
      await r.step(async () => {
        press(first, 'Enter');
        await settle();
      });
      expect(doc.editAlignment).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(second);
      await r.unmount();
    });

    it('Enter on the last edited row moves into the new-segment row at once', async () => {
      const doc = held(makeDoc({ body: 'the cat', tokens: TOKENS }));
      const r = await renderComponent(element(doc, makeOps()));
      const last = rowTextareas(r.container)[1];
      await r.step(() => last.focus());
      await r.step(() => setValue(last, 'cats'));
      await r.step(async () => {
        press(last, 'Enter');
        await settle();
      });
      expect(doc.editAlignment).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(newTextarea(r.container));
      await r.unmount();
    });

    it('Enter on a relabelled speaker moves into the text at once', async () => {
      const doc = held(makeDoc({ body: 'the cat', tokens: TOKENS }));
      const r = await renderComponent(element(doc, makeOps()));
      const speaker = r.container.querySelector('input[aria-label="Segment 2 speaker"]');
      await r.step(() => speaker.focus());
      await r.step(() => setValue(speaker, 'Ben'));
      await r.step(async () => {
        press(speaker, 'Enter');
        await settle();
      });
      expect(doc.updateAlignmentSpeaker).toHaveBeenCalledWith('b', 'Ben');
      expect(document.activeElement).toBe(rowTextareas(r.container)[1]);
      await r.unmount();
    });

    it('an edit refused before it shows keeps the typing and the focus', async () => {
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      doc.dataVersion = 0;
      doc.editAlignment = vi.fn(async () => false);
      const r = await renderComponent(element(doc, makeOps()));
      const first = rowTextareas(r.container)[0];
      await r.step(() => first.focus());
      await r.step(() => setValue(first, 'thee'));
      await r.step(async () => {
        press(first, 'Enter');
        await settle();
      });
      expect(document.activeElement).toBe(first);
      expect(first.value).toBe('thee');
      await r.unmount();
    });
  });

  it('Enter on the last row moves into the new-segment row', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const last = rowTextareas(r.container)[1];
    await r.step(() => last.focus());
    await r.step(async () => {
      press(last, 'Enter');
      await settle();
    });
    expect(doc.editAlignment).not.toHaveBeenCalled(); // nothing changed, nothing written
    expect(document.activeElement).toBe(newTextarea(r.container));
    await r.unmount();
  });

  it('Down moves to the next row and Up to the previous, from the ends of the text', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const [first, second] = rowTextareas(r.container);
    await r.step(() => {
      first.focus();
      first.setSelectionRange(first.value.length, first.value.length);
    });
    await r.step(async () => {
      press(first, 'ArrowDown');
      await settle();
    });
    expect(document.activeElement).toBe(second);

    await r.step(() => second.setSelectionRange(0, 0));
    await r.step(async () => {
      press(second, 'ArrowUp');
      await settle();
    });
    expect(document.activeElement).toBe(first);
    // Navigating changed nothing, so nothing was written.
    expect(doc.editAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('leaves the arrows to the caret when it is not at the edge it would leave by', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const [first, second] = rowTextareas(r.container);
    await r.step(() => {
      first.focus();
      first.setSelectionRange(1, 1); // mid-text: Down belongs to the box
    });
    await r.step(async () => {
      press(first, 'ArrowDown');
      await settle();
    });
    expect(document.activeElement).toBe(first);

    // A held modifier is a seek chord, not a step.
    await r.step(() => first.setSelectionRange(first.value.length, first.value.length));
    await r.step(async () => {
      press(first, 'ArrowDown', { shiftKey: true });
      await settle();
    });
    expect(document.activeElement).toBe(first);
    expect(second).toBeTruthy();
    await r.unmount();
  });

  it('Down from the last row stays in it, Enter reaches the new-segment row, and Up comes back', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const last = rowTextareas(r.container)[1];
    await r.step(() => {
      last.focus();
      last.setSelectionRange(last.value.length, last.value.length);
    });
    await r.step(async () => {
      press(last, 'ArrowDown');
      await settle();
    });
    expect(document.activeElement).toBe(last);
    expect(newTextarea(r.container)).toBeNull();
    await r.step(async () => {
      press(last, 'Enter');
      await settle();
    });
    const fresh = newTextarea(r.container);
    expect(document.activeElement).toBe(fresh);

    await r.step(() => fresh.setSelectionRange(0, 0));
    await r.step(async () => {
      press(fresh, 'ArrowUp');
      await settle();
    });
    expect(document.activeElement).toBe(rowTextareas(r.container)[1]);
    await r.unmount();
  });

  it("a segment given another speaker lets go of the old speaker's proposals under it", async () => {
    const tokens = [
      { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 1, timeEnd: 3, speaker: 'Ana' } },
    ];
    const kept = [
      { timeBegin: 1, timeEnd: 3, speaker: 'Ana' },
      { timeBegin: 2, timeEnd: 4, speaker: 'Ben' },
      { timeBegin: 3, timeEnd: 5, speaker: 'Ana' },
    ];
    for (const [text, name] of [
      [null, 'Cleo'],
      ['dogs', ''],
    ]) {
      const doc = makeDoc({ body: 'the cat', tokens });
      doc.dataVersion = 0;
      doc.editAlignment = vi.fn(async () => {
        doc.dataVersion += 1;
        return true;
      });
      let regions = kept;
      const vad = { proposals: [], reshape: vi.fn((edit) => (regions = edit(regions))) };
      const r = await renderComponent(element(doc, makeOps({ vad })));
      const speaker = r.container.querySelector('input[aria-label="Segment 1 speaker"]');
      if (text) await r.step(() => setValue(rowTextareas(r.container)[0], text));
      await r.step(() => setValue(speaker, name));
      await r.step(async () => {
        press(speaker, 'Enter');
        await settle();
      });
      await r.step(async () => {
        rowTextareas(r.container)[0].blur();
        await settle();
      });
      expect(regions).toEqual(kept.slice(1));
      await r.unmount();
    }
  });

  it('a speaker-only change relabels the segment without rewriting its text', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const speaker = r.container.querySelector('input[aria-label="Segment 2 speaker"]');
    await r.step(() => setValue(speaker, 'Ben'));
    await r.step(async () => {
      press(speaker, 'Enter');
      await settle();
    });
    expect(doc.updateAlignmentSpeaker).toHaveBeenCalledWith('b', 'Ben');
    expect(doc.editAlignment).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(rowTextareas(r.container)[1]);
    await r.unmount();
  });

  it('Escape puts a row back, and an emptied row is put back rather than saved', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps()));
    const second = rowTextareas(r.container)[1];
    await r.step(() => setValue(second, 'dog'));
    expect(second.value).toBe('dog');
    await r.step(() => press(second, 'Escape'));
    expect(second.value).toBe('cat');

    await r.step(() => setValue(second, '   '));
    await r.step(async () => {
      press(second, 'Enter');
      await settle();
    });
    expect(doc.editAlignment).not.toHaveBeenCalled();
    expect(second.value).toBe('cat');
    await r.unmount();
  });

  it('the new-segment row with no segments asks for playback, not for a time past 0', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: [] });
    const r = await renderComponent(element(doc, makeOps({ currentTime: 0 })));
    expect(r.container.textContent).toContain('Play the recording or drag on the timeline.');
    expect(r.container.textContent).not.toContain('A new segment starts at');
    await r.unmount();
  });

  it('the new-segment row waits for playback to pass the last segment, then creates from its end', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps({ currentTime: 1.0 })));
    await openNew(r);
    expect(r.container.textContent).toContain('A new segment starts at 0:03.000');
    const fresh = newTextarea(r.container);
    await r.step(() => setValue(fresh, 'dog'));
    await r.step(async () => {
      press(fresh, 'Enter');
      await settle();
    });
    expect(doc.createAlignment).not.toHaveBeenCalled();

    await r.rerender(element(doc, makeOps({ currentTime: 4.2 })));
    expect(r.container.textContent).toContain('0:03.000 to 0:04.200 (playback)');
    expect(fresh.value).toBe('dog');
    await r.step(async () => {
      press(fresh, 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'dog',
      timeBegin: 3,
      timeEnd: 4.2,
      speaker: '',
    });
    expect(fresh.value).toBe('');
    await r.unmount();
  });

  it("the new segment ends at the recording's own clock, which may be ahead of the displayed one", async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ currentTime: 4.2, getCurrentTime: () => 4.37 });
    const r = await renderComponent(element(doc, ops));
    await openNew(r);
    const fresh = newTextarea(r.container);
    await r.step(() => setValue(fresh, 'dog'));
    await r.step(async () => {
      press(fresh, 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'dog',
      timeBegin: 3,
      timeEnd: 4.37,
      speaker: '',
    });
    await r.unmount();
  });

  it('two new segments refused together both come back to the row, in order', async () => {
    // The second is never sent once the first fails, so its text has nowhere
    // else to be.
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const answers = [];
    doc.createAlignment = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    const r = await renderComponent(element(doc, makeOps({ currentTime: 4.2 })));
    await openNew(r);
    const fresh = newTextarea(r.container);
    for (const text of ['one', 'two']) {
      await r.step(() => setValue(fresh, text));
      await r.step(async () => {
        press(fresh, 'Enter');
        await settle();
      });
    }
    expect(fresh.value).toBe('');
    await r.step(async () => {
      answers[0](false);
      answers[1](false);
      await settle();
    });
    expect(fresh.value).toBe('one two');
    await r.unmount();
  });

  it("keeps a new segment's row, and what is being typed into it, when the server's id arrives", async () => {
    const pending = pendingId();
    const tokens = [
      TOKENS[1],
      { id: pending, begin: 4, end: 7, metadata: { timeBegin: 1.5, timeEnd: 3 } },
    ];
    const doc = makeDoc({ body: 'the cat', tokens });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    const row = rowTextareas(r.container)[1];
    await r.step(() => row.focus());
    await r.step(() => setValue(row, 'cats'));

    recordSettled([[pending, 'seg-server']]);
    doc.alignmentTokens = [TOKENS[1], { ...tokens[1], id: 'seg-server' }];
    await r.rerender(element(doc, { ...ops }));
    expect(rowTextareas(r.container)[1]).toBe(row);
    expect(row.value).toBe('cats');
    expect(document.activeElement).toBe(row);
    await r.unmount();
  });

  it('with no segments the new-segment row starts at the beginning of the recording', async () => {
    const doc = makeDoc({ body: '', tokens: [] });
    const r = await renderComponent(element(doc, makeOps({ currentTime: 2.5 })));
    expect(r.container.textContent).toContain('No segments yet');
    expect(r.container.textContent).toContain('0:00.000 to 0:02.500 (playback)');
    await r.unmount();
  });

  describe('segment times', () => {
    it('typing into the milliseconds box and pressing Enter saves the boundary and closes the boxes', async () => {
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      const r = await renderComponent(element(doc, makeOps()));
      await r.step(() => clickTime(r.container, 2, 'end'));
      const ms = timeBox(r.container, 2, 'end', 'milliseconds');
      await r.step(() => ms.focus());
      await r.step(() => setValue(ms, '500'));
      expect(timeGroup(r.container, 2, 'end').dataset.value).toBe('0:03.500');
      await r.step(async () => {
        press(ms, 'Enter');
        await settle();
      });
      expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', { timeBegin: 1.5, timeEnd: 3.5 });
      // Closed, and the focus is in the row's text, where a click from
      // outside the row puts it back.
      expect(timeGroup(r.container, 2, 'end')).toBeNull();
      expect(document.activeElement).toBe(rowTextareas(r.container)[1]);
      await r.unmount();
    });

    it('a start typed as the end the row above shows is taken, for one speaker too', async () => {
      const tokens = [
        { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.49937, speaker: 'Ana' } },
        { id: 'b', begin: 4, end: 7, metadata: { timeBegin: 1.6, timeEnd: 3, speaker: 'Ana' } },
      ];
      const doc = makeDoc({ body: 'the cat', tokens });
      const r = await renderComponent(element(doc, makeOps()));
      await r.step(() => clickTime(r.container, 2, 'start'));
      const s = timeBox(r.container, 2, 'start', 'seconds');
      const ms = timeBox(r.container, 2, 'start', 'milliseconds');
      await r.step(() => setValue(s, '01'));
      await r.step(() => setValue(ms, '499'));
      await r.step(async () => {
        press(ms, 'Enter');
        await settle();
      });
      expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', {
        timeBegin: 1.49937,
        timeEnd: 3,
      });
      await r.unmount();
    });

    it('Up and Down step the box under the caret, carrying across boxes, and leaving saves', async () => {
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      const r = await renderComponent(element(doc, makeOps()));
      await r.step(() => clickTime(r.container, 2, 'end'));
      const ms = timeBox(r.container, 2, 'end', 'milliseconds');
      await r.step(() => ms.focus());
      await r.step(() => press(ms, 'ArrowUp'));
      expect(timeGroup(r.container, 2, 'end').dataset.value).toBe('0:03.010');
      await r.step(() => press(ms, 'ArrowDown', { shiftKey: true }));
      expect(timeGroup(r.container, 2, 'end').dataset.value).toBe('0:02.910');
      const s = timeBox(r.container, 2, 'end', 'seconds');
      await r.step(() => press(s, 'ArrowUp'));
      expect(timeGroup(r.container, 2, 'end').dataset.value).toBe('0:03.910');
      await r.step(async () => {
        ms.blur();
        await settle();
      });
      expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', {
        timeBegin: 1.5,
        timeEnd: 3.91,
      });
      await r.unmount();
    });

    it('Escape puts a time back and closes the boxes, and a letter never lands in a box', async () => {
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      const r = await renderComponent(element(doc, makeOps()));
      await r.step(() => clickTime(r.container, 2, 'start'));
      const s = timeBox(r.container, 2, 'start', 'seconds');
      await r.step(() => s.focus());
      const letter = press(s, 'x');
      expect(letter.defaultPrevented).toBe(true);
      await r.step(() => setValue(s, '02'));
      expect(timeGroup(r.container, 2, 'start').dataset.value).toBe('0:02.500');
      await r.step(async () => {
        press(s, 'Escape');
        await settle();
      });
      expect(timeGroup(r.container, 2, 'start')).toBeNull();
      expect(timeText(r.container, 2, 'start').textContent).toBe('0:01.500');
      expect(document.activeElement).toBe(rowTextareas(r.container)[1]);
      expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
      await r.unmount();
    });

    it('refuses a boundary that runs into the same speaker, past the recording, or past its own other end', async () => {
      const ana = TOKENS.map((tok) => ({
        ...tok,
        metadata: { ...tok.metadata, speaker: 'Ana' },
      }));
      const doc = makeDoc({ body: 'the cat', tokens: ana });
      const r = await renderComponent(element(doc, makeOps({ duration: 4 })));
      const tryValue = async ([n, which, unit], digits) => {
        if (!timeGroup(r.container, n, which)) await r.step(() => clickTime(r.container, n, which));
        const box = timeBox(r.container, n, which, unit);
        await r.step(() => box.focus());
        await r.step(() => setValue(box, digits));
        await r.step(async () => {
          press(box, 'Enter');
          await settle();
        });
      };
      // A refused Enter leaves the boxes open, the stored time back in them.
      // (0:01.500 typed as 0:00.500: 01 in the seconds would be no change.)
      await tryValue([2, 'start', 'seconds'], '00'); // before the first ends (1.5)
      expect(timeGroup(r.container, 2, 'start').dataset.value).toBe('0:01.500');
      await tryValue([1, 'end', 'seconds'], '02'); // into the second (starts 1.5)
      expect(timeGroup(r.container, 1, 'end').dataset.value).toBe('0:01.500');
      await tryValue([2, 'end', 'seconds'], '05'); // past a 4 s recording
      await tryValue([2, 'end', 'seconds'], '01'); // no length left
      expect(timeGroup(r.container, 2, 'end').dataset.value).toBe('0:03.000');
      expect(timeGroup(r.container, 2, 'end').contains(document.activeElement)).toBe(true);
      expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
      await r.unmount();
    });

    // An unlabelled segment may come to overlap: the write gives the
    // placeholder speakers (placeholderSpeakers.js).
    it('lets a boundary run into a neighbour when one of the two has no speaker', async () => {
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      const r = await renderComponent(element(doc, makeOps({ duration: 4 })));
      // Ana's end, 1.500, typed to 2.500, into the unlabelled 1.5 to 3 s.
      await r.step(() => clickTime(r.container, 1, 'end'));
      const box = timeBox(r.container, 1, 'end', 'seconds');
      await r.step(() => box.focus());
      await r.step(() => setValue(box, '02'));
      await r.step(async () => {
        press(box, 'Enter');
        await settle();
      });
      expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a', { timeBegin: 0, timeEnd: 2.5 });
      await r.unmount();
    });
  });

  it('read-only shows the transcript with play buttons but no inputs and no new-segment row', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, makeOps(), true));
    expect(all(r.container, 'textarea')).toHaveLength(0);
    expect(all(r.container, 'input')).toHaveLength(0);
    expect(texts(r.container, '[data-segment-id] p')).toEqual(['the', 'cat']);
    expect(all(r.container, 'button[aria-label="Play segment"]')).toHaveLength(2);
    expect(all(r.container, 'button[aria-label="Delete segment"]')).toHaveLength(0);
    await r.unmount();
  });

  it('with no recording, timed rows are shown read-only with no play controls (ruling 26)', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(
      <DocumentProvider value={{ doc, readOnly: false }}>
        <TranscriptList mediaOps={makeOps()} readOnly playback={false} />
      </DocumentProvider>,
    );
    expect(texts(r.container, '[data-segment-id] p')).toEqual(['the', 'cat']);
    expect(all(r.container, 'textarea')).toHaveLength(0);
    expect(all(r.container, 'button[aria-label="Play segment"]')).toHaveLength(0);
    expect(r.container.querySelector('[role="switch"]')).toBeNull();
    expect(r.container.textContent).not.toContain('Play segment on entry');
    await r.unmount();
  });

  // The trash takes the segment AND its text, unless annotations are built on
  // that text, in which case it asks in place. The old confirm dialog asked
  // every time, and its default kept the text, which left the segment's
  // utterance behind in the baseline whenever the box went unticked.
  describe('deleting a segment from its row', () => {
    const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const trashOf = (container, id) =>
      container.querySelector(`[data-segment-id="${id}"] button[aria-label="Delete segment"]`);

    it('goes straight through, text included, when nothing is annotated', async () => {
      const ops = makeOps();
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      const r = await renderComponent(element(doc, ops));
      click(trashOf(r.container, 'a'));
      await settle();
      expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('a', {
        deleteText: true,
        asked: expect.objectContaining({ annotations: 0, links: 0 }),
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await r.unmount();
    });

    it('asks in place when the text carries annotations, and can keep the text', async () => {
      const ops = makeOps();
      const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
      // One annotation on the text, and a link the delete only shortens.
      doc.segmentDeleteLoss.mockReturnValue({
        annotations: 1,
        links: 0,
        shortened: { annotations: 0, links: 1 },
      });
      const r = await renderComponent(element(doc, ops));
      click(trashOf(r.container, 'a'));
      await settle();
      expect(ops.handleDeleteAlignment).not.toHaveBeenCalled();
      const pop = document.querySelector('[role="dialog"]');
      expect(doc.segmentDeleteLoss).toHaveBeenCalledWith('a');
      expect(pop.textContent).toContain('1 annotation on this text. Shortens 1 vocabulary link.');
      click([...pop.querySelectorAll('button')].find((b) => b.textContent === 'Keep text'));
      await settle();
      expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('a', { deleteText: false });
      await r.unmount();
    });
  });

  // The Analyze grid's marks on the words (segmentMark.js): violet dashed for
  // a machine's unchecked segment, heavier under the confidence threshold,
  // and plain once checked. The tooltip is the grid's, naming the accept key.
  it("a machine-made segment's words wear the Analyze grid's marks", async () => {
    const tokens = [
      { id: 'm', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1, prov: 'inferred' } },
      {
        id: 'd',
        begin: 4,
        end: 7,
        metadata: { timeBegin: 1, timeEnd: 2, prov: 'inferred', provProb: 0.3 },
      },
      {
        id: 'c',
        begin: 8,
        end: 11,
        metadata: { timeBegin: 2, timeEnd: 3, prov: 'inferred', provConfirmed: true },
      },
      { id: 'h', begin: 12, end: 15, metadata: { timeBegin: 3, timeEnd: 4 } },
    ];
    const doc = makeDoc({ body: 'the cat sat mat', tokens });
    const r = await renderComponent(element(doc, makeOps()));
    const [m, d, c, h] = rowTextareas(r.container);
    expect([...m.classList]).toContain('plaid-prov--machine');
    expect([...m.classList]).not.toContain('plaid-prov--doubtful');
    expect(m.title).toBe(
      'the: machine-made, unverified. Edit to fix, Ctrl+Enter to accept it as is',
    );
    expect([...d.classList]).toEqual(
      expect.arrayContaining(['plaid-prov--machine', 'plaid-prov--doubtful']),
    );
    expect(d.title).toBe(
      'cat: machine-made, unverified, 30% confident. Edit to fix, Ctrl+Enter to accept it as is',
    );
    for (const plain of [c, h]) {
      expect(plain.className).not.toMatch(/plaid-prov/);
      expect(plain.title).toBe('');
    }
    expect(r.container.textContent).not.toContain('machine');
    await r.unmount();
  });
});

// Speech detection's proposals share this list with the real segments. What
// matters is that they sit in time order, hold nothing until typed into, and
// go through the same createAlignment a hand-drawn segment does.
// ASTRA F8: rows that start at the same time (cross-talk) are each a step
// for Enter and the arrows, in the order the transcript shows them.
describe('stepping through rows that start together', () => {
  const TOGETHER = [
    { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 10, timeEnd: 12, speaker: 'Ana' } },
    { id: 'b', begin: 4, end: 7, metadata: { timeBegin: 10, timeEnd: 13, speaker: 'Bo' } },
    { id: 'c', begin: 8, end: 11, metadata: { timeBegin: 14, timeEnd: 15, speaker: 'Ana' } },
  ];
  const shownIds = (root) => all(root, '[data-segment-id]').map((row) => row.dataset.segmentId);
  const textOf = (root, id) => root.querySelector(`[data-segment-id="${id}"] textarea`);

  it('Enter goes to the row below, then back up with the arrow', async () => {
    const doc = makeDoc({ body: 'aaa bbb ccc', tokens: TOGETHER });
    const r = await renderComponent(element(doc, makeOps({ autoPlayOnFocus: false })));
    const order = shownIds(r.container);
    expect(order).toHaveLength(3);
    const [first, second, third] = order;
    await r.step(() => textOf(r.container, first).focus());
    await r.step(async () => {
      press(textOf(r.container, first), 'Enter');
      await settle();
    });
    expect(document.activeElement).toBe(textOf(r.container, second));
    await r.step(async () => {
      press(textOf(r.container, second), 'Enter');
      await settle();
    });
    expect(document.activeElement).toBe(textOf(r.container, third));
    const up = textOf(r.container, third);
    up.setSelectionRange(0, 0);
    await r.step(async () => {
      press(up, 'ArrowUp');
      await settle();
    });
    expect(document.activeElement).toBe(textOf(r.container, second));
    await r.unmount();
  });
});

// REV-ASTRAFIX M1: a click on a row's play button entered the row, which
// with Play segment on entry played it, and the click then paused it.
describe("a row's buttons", () => {
  it('enter nothing: play plays once, with Play segment on entry', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ autoPlayOnFocus: true });
    const r = await renderComponent(element(doc, ops));
    const play = r.container.querySelector('[data-segment-id="b"] button[aria-label^="Play"]');
    await r.step(() => {
      play.focus();
      play.click();
    });
    expect(ops.playRange).not.toHaveBeenCalled();
    expect(ops.setSelection).not.toHaveBeenCalled();
    expect(ops.playRangeFromHere).toHaveBeenCalledTimes(1);
    await r.unmount();
  });
});

// ASTRA note 2: a row's speaker and text are one row. Entering it by the
// speaker selects it, and moving on to its text plays nothing again.
describe('entering a row by its speaker', () => {
  it('selects the row, and Tab to its text does not play it again', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = makeOps({ autoPlayOnFocus: true });
    const r = await renderComponent(element(doc, ops));
    const speaker = r.container.querySelector('input[aria-label="Segment 2 speaker"]');
    await r.step(() => speaker.focus());
    expect(ops.setSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'segment', id: 'b' }),
    );
    expect(ops.playRange).toHaveBeenCalledTimes(1);
    await r.step(() => rowTextareas(r.container)[1].focus());
    expect(ops.playRange).toHaveBeenCalledTimes(1);
    await r.unmount();
  });
});

describe('TranscriptList proposals', () => {
  const PROPOSALS = [
    { id: 'vad-1', timeBegin: 0.75, timeEnd: 1.4 },
    { id: 'vad-2', timeBegin: 3.2, timeEnd: 4.0 },
  ];
  const withVad = (over = {}) =>
    makeOps({
      vad: { proposals: PROPOSALS, dismiss: vi.fn(), ...over },
    });
  const proposalRows = (root) => all(root, '[data-vad-proposal-row]');
  const proposalText = (root, id) => root.querySelector(`[data-vad-proposal-row="${id}"] textarea`);

  it('places each proposal in time order among the segments', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    // Segment a [0, 1.5], proposal 1 at 0.75, segment b [1.5, 3], proposal 2 at 3.2.
    const kinds = all(r.container, '[data-segment-id]').map((row) =>
      row.hasAttribute('data-vad-proposal-row') ? 'proposal' : 'segment',
    );
    expect(kinds).toEqual(['segment', 'proposal', 'segment', 'proposal']);
    expect(proposalRows(r.container)).toHaveLength(2);
    // The count in the header is about real segments, not proposals.
    expect(r.container.textContent).toContain('2 segments');
  });

  it('shows a proposal empty, and writes nothing until it is typed into', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-1');
    expect(box.value).toBe('');
    press(box, 'Enter');
    await settle();
    expect(doc.createAlignment).not.toHaveBeenCalled();
  });

  it('creates a segment with the proposed times when one is typed into', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-2');
    setValue(box, '  a new utterance  ');
    press(box, 'Enter');
    await settle();
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'a new utterance',
      timeBegin: 3.2,
      timeEnd: 4.0,
      speaker: '',
    });
  });

  it('text typed before the speaker waits for it, and is saved with it when the row is left', async () => {
    // A document of its own, so the speaker saved here is no default for the
    // tests after it.
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'waits-for-speaker' };
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-2');
    const speaker = r.container.querySelector('[data-vad-proposal-row="vad-2"] input[list]');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'yes'));
    await r.step(async () => {
      speaker.focus();
      await settle();
    });
    expect(doc.createAlignment).not.toHaveBeenCalled();
    await r.step(() => setValue(speaker, 'Ben'));
    await r.step(async () => {
      proposalText(r.container, 'vad-1').focus();
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledExactlyOnceWith({
      text: 'yes',
      timeBegin: 3.2,
      timeEnd: 4.0,
      speaker: 'Ben',
    });
    await r.unmount();
  });

  it('hands what was played of a proposal to the segment it makes', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    doc.createAlignment = vi.fn(async ({ timeBegin, timeEnd }) => {
      doc.alignmentTokens = [
        ...doc.alignmentTokens,
        { id: 'made', begin: 7, end: 9, metadata: { timeBegin, timeEnd } },
      ];
      return true;
    });
    const ops = { ...withVad(), playedAs: vi.fn() };
    const r = await renderComponent(element(doc, ops));
    const box = proposalText(r.container, 'vad-2');
    setValue(box, 'yes');
    press(box, 'Enter');
    await settle();
    expect(ops.playedAs).toHaveBeenCalledExactlyOnceWith('vad-2', 'made');
    await r.unmount();
  });

  it('a proposal with a speaker makes a segment with that speaker', async () => {
    // A document of its own, so the speaker saved here is no default for the
    // tests after it.
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'proposal-speaker' };
    const r = await renderComponent(
      element(doc, withVad({ proposals: [{ ...PROPOSALS[1], speaker: 'Ana' }] })),
    );
    expect(r.container.querySelector('[data-vad-proposal-row="vad-2"] input[list]').value).toBe(
      'Ana',
    );
    const box = proposalText(r.container, 'vad-2');
    setValue(box, 'hers');
    press(box, 'Enter');
    await settle();
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'hers',
      timeBegin: 3.2,
      timeEnd: 4.0,
      speaker: 'Ana',
    });
  });

  it('a proposal that gains a speaker at the same time shows and saves that speaker', async () => {
    // The bug this guards: Identify speakers hands back a region with its
    // times kept, so its row stays mounted, and the row kept the speaker it
    // started with and saved the segment with it.
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'proposal-gains-speaker' };
    const r = await renderComponent(element(doc, withVad({ proposals: [PROPOSALS[1]] })));
    await r.rerender(
      element(doc, withVad({ proposals: [{ ...PROPOSALS[1], id: 'vad-9', speaker: 'Ana' }] })),
    );
    expect(r.container.querySelector('[data-vad-proposal-row="vad-9"] input[list]').value).toBe(
      'Ana',
    );
    const box = proposalText(r.container, 'vad-9');
    setValue(box, 'hers');
    press(box, 'Enter');
    await settle();
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'hers',
      timeBegin: 3.2,
      timeEnd: 4.0,
      speaker: 'Ana',
    });
  });

  it('saves what was typed into a proposal when focus leaves it', async () => {
    // The bug this guards: a proposal took Enter and nothing else, so text
    // typed into one and then navigated away from went silently: the row is
    // not data, so nothing was there to warn about losing.
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-1');
    setValue(box, 'heard this much');
    await r.step(() => blur(box));
    await settle();
    expect(doc.createAlignment).toHaveBeenCalledWith({
      text: 'heard this much',
      timeBegin: 0.75,
      timeEnd: 1.4,
      speaker: '',
    });
  });

  it('does not create anything from a proposal nobody typed into', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-1');
    await r.step(() => blur(box));
    await settle();
    expect(doc.createAlignment).not.toHaveBeenCalled();
  });

  it('Enter on a typed proposal moves on at once, before the server answers', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    doc.dataVersion = 0;
    doc.createAlignment = vi.fn(() => {
      doc.dataVersion += 1;
      return new Promise(() => {});
    });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-2');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'heard'));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(newTextarea(r.container));
    await r.unmount();
  });

  // ASTRA F5: a proposal row still shown after its text made a segment (a
  // segment of another speaker leaves it standing) took no more typing.
  it('takes new typing in a proposal row that stays after its accept', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-2');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'one'));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
    expect(box.value).toBe('');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'two'));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(2);
    expect(doc.createAlignment).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'two' }));
    await r.unmount();
  });

  // REV-ASTRAFIX S1: the accept draws the list without the proposal before
  // the step, which then found no row to step from and left the focus on
  // the page.
  it('Enter in a proposal goes to the next row once its accept has drawn it as a segment', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = withVad();
    const r = await renderComponent(element(doc, ops));
    doc.createAlignment = vi.fn(async () => {
      // The optimistic write shows before the accept answers.
      await r.rerender(element(doc, withVad({ proposals: [PROPOSALS[1]] })));
      return true;
    });
    const box = proposalText(r.container, 'vad-1');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'one'));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
    // Segment b starts at 1.5, the first row after 0.75.
    expect(document.activeElement).toBe(rowTextareas(r.container)[1]);
    await r.unmount();
  });

  // A second proposal starting at the same millisecond was passed over: the
  // step after the redraw went by time to the first row starting after the
  // accepted one. The rows as they were at the key say which row is below.
  it('Enter in a proposal goes to the next one starting at the same time, after the redraw', async () => {
    const together = [
      { id: 'vad-ana', timeBegin: 2, timeEnd: 4, speaker: 'Ana' },
      { id: 'vad-bo', timeBegin: 2, timeEnd: 5, speaker: 'Bo' },
      { id: 'vad-ana-2', timeBegin: 7, timeEnd: 8, speaker: 'Ana' },
    ];
    const doc = makeDoc({ body: '', tokens: [] });
    const ops = makeOps({ vad: { proposals: together, dismiss: vi.fn() } });
    const r = await renderComponent(element(doc, ops));
    doc.createAlignment = vi.fn(async () => {
      // Shown at once: Ana's segment, which hides her proposal.
      doc.body = 'one';
      doc.alignmentTokens = [
        { id: 'seg-ana', begin: 0, end: 3, metadata: { timeBegin: 2, timeEnd: 4, speaker: 'Ana' } },
      ];
      await r.rerender(
        element(doc, makeOps({ vad: { proposals: together.slice(1), dismiss: vi.fn() } })),
      );
      return true;
    });
    const box = proposalText(r.container, 'vad-ana');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'one'));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(proposalText(r.container, 'vad-bo'));
    await r.unmount();
  });

  it('saves a proposal once, though Enter is followed by the blur it causes', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-2');
    setValue(box, 'said once');
    press(box, 'Enter');
    await settle();
    await r.step(() => blur(box));
    await settle();
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
  });

  it('plays the proposed stretch on entry, like a segment row', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = withVad();
    const r = await renderComponent(element(doc, ops));
    await r.step(() => proposalText(r.container, 'vad-1').focus());
    expect(ops.setSelection).toHaveBeenCalledWith(
      expect.objectContaining({ start: 0.75, end: 1.4 }),
    );
    expect(ops.playRange).toHaveBeenCalledWith(expect.objectContaining({ start: 0.75, end: 1.4 }));
  });

  it('discards a proposal without touching the document', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = withVad();
    const r = await renderComponent(element(doc, ops));
    r.container
      .querySelector(
        '[data-vad-proposal-row="vad-1"] button[aria-label="Discard proposed segment"]',
      )
      .click();
    await settle();
    expect(ops.vad.dismiss).toHaveBeenCalledWith('vad-1');
    expect(doc.createAlignment).not.toHaveBeenCalled();
  });

  it('shows a reader the proposals, with nothing to write by', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = withVad({ proposals: [{ ...PROPOSALS[0], speaker: 'Bo' }, PROPOSALS[1]] });
    const r = await renderComponent(element(doc, ops, true));
    expect(all(r.container, '[data-segment-id]').map((row) => row.dataset.segmentId)).toEqual([
      'a',
      'vad-1',
      'b',
      'vad-2',
    ]);
    const [first] = proposalRows(r.container);
    expect(first.textContent).toBe('0:00.7500:01.400BoProposed segment');
    expect(first.className).toContain('border-dashed');
    expect(all(first, 'input, textarea')).toHaveLength(0);
    expect(all(first, 'button').map((b) => b.getAttribute('aria-label'))).toEqual(['Play segment']);

    // Its button plays it, and no key there or click on it writes.
    const play = first.querySelector('button');
    await r.step(() => play.click());
    expect(ops.playRangeFromHere).toHaveBeenCalledWith({ start: 0.75, end: 1.4, id: 'vad-1' });
    await r.step(async () => {
      first.click();
      play.focus();
      press(play, 'Delete', { code: 'Delete', altKey: true });
      press(play, 'Enter', { code: 'Enter', altKey: true });
      press(play, 'm', { code: 'KeyM', altKey: true });
      press(play, 'F2', { code: 'F2' });
      await settle();
    });
    expect(ops.vad.dismiss).not.toHaveBeenCalled();
    expect(doc.createAlignment).not.toHaveBeenCalled();
    expect(all(r.container, '[data-time-editor], textarea')).toHaveLength(0);
    await r.unmount();
  });

  it('selects and plays for a reader the proposal the timeline asks for', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = withVad();
    const r = await renderComponent(element(doc, ops, true));
    await r.rerender(element(doc, { ...ops, segmentFocusRequest: { id: 'vad-1' } }, true));
    expect(ops.setSelection).toHaveBeenCalledWith(expect.objectContaining({ id: 'vad-1' }));
    expect(ops.playRange).toHaveBeenCalledWith(expect.objectContaining({ id: 'vad-1' }));
    await r.unmount();
  });

  it('lists no proposals in a document with no recording', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(
      <DocumentProvider value={{ doc, readOnly: false }}>
        <TranscriptList mediaOps={withVad()} readOnly playback={false} />
      </DocumentProvider>,
    );
    expect(proposalRows(r.container)).toHaveLength(0);
    await r.unmount();
  });

  // Alt+Enter and Alt+M in a proposal split it at playback or merge it with
  // the next row, as they do a segment's.
  it('splits and merges an empty proposal from its row', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const ops = withVad({});
    ops.handleSplitSegment = vi.fn(async () => true);
    ops.handleMergeSegment = vi.fn(async () => true);
    const r = await renderComponent(element(doc, ops));
    const box = proposalText(r.container, 'vad-1');
    await r.step(() => box.focus());
    await r.step(async () => {
      press(box, 'Enter', { code: 'Enter', altKey: true });
      await settle();
    });
    expect(ops.handleSplitSegment).toHaveBeenCalledWith('vad-1', { offset: null });
    await r.step(async () => {
      press(box, 'm', { code: 'KeyM', altKey: true });
      await settle();
    });
    expect(ops.handleMergeSegment).toHaveBeenCalledWith('vad-1');
    expect(doc.createAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('saves a typed proposal first, then splits the segment it made at the caret', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    doc.createAlignment = vi.fn(async ({ timeBegin, timeEnd }) => {
      doc.alignmentTokens = [
        ...doc.alignmentTokens,
        { id: 'made', begin: 8, end: 15, metadata: { timeBegin, timeEnd } },
      ];
      return true;
    });
    const ops = withVad({});
    ops.handleSplitSegment = vi.fn(async () => true);
    const r = await renderComponent(element(doc, ops));
    const box = proposalText(r.container, 'vad-2');
    await r.step(() => box.focus());
    await r.step(() => setValue(box, 'big dog'));
    box.setSelectionRange(4, 4);
    await r.step(async () => {
      press(box, 'Enter', { code: 'Enter', altKey: true });
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
    expect(ops.handleSplitSegment).toHaveBeenCalledWith('made', { offset: 4 });
    await r.unmount();
  });

  // A proposal's row is the row of where it starts: split, its first half
  // keeps the row and its focus, as a segment's left half does.
  it('keeps the focus in the row of the first half after a split', async () => {
    const doc = makeDoc({ body: 'the cat', tokens: TOKENS });
    const r = await renderComponent(element(doc, withVad()));
    const box = proposalText(r.container, 'vad-2');
    await r.step(() => box.focus());
    const halves = [
      { id: 'vad-3.200-3.600', timeBegin: 3.2, timeEnd: 3.6 },
      { id: 'vad-3.600-4.000', timeBegin: 3.6, timeEnd: 4.0 },
    ];
    await r.rerender(element(doc, withVad({ proposals: [PROPOSALS[0], ...halves] })));
    expect(document.activeElement).toBe(box);
    expect(box.closest('[data-vad-proposal-row]').getAttribute('data-vad-proposal-row')).toBe(
      'vad-3.200-3.600',
    );
    await r.unmount();
  });
});

// A new segment starts with the speaker of the segment saved last in the same
// document (H7-5): one value for the whole session prefilled a speaker typed
// in one document into every new segment of the next.
describe('the speaker a new segment starts with', () => {
  const open = async (doc, ops) => {
    const r = await renderComponent(element(doc, ops));
    await openNewByStretch(r, doc, ops);
    return r;
  };
  const speakerOf = (root) => root.querySelector('input[aria-label="New segment speaker"]').value;
  const saveNew = async (r, text, speaker) => {
    const sp = r.container.querySelector('input[aria-label="New segment speaker"]');
    await r.step(() => setValue(sp, speaker));
    const box = newTextarea(r.container);
    await r.step(() => setValue(box, text));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
    });
  };

  it('is the one saved last in this document, and a document with none saved starts with none', async () => {
    const a = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'sticky-a' };
    const b = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'sticky-b' };
    const r = await open(a, makeOps({ currentTime: 5 }));
    expect(speakerOf(r.container)).toBe('');
    await saveNew(r, 'dog', 'Zed');
    expect(a.createAlignment).toHaveBeenCalledWith(expect.objectContaining({ speaker: 'Zed' }));
    await r.unmount();

    const other = await open(b, makeOps({ currentTime: 5 }));
    expect(speakerOf(other.container)).toBe('');
    await other.unmount();

    const again = await open(a, makeOps({ currentTime: 5 }));
    expect(speakerOf(again.container)).toBe('Zed');
    await again.unmount();
  });

  it('follows a segment saved from a proposal at once, in the new-segment row and in the other proposals', async () => {
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'sticky-c' };
    const ops = makeOps({
      currentTime: 5,
      vad: {
        proposals: [
          { id: 'vad-1', timeBegin: 3.2, timeEnd: 3.6 },
          { id: 'vad-2', timeBegin: 3.8, timeEnd: 4.4 },
        ],
        dismiss: vi.fn(),
      },
    });
    const r = await open(doc, ops);
    const row = (id) => r.container.querySelector(`[data-vad-proposal-row="${id}"]`);
    await r.step(() => setValue(row('vad-1').querySelector('input'), 'Ana'));
    await r.step(() => setValue(row('vad-1').querySelector('textarea'), 'hers'));
    await r.step(async () => {
      press(row('vad-1').querySelector('textarea'), 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledWith(expect.objectContaining({ speaker: 'Ana' }));
    expect(row('vad-2').querySelector('input').value).toBe('Ana');
    // The accept moved on to vad-2, so the empty New segment row went. Reached
    // again, it offers Ana.
    expect(newTextarea(r.container)).toBeNull();
    await openNewByStretch(r, doc, ops);
    expect(speakerOf(r.container)).toBe('Ana');
    await r.unmount();
  });

  // The boxes follow a save made elsewhere only until a person types into
  // them (REV-FX-H7-1): a speaker typed by hand was replaced by the next
  // segment's, and stored that way.
  it('keeps a speaker typed by hand when another segment is saved, and saves with it', async () => {
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'sticky-d' };
    const ops = makeOps({
      currentTime: 5,
      vad: {
        proposals: [
          { id: 'vad-1', timeBegin: 3.2, timeEnd: 3.6 },
          { id: 'vad-2', timeBegin: 3.8, timeEnd: 4.4 },
        ],
        dismiss: vi.fn(),
      },
    });
    const r = await open(doc, ops);
    const row = (id) => r.container.querySelector(`[data-vad-proposal-row="${id}"]`);
    const newSpeaker = () => r.container.querySelector('input[aria-label="New segment speaker"]');
    await r.step(() => setValue(row('vad-2').querySelector('input'), 'Ben'));
    await r.step(() => setValue(newSpeaker(), 'Cy'));
    await r.step(() => setValue(row('vad-1').querySelector('input'), 'Kim'));
    await r.step(() => setValue(row('vad-1').querySelector('textarea'), 'hers'));
    await r.step(async () => {
      press(row('vad-1').querySelector('textarea'), 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenLastCalledWith(
      expect.objectContaining({ speaker: 'Kim' }),
    );
    expect(row('vad-2').querySelector('input').value).toBe('Ben');
    expect(speakerOf(r.container)).toBe('Cy');

    await r.step(() => setValue(row('vad-2').querySelector('textarea'), 'his'));
    await r.step(async () => {
      press(row('vad-2').querySelector('textarea'), 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenLastCalledWith(
      expect.objectContaining({ speaker: 'Ben' }),
    );
    // Still the one typed, after a second save elsewhere.
    expect(speakerOf(r.container)).toBe('Cy');
    await r.unmount();
  });

  // A proposal found on one channel is that channel's: when the channel has
  // no speaker, it starts with none, not with the speaker saved last.
  it('is not given to a proposal from a channel with no speaker', async () => {
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'sticky-f' };
    const ops = makeOps({
      currentTime: 5,
      vad: {
        proposals: [
          { id: 'vad-1', timeBegin: 3.2, timeEnd: 3.6, channel: 1 },
          { id: 'vad-2', timeBegin: 3.8, timeEnd: 4.4 },
        ],
        dismiss: vi.fn(),
      },
    });
    const r = await open(doc, ops);
    const row = (id) => r.container.querySelector(`[data-vad-proposal-row="${id}"]`);
    await saveNew(r, 'dog', 'Cy');
    expect(row('vad-2').querySelector('input').value).toBe('Cy');
    expect(row('vad-1').querySelector('input').value).toBe('');
    await r.step(() => setValue(row('vad-1').querySelector('textarea'), 'hers'));
    await r.step(async () => {
      press(row('vad-1').querySelector('textarea'), 'Enter');
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ speaker: 'Cy' }),
    );
    await r.unmount();
  });

  it('follows the next save again once the row typed into has made its segment', async () => {
    const doc = { ...makeDoc({ body: 'the cat', tokens: TOKENS }), id: 'sticky-e' };
    const ops = makeOps({
      currentTime: 5,
      vad: { proposals: [{ id: 'vad-1', timeBegin: 3.2, timeEnd: 3.6 }], dismiss: vi.fn() },
    });
    const r = await open(doc, ops);
    const row = (id) => r.container.querySelector(`[data-vad-proposal-row="${id}"]`);
    await saveNew(r, 'dog', 'Cy');
    expect(speakerOf(r.container)).toBe('Cy');
    await r.step(() => setValue(row('vad-1').querySelector('input'), 'Kim'));
    await r.step(() => setValue(row('vad-1').querySelector('textarea'), 'hers'));
    await r.step(async () => {
      press(row('vad-1').querySelector('textarea'), 'Enter');
      await settle();
    });
    expect(speakerOf(r.container)).toBe('Kim');
    await r.unmount();
  });
});
