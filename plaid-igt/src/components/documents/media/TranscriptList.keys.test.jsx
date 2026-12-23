// A transcript row's Tab stops and the ways to everything that is not one
// (Luke 2026-12-11): Tab and Shift+Tab stop on the speaker and the text only.
// The times are plain text that a click or F2 opens as digit boxes, the play
// button is Shift+Space and the trash and × are Alt+Delete. A reader's row
// keeps its play button as its one stop, since it has nothing else.
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { settle } from '@/domain/test-helpers.js';
import { writerPolicy } from '@larc-iu/plaid-client';
import { createPlaybackClock } from './playbackClock.js';

function makeDoc(over = {}) {
  return {
    body: 'the cat',
    isSaving: false,
    dataVersion: 0,
    alignmentTokens: [
      { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1.5, speaker: 'Ana' } },
      { id: 'b', begin: 4, end: 7, metadata: { timeBegin: 1.5, timeEnd: 3 } },
    ],
    reviewable: () => false,
    knownSpeakers: ['Ana'],
    subscribe: () => () => {},
    getSnapshot: () => 0,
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
    ...over,
  };
}

const makeOps = (over = {}) => {
  const clock = createPlaybackClock();
  clock.set(9);
  return {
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
    playbackRate: 1,
    handlePlaybackRateChange: vi.fn(),
    vad: { proposals: [], dismiss: vi.fn() },
    ...over,
    clock,
  };
};

const element = (doc, ops, { readOnly = false, dir } = {}) => (
  <DocumentProvider value={{ doc, readOnly }}>
    <div dir={dir}>
      <TranscriptList mediaOps={ops} readOnly={readOnly} />
    </div>
  </DocumentProvider>
);

const press = (el, key, init = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(ev);
  return ev;
};
const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

// What Tab and Shift+Tab stop on, in order: every control the browser would
// put in the sequence.
const tabStops = (root) =>
  all(root, 'input, textarea, button, [tabindex]')
    .filter((el) => el.tabIndex >= 0 && !el.disabled)
    .map((el) => el.getAttribute('aria-label') ?? el.id);
const rowOf = (root, id) => root.querySelector(`[data-segment-id="${id}"]`);
const text = (root, n) => root.querySelector(`textarea[aria-label="Segment ${n} text"]`);
const speaker = (root, n) => root.querySelector(`input[aria-label="Segment ${n} speaker"]`);
const timeText = (root, n, which) =>
  root.querySelector(`[role="button"][aria-label^="Segment ${n} ${which},"]`);
const group = (root, n, which) =>
  root.querySelector(`[role="group"][aria-label="Segment ${n} ${which}"]`);
const box = (root, n, which, unit) =>
  root.querySelector(`input[aria-label="Segment ${n} ${which} ${unit}"]`);
// The New segment row is drawn only while a new segment is being made. Here
// a stretch is marked on the timeline, which puts the caret in the row, and
// let go again, so the row stays for the caret alone, with no stretch. The
// last row here may be an empty proposal, where Enter goes nowhere.
const openNew = async (r, doc, ops) => {
  await r.rerender(element(doc, { ...ops, selection: { start: 6, end: 7, free: true } }));
  await r.rerender(element(doc, ops));
  return r.container.querySelector('textarea[aria-label="New segment text"]');
};
const clickTime = (root, n, which) => {
  const el = timeText(root, n, which);
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(down);
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  return down;
};

describe('a transcript row on the keyboard', () => {
  it('stops Tab on the speaker and the text of each row, and nothing else in it', async () => {
    const proposals = [{ id: 'vad-1', timeBegin: 4, timeEnd: 4.8 }];
    const doc = makeDoc();
    const ops = makeOps({ vad: { proposals, dismiss: vi.fn() } });
    const r = await renderComponent(element(doc, ops));
    expect(tabStops(rowOf(r.container, 'a'))).toEqual(['Segment 1 speaker', 'Segment 1 text']);
    expect(tabStops(rowOf(r.container, 'vad-1'))).toEqual([
      'Proposed segment at 0:04.000, speaker',
      'Proposed segment at 0:04.000, text',
    ]);
    // The whole list in order, and Shift+Tab from the first speaker leaves the
    // rows for the header above them. The New segment row, once reached, is
    // last.
    const stops = [
      'transcript-play-on-focus',
      'Segment 1 speaker',
      'Segment 1 text',
      'Segment 2 speaker',
      'Segment 2 text',
      'Proposed segment at 0:04.000, speaker',
      'Proposed segment at 0:04.000, text',
    ];
    expect(tabStops(r.container)).toEqual(stops);
    await openNew(r, doc, ops);
    expect(tabStops(r.container)).toEqual([...stops, 'New segment speaker', 'New segment text']);
    // What is not a stop still has a name and its key, for a screen reader.
    const row = rowOf(r.container, 'a');
    expect(row.querySelector('button[aria-label="Play segment"]').tabIndex).toBe(-1);
    expect(
      row.querySelector('button[aria-label="Delete segment"]').getAttribute('aria-keyshortcuts'),
    ).toBe('Alt+Delete');
    expect(timeText(r.container, 1, 'start').getAttribute('aria-keyshortcuts')).toBe('F2');
    expect(timeText(r.container, 1, 'end').tabIndex).toBe(-1);
    await r.unmount();
  });

  it('keeps the same stops in a right-to-left document', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps(), { dir: 'rtl' }));
    expect(tabStops(rowOf(r.container, 'b'))).toEqual(['Segment 2 speaker', 'Segment 2 text']);
    await r.step(() => text(r.container, 2).focus());
    await r.step(() => press(text(r.container, 2), 'F2'));
    expect(r.container.querySelector('[dir="rtl"]').contains(group(r.container, 2, 'start'))).toBe(
      true,
    );
    await r.step(() => press(document.activeElement, 'Tab', { shiftKey: true }));
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('leaves a reader its play buttons as the only stops, and its times as text', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps(), { readOnly: true }));
    expect(tabStops(r.container)).toEqual([
      'transcript-play-on-focus',
      'Play segment',
      'Play segment',
    ]);
    expect(all(r.container, '[data-time-edit]')).toHaveLength(0);
    expect(rowOf(r.container, 'a').textContent).toContain('0:01.500');
    // A click on a time opens nothing.
    const time = [...rowOf(r.container, 'a').querySelectorAll('span')].find(
      (s) => s.textContent === '0:00.000',
    );
    await r.step(() => time.click());
    expect(all(r.container, 'input')).toHaveLength(0);
    await r.unmount();
  });
});

describe("a row's times", () => {
  it('F2 in the text opens the start, Tab goes on to the end, and Tab from the end closes and goes back', async () => {
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 2).focus());
    const f2 = press(text(r.container, 2), 'F2');
    expect(f2.defaultPrevented).toBe(true);
    await settle();
    await r.step(() => {});
    // The start's milliseconds box has the caret.
    expect(document.activeElement).toBe(box(r.container, 2, 'start', 'milliseconds'));
    expect(group(r.container, 2, 'end')).not.toBeNull();
    // The other rows stay text.
    expect(group(r.container, 1, 'start')).toBeNull();

    // Tab from the start is the browser's: on to the end's one stop.
    const tab = press(document.activeElement, 'Tab');
    expect(tab.defaultPrevented).toBe(false);
    const endMs = box(r.container, 2, 'end', 'milliseconds');
    expect(endMs.tabIndex).toBe(0);
    await r.step(() => endMs.focus());
    await r.step(() => setValue(endMs, '500'));
    // Tab from the end leaves the pair: it saves, as leaving a box does, and
    // the focus is back in the text.
    let out;
    await r.step(async () => {
      out = press(endMs, 'Tab');
      await settle();
    });
    expect(out.defaultPrevented).toBe(true);
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', { timeBegin: 1.5, timeEnd: 3.5 });
    expect(group(r.container, 2, 'start')).toBeNull();
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('F2 in the speaker opens the start, and Escape puts it back and returns to the speaker', async () => {
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => speaker(r.container, 1).focus());
    await r.step(() => press(speaker(r.container, 1), 'F2'));
    const s = box(r.container, 1, 'start', 'seconds');
    await r.step(() => s.focus());
    await r.step(() => setValue(s, '01'));
    expect(group(r.container, 1, 'start').dataset.value).toBe('0:01.000');
    await r.step(() => press(document.activeElement, 'Escape'));
    expect(group(r.container, 1, 'start')).toBeNull();
    expect(timeText(r.container, 1, 'start').textContent).toBe('0:00.000');
    expect(document.activeElement).toBe(speaker(r.container, 1));
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('Shift+Tab from the start closes the pair and goes back', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps()));
    await r.step(() => text(r.container, 1).focus());
    await r.step(() => press(text(r.container, 1), 'F2'));
    let back;
    await r.step(() => {
      back = press(document.activeElement, 'Tab', { shiftKey: true });
    });
    expect(back.defaultPrevented).toBe(true);
    expect(group(r.container, 1, 'start')).toBeNull();
    expect(document.activeElement).toBe(text(r.container, 1));
    await r.unmount();
  });

  it('a click opens the time clicked, leaves the focus where it was until then, and Enter goes back there', async () => {
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => speaker(r.container, 2).focus());
    let down;
    await r.step(() => {
      down = clickTime(r.container, 2, 'end');
    });
    // The press itself moves no focus: the speaker is not left before the
    // boxes take it.
    expect(down.defaultPrevented).toBe(true);
    expect(group(r.container, 2, 'end').contains(document.activeElement)).toBe(true);
    const s = box(r.container, 2, 'end', 'seconds');
    await r.step(() => s.focus());
    await r.step(() => setValue(s, '04'));
    await r.step(async () => {
      press(document.activeElement, 'Enter');
      await settle();
    });
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', { timeBegin: 1.5, timeEnd: 4 });
    expect(group(r.container, 2, 'end')).toBeNull();
    expect(document.activeElement).toBe(speaker(r.container, 2));
    await r.unmount();
  });

  it('a click from outside the row goes back to its text', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps()));
    await r.step(() => text(r.container, 1).focus());
    await r.step(() => clickTime(r.container, 2, 'start'));
    await r.step(() => press(document.activeElement, 'Escape'));
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('closes where the focus went when it goes elsewhere, and saves', async () => {
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => clickTime(r.container, 2, 'start'));
    const s = box(r.container, 2, 'start', 'seconds');
    await r.step(() => s.focus());
    await r.step(() => setValue(s, '02'));
    await r.step(async () => {
      text(r.container, 1).focus();
      await settle();
    });
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', { timeBegin: 2.5, timeEnd: 3 });
    expect(group(r.container, 2, 'start')).toBeNull();
    expect(document.activeElement).toBe(text(r.container, 1));
    await r.unmount();
  });

  it('a time reached by a screen reader opens on Enter', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const time = timeText(r.container, 1, 'end');
    await r.step(() => time.focus());
    await r.step(() => press(time, 'Enter'));
    expect(group(r.container, 1, 'end').contains(document.activeElement)).toBe(true);
    await r.unmount();
  });

  it('going back to the row plays nothing, even with Play segment on entry', async () => {
    const ops = makeOps({ autoPlayOnFocus: true });
    const r = await renderComponent(element(makeDoc(), ops));
    await r.step(() => text(r.container, 1).focus());
    expect(ops.playRange).toHaveBeenCalledTimes(1);
    await r.step(() => press(text(r.container, 1), 'F2'));
    await r.step(() => press(document.activeElement, 'Escape'));
    expect(document.activeElement).toBe(text(r.container, 1));
    expect(ops.playRange).toHaveBeenCalledTimes(1);
    // The stretch selected is the segment's, as on any entry.
    expect(ops.setSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 0, end: 1.5 }),
    );
    await r.unmount();
  });

  it('closes on Enter as soon as the time shows, before the server answers', async () => {
    const doc = makeDoc();
    doc.updateAlignmentBounds = vi.fn(() => {
      doc.dataVersion += 1;
      return new Promise(() => {});
    });
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 2).focus());
    await r.step(() => press(text(r.container, 2), 'F2'));
    await r.step(() => press(document.activeElement, 'ArrowUp'));
    await r.step(async () => {
      press(document.activeElement, 'Enter');
      await settle();
    });
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('b', { timeBegin: 1.51, timeEnd: 3 });
    expect(group(r.container, 2, 'start')).toBeNull();
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('F2 opens nothing in a proposal or the new-segment row', async () => {
    const proposals = [{ id: 'vad-1', timeBegin: 4, timeEnd: 4.8 }];
    const doc = makeDoc();
    const ops = makeOps({ vad: { proposals, dismiss: vi.fn() } });
    const r = await renderComponent(element(doc, ops));
    const prop = r.container.querySelector('[data-vad-proposal-row="vad-1"] textarea');
    await r.step(() => prop.focus());
    expect(press(prop, 'F2').defaultPrevented).toBe(false);
    const fresh = await openNew(r, doc, ops);
    expect(document.activeElement).toBe(fresh);
    expect(press(fresh, 'F2').defaultPrevented).toBe(false);
    expect(all(r.container, '[role="group"]')).toHaveLength(0);
    await r.unmount();
  });
});

describe('Alt+Delete in a row', () => {
  it('deletes the segment with its text and moves on to the next row', async () => {
    const ops = makeOps();
    const r = await renderComponent(element(makeDoc(), ops));
    await r.step(() => speaker(r.container, 1).focus());
    let key;
    await r.step(async () => {
      key = press(speaker(r.container, 1), 'Delete', { altKey: true });
      await settle();
    });
    expect(key.defaultPrevented).toBe(true);
    expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('a', {
      deleteText: true,
      asked: expect.objectContaining({ annotations: 0 }),
    });
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('asks first when the text is annotated, and Escape goes back to the text', async () => {
    const doc = makeDoc();
    doc.segmentDeleteLoss.mockReturnValue({
      annotations: 2,
      links: 0,
      shortened: { annotations: 0, links: 0 },
    });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    await r.step(() => text(r.container, 1).focus());
    await r.step(async () => {
      press(text(r.container, 1), 'Delete', { altKey: true });
      await settle();
    });
    const pop = document.querySelector('[role="dialog"]');
    expect(pop.textContent).toContain('2 annotations on this text.');
    expect(ops.handleDeleteAlignment).not.toHaveBeenCalled();
    // The question has the focus, on the answer that keeps the text.
    expect(document.activeElement.textContent).toBe('Keep text');
    await r.step(() => press(document.activeElement, 'Escape'));
    // The question closes, and then gives the focus back, a task later.
    await r.step(() => new Promise((done) => setTimeout(done, 20)));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(text(r.container, 1));
    expect(ops.handleDeleteAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('an answer to that question deletes and moves on to the next row', async () => {
    const doc = makeDoc();
    doc.segmentDeleteLoss.mockReturnValue({
      annotations: 2,
      links: 0,
      shortened: { annotations: 0, links: 0 },
    });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    await r.step(() => text(r.container, 1).focus());
    await r.step(async () => {
      press(text(r.container, 1), 'Delete', { altKey: true });
      await settle();
    });
    const del = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent === 'Delete text',
    );
    await r.step(() => del.click());
    await r.step(() => new Promise((done) => setTimeout(done, 20)));
    expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('a', {
      deleteText: true,
      asked: expect.objectContaining({ annotations: 2 }),
    });
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('discards a proposal, what was typed into it too, and moves on to the next row', async () => {
    const dismiss = vi.fn();
    const proposals = [{ id: 'vad-1', timeBegin: 1, timeEnd: 1.4 }];
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps({ vad: { proposals, dismiss } })));
    const prop = r.container.querySelector('[data-vad-proposal-row="vad-1"] textarea');
    await r.step(() => prop.focus());
    await r.step(() => setValue(prop, 'typed'));
    await r.step(async () => {
      press(prop, 'Delete', { altKey: true });
      await settle();
    });
    expect(dismiss).toHaveBeenCalledWith('vad-1');
    expect(doc.createAlignment).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(text(r.container, 2));
    // The row is still drawn here (dismiss is a stub), and a blur of it saves nothing.
    await r.step(async () => {
      prop.focus();
      prop.blur();
      await settle();
    });
    expect(doc.createAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  // From the last row the focus goes back to the row before, never to the
  // page and never to a New segment row not drawn (Luke 2026-12-12). The
  // delete here is a stub, so the row is still in the document when the
  // focus moves, as it is in the app until the delete is drawn.
  it.each([
    ['at once', 0],
    ['after the question', 2],
  ])('deletes the last row and goes back to the row before it, %s', async (how, annotations) => {
    const doc = makeDoc();
    doc.segmentDeleteLoss.mockReturnValue({
      annotations,
      links: 0,
      shortened: { annotations: 0, links: 0 },
    });
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    await r.step(() => text(r.container, 2).focus());
    await r.step(async () => {
      press(text(r.container, 2), 'Delete', { altKey: true });
      await settle();
    });
    if (annotations) {
      const del = [...document.querySelectorAll('[role="dialog"] button')].find(
        (b) => b.textContent === 'Delete text',
      );
      await r.step(() => del.click());
      await r.step(() => new Promise((done) => setTimeout(done, 20)));
    }
    expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('b', expect.anything());
    expect(document.activeElement).toBe(text(r.container, 1));
    expect(r.container.querySelector('textarea[aria-label="New segment text"]')).toBeNull();
    await r.unmount();
  });

  it('discards the last proposal and goes back to the row before it', async () => {
    const dismiss = vi.fn();
    const proposals = [{ id: 'vad-1', timeBegin: 4, timeEnd: 4.8 }];
    const r = await renderComponent(element(makeDoc(), makeOps({ vad: { proposals, dismiss } })));
    const prop = r.container.querySelector('[data-vad-proposal-row="vad-1"] textarea');
    await r.step(() => prop.focus());
    await r.step(async () => {
      press(prop, 'Delete', { altKey: true });
      await settle();
    });
    expect(dismiss).toHaveBeenCalledWith('vad-1');
    expect(document.activeElement).toBe(text(r.container, 2));
    expect(r.container.querySelector('textarea[aria-label="New segment text"]')).toBeNull();
    await r.unmount();
  });

  it('deletes the only row and puts the caret in the New segment row', async () => {
    const doc = makeDoc();
    doc.alignmentTokens = doc.alignmentTokens.slice(0, 1);
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 1).focus());
    await r.step(async () => {
      press(text(r.container, 1), 'Delete', { altKey: true });
      await settle();
    });
    expect(document.activeElement).toBe(
      r.container.querySelector('textarea[aria-label="New segment text"]'),
    );
    await r.unmount();
  });

  // The timeline's ribbon deletes by the row (ops.removeRow), so the two
  // never disagree.
  describe("the ribbon's delete, by the row", () => {
    // The reveal's frames, five of them, after which the row is pressed.
    const frames = async () => {
      for (let i = 0; i < 6; i++) await new Promise((done) => requestAnimationFrame(done));
    };
    const withRemove = (over = {}) => {
      let remove = null;
      const ops = makeOps({ setRemoveRow: (fn) => (remove = fn), ...over });
      return { ops, remove: (id, opts) => remove(id, opts) };
    };

    it('deletes a plain segment as its trash does, and knows no row it does not have', async () => {
      const doc = makeDoc();
      const { ops, remove } = withRemove();
      const r = await renderComponent(element(doc, ops));
      let done;
      await r.step(async () => {
        done = remove('b');
        await frames();
      });
      expect(done).toBe(true);
      // Pressed once its row has been brought into view and settled there.
      expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('b', {
        deleteText: true,
        asked: expect.objectContaining({ annotations: 0 }),
      });
      expect(remove('nope')).toBe(false);
      await r.unmount();
    });

    it('asks first, at the row, when the text is annotated', async () => {
      const doc = makeDoc();
      doc.segmentDeleteLoss.mockReturnValue({
        annotations: 2,
        links: 0,
        shortened: { annotations: 0, links: 0 },
      });
      const { ops, remove } = withRemove();
      const r = await renderComponent(element(doc, ops));
      await r.step(async () => {
        remove('a');
        await frames();
        await settle();
      });
      const pop = document.querySelector('[role="dialog"]');
      expect(pop.textContent).toContain('2 annotations on this text.');
      expect(ops.handleDeleteAlignment).not.toHaveBeenCalled();
      // From the keyboard (Alt+Delete on the timeline) the question has the
      // focus, as the row's own Alt+Delete gives it.
      expect(pop.contains(document.activeElement)).toBe(true);
      const del = [...pop.querySelectorAll('button')].find((b) => b.textContent === 'Delete text');
      await r.step(() => del.click());
      expect(ops.handleDeleteAlignment).toHaveBeenCalledWith('a', {
        deleteText: true,
        asked: expect.objectContaining({ annotations: 2 }),
      });
      await r.unmount();
    });

    it('discards a proposal, and what was typed into it, as its × does', async () => {
      const dismiss = vi.fn();
      const proposals = [{ id: 'vad-1', timeBegin: 1, timeEnd: 1.4 }];
      const doc = makeDoc();
      const { ops, remove } = withRemove({ vad: { proposals, dismiss } });
      const r = await renderComponent(element(doc, ops));
      const prop = r.container.querySelector('[data-vad-proposal-row="vad-1"] textarea');
      await r.step(() => prop.focus());
      await r.step(() => setValue(prop, 'typed'));
      await r.step(async () => {
        remove('vad-1');
        await frames();
        await settle();
      });
      expect(dismiss).toHaveBeenCalledWith('vad-1');
      await r.step(async () => {
        prop.blur();
        await settle();
      });
      expect(doc.createAlignment).not.toHaveBeenCalled();
      await r.unmount();
    });

    it('asks without taking the focus when the pointer pressed the ribbon', async () => {
      const doc = makeDoc();
      doc.segmentDeleteLoss.mockReturnValue({
        annotations: 2,
        links: 0,
        shortened: { annotations: 0, links: 0 },
      });
      const { ops, remove } = withRemove();
      const r = await renderComponent(element(doc, ops));
      const before = document.activeElement;
      await r.step(async () => {
        remove('a', { focus: false });
        await frames();
        await settle();
      });
      const pop = document.querySelector('[role="dialog"]');
      expect(pop.textContent).toContain('2 annotations on this text.');
      expect(pop.contains(document.activeElement)).toBe(false);
      expect(document.activeElement).toBe(before);
      await r.unmount();
    });

    it('has no row to delete in a read-only document', async () => {
      const { ops, remove } = withRemove();
      const r = await renderComponent(element(makeDoc(), ops, { readOnly: true }));
      expect(remove('a')).toBe(false);
      expect(ops.handleDeleteAlignment).not.toHaveBeenCalled();
      await r.unmount();
    });
  });

  it('the × discards a proposal and what was typed into it, and makes no segment', async () => {
    const dismiss = vi.fn();
    const proposals = [{ id: 'vad-1', timeBegin: 1, timeEnd: 1.4 }];
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps({ vad: { proposals, dismiss } })));
    const row = r.container.querySelector('[data-vad-proposal-row="vad-1"]');
    const prop = row.querySelector('textarea');
    const x = row.querySelector('button[aria-label="Discard proposed segment"]');
    await r.step(() => prop.focus());
    await r.step(() => setValue(prop, 'typed'));
    // The press keeps the focus in the text, so no blur saves it first.
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    await r.step(() => x.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(prop);
    await r.step(async () => {
      x.click();
      await settle();
    });
    expect(dismiss).toHaveBeenCalledWith('vad-1');
    // The blur of the row going away saves nothing either.
    await r.step(async () => {
      prop.blur();
      await settle();
    });
    expect(doc.createAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('typed text in a proposal left by a blur is a segment, as the discards are not', async () => {
    // The control for the two discard tests: this path does create one.
    const proposals = [{ id: 'vad-1', timeBegin: 1, timeEnd: 1.4 }];
    const doc = makeDoc();
    const r = await renderComponent(
      element(doc, makeOps({ vad: { proposals, dismiss: vi.fn() } })),
    );
    const prop = r.container.querySelector('[data-vad-proposal-row="vad-1"] textarea');
    await r.step(() => prop.focus());
    await r.step(() => setValue(prop, 'typed'));
    await r.step(async () => {
      prop.blur();
      await settle();
    });
    expect(doc.createAlignment).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  it('Delete without Alt is the text box’s own', async () => {
    const ops = makeOps();
    const r = await renderComponent(element(makeDoc(), ops));
    await r.step(() => text(r.container, 1).focus());
    expect(press(text(r.container, 1), 'Delete').defaultPrevented).toBe(false);
    expect(ops.handleDeleteAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });
});

// Shift+Space is the player's Play/Pause pressed from wherever the caret is:
// one press, one action. While anything plays it pauses, and the row's own
// stretch plays only from a pause. In a row it played the row's stretch on
// over free playback, which went on as before while the row's button turned
// to Pause (the owner, 2026-12-12: "appears to do nothing while still
// toggling the play/pause button"). A held key's repeats do nothing.
describe('Shift+Space in the transcript', () => {
  const shiftSpace = (el, init = {}) => press(el, ' ', { code: 'Space', shiftKey: true, ...init });
  const proposals = [{ id: 'vad-1', timeBegin: 4, timeEnd: 4.8 }];
  const playingOps = (over = {}) =>
    makeOps({ playingNow: () => true, vad: { proposals, dismiss: vi.fn() }, ...over });
  const prop = (root) => root.querySelector('[data-vad-proposal-row="vad-1"] textarea');
  const fresh = (root) => root.querySelector('textarea[aria-label="New segment text"]');

  it('pauses whatever plays, from every box in the transcript', async () => {
    const ops = playingOps({ selection: { start: 5, end: 6, free: true } });
    const r = await renderComponent(element(makeDoc(), ops));
    const boxes = [
      text(r.container, 1),
      speaker(r.container, 2),
      prop(r.container),
      fresh(r.container),
    ];
    for (const el of boxes) {
      await r.step(() => el.focus());
      let ev;
      await r.step(() => {
        ev = shiftSpace(el);
      });
      expect(ev.defaultPrevented).toBe(true);
    }
    await r.step(() => clickTime(r.container, 1, 'start'));
    const digits = box(r.container, 1, 'start', 'seconds');
    await r.step(() => digits.focus());
    await r.step(() => shiftSpace(digits));
    expect(ops.pausePlayback).toHaveBeenCalledTimes(5);
    expect(ops.playRangeFromHere).not.toHaveBeenCalled();
    expect(ops.togglePlayback).not.toHaveBeenCalled();
    await r.unmount();
  });

  it("plays the row's stretch on from a pause, the marked stretch from the New segment row, and else the recording", async () => {
    const ops = makeOps({ vad: { proposals, dismiss: vi.fn() } });
    const doc = makeDoc();
    const r = await renderComponent(element(doc, ops));
    await r.step(() => text(r.container, 2).focus());
    await r.step(() => shiftSpace(text(r.container, 2)));
    expect(ops.playRangeFromHere).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 1.5, end: 3 }),
    );
    await r.step(() => prop(r.container).focus());
    await r.step(() => shiftSpace(prop(r.container)));
    expect(ops.playRangeFromHere).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 4, end: 4.8 }),
    );
    await openNew(r, doc, ops);
    await r.step(() => shiftSpace(fresh(r.container)));
    expect(ops.togglePlayback).toHaveBeenCalledTimes(1);
    expect(ops.pausePlayback).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('does nothing on the repeats of a held key, and types nothing', async () => {
    const ops = playingOps();
    const doc = makeDoc();
    const r = await renderComponent(element(doc, ops));
    // It goes once the focus leaves it empty, so it is tried first.
    await openNew(r, doc, ops);
    const boxes = [
      fresh(r.container),
      text(r.container, 1),
      speaker(r.container, 1),
      prop(r.container),
    ];
    for (const el of boxes) {
      await r.step(() => el.focus());
      let ev;
      await r.step(() => {
        ev = shiftSpace(el, { repeat: true });
      });
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(ops.pausePlayback).not.toHaveBeenCalled();
    expect(ops.playRangeFromHere).not.toHaveBeenCalled();
    expect(ops.togglePlayback).not.toHaveBeenCalled();
    expect(text(r.container, 1).value).toBe('the');
    await r.unmount();
  });

  it("leaves the row's play button its own: over free playback it plays its stretch", async () => {
    const ops = playingOps();
    const r = await renderComponent(element(makeDoc(), ops));
    const button = rowOf(r.container, 'a').querySelector('button[aria-label="Play segment"]');
    await r.step(() => button.click());
    expect(ops.playRangeFromHere).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: 0, end: 1.5 }),
    );
    expect(ops.pausePlayback).not.toHaveBeenCalled();
    await r.unmount();
  });
});

// A machine's or a contributor's text, right as it stands, is accepted as the
// Analyze grid accepts a marked value: by Enter, or by the check on the row
// (the owner, 2026-12-23). No other way out of the row accepts it.
describe('accepting a marked text as it is', () => {
  const machine = { prov: 'inferred', provSource: 'service:asr' };
  const contributed = { prov: 'contributed', provSource: 'user:ann' };
  // Rows a and b marked `marks`, row c a person's.
  const markedDoc = ({ marks = [machine, machine], contributor = null, ...over } = {}) => {
    const doc = makeDoc({
      body: 'the cat sat',
      alignmentTokens: [
        { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1, ...marks[0] } },
        { id: 'b', begin: 4, end: 7, metadata: { timeBegin: 1, timeEnd: 2, ...marks[1] } },
        { id: 'c', begin: 8, end: 11, metadata: { timeBegin: 2, timeEnd: 3 } },
      ],
      isContributor: contributor != null,
      reviewable: (metadata) => writerPolicy(contributor).reviewable(metadata),
      confirmAlignment: vi.fn(async () => true),
      ...over,
    });
    return doc;
  };
  const check = (root, id) => rowOf(root, id).querySelector('button[aria-label="Accept"]');

  it('takes Enter in the text, and goes on to the next row', async () => {
    const doc = markedDoc();
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 1).focus());
    let ev;
    await r.step(async () => {
      ev = press(text(r.container, 1), 'Enter');
      await settle();
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(doc.confirmAlignment.mock.calls).toEqual([['a']]);
    expect(doc.editAlignment).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(text(r.container, 2));
    await r.unmount();
  });

  it('is not what any other way out of the row does', async () => {
    const doc = markedDoc();
    const r = await renderComponent(element(doc, makeOps()));
    const from = async (n, act) => {
      await r.step(() => text(r.container, n).focus());
      await r.step(async () => {
        act(text(r.container, n));
        await settle();
      });
    };
    await from(1, (el) => press(el, 'Escape'));
    await from(1, (el) => press(el, 'ArrowDown', { altKey: true }));
    expect(document.activeElement).toBe(text(r.container, 2));
    await from(2, (el) => press(el, 'ArrowUp', { altKey: true }));
    await from(1, (el) => {
      el.setSelectionRange(el.value.length, el.value.length);
      press(el, 'ArrowDown');
    });
    expect(document.activeElement).toBe(text(r.container, 2));
    await from(1, () => speaker(r.container, 1).focus());
    await from(1, (el) => el.blur());
    await from(1, (el) => press(el, 'Enter', { ctrlKey: true }));
    expect(doc.confirmAlignment).not.toHaveBeenCalled();
    expect(doc.editAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('takes a click on the check, the focus staying where it was', async () => {
    const doc = markedDoc({ marks: [machine, contributed] });
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 1).focus());
    for (const id of ['a', 'b']) {
      const button = check(r.container, id);
      expect(button.title).toBe('Accept');
      expect(button.tabIndex).toBe(-1);
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
      button.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      await r.step(async () => {
        button.click();
        await settle();
      });
    }
    expect(doc.confirmAlignment.mock.calls).toEqual([['a'], ['b']]);
    expect(document.activeElement).toBe(text(r.container, 1));
    await r.unmount();
  });

  it("writes nothing on a person's or a checked row, which has no check, and moves on", async () => {
    const doc = markedDoc({ marks: [{ ...machine, provConfirmed: true }, {}] });
    const r = await renderComponent(element(doc, makeOps()));
    for (const [id, n] of [
      ['a', 1],
      ['b', 2],
    ]) {
      expect(check(r.container, id)).toBeNull();
      await r.step(() => text(r.container, n).focus());
      await r.step(async () => {
        press(text(r.container, n), 'Enter');
        await settle();
      });
      expect(document.activeElement).toBe(text(r.container, n + 1));
    }
    expect(doc.confirmAlignment).not.toHaveBeenCalled();
    expect(doc.editAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('saves a row typed into instead, and an emptied one accepts nothing', async () => {
    const doc = markedDoc();
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 1).focus());
    await r.step(() => setValue(text(r.container, 1), 'a'));
    await r.step(async () => {
      press(text(r.container, 1), 'Enter');
      await settle();
    });
    expect(doc.editAlignment.mock.calls[0]).toMatchObject(['a', { text: 'a' }]);
    await r.step(() => text(r.container, 2).focus());
    await r.step(() => setValue(text(r.container, 2), ''));
    await r.step(async () => {
      press(text(r.container, 2), 'Enter');
      await settle();
    });
    expect(text(r.container, 2).value).toBe('cat');
    expect(doc.confirmAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('takes a stored text with a space at its edge as unchanged, and writes no trim of it', async () => {
    const doc = markedDoc({
      alignmentTokens: [
        { id: 'a', begin: 0, end: 4, metadata: { timeBegin: 0, timeEnd: 1, ...machine } },
        { id: 'b', begin: 4, end: 8, metadata: { timeBegin: 1, timeEnd: 2, ...machine } },
      ],
    });
    const r = await renderComponent(element(doc, makeOps()));
    expect(text(r.container, 1).value).toBe('the ');
    await r.step(() => text(r.container, 1).focus());
    await r.step(() => setValue(text(r.container, 1), 'the x'));
    await r.step(() => setValue(text(r.container, 1), 'the '));
    await r.step(async () => {
      press(text(r.container, 1), 'Enter');
      await settle();
    });
    await r.step(async () => {
      check(r.container, 'b').click();
      await settle();
    });
    expect(doc.confirmAlignment.mock.calls).toEqual([['a'], ['b']]);
    expect(doc.editAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('stays in the row when the accept is refused', async () => {
    const doc = markedDoc({ confirmAlignment: vi.fn(async () => false) });
    const r = await renderComponent(element(doc, makeOps()));
    await r.step(() => text(r.container, 1).focus());
    await r.step(async () => {
      press(text(r.container, 1), 'Enter');
      await settle();
    });
    expect(document.activeElement).toBe(text(r.container, 1));
    await r.unmount();
  });

  it('is not offered to a reader, nor to a contributor on contributed text', async () => {
    const reader = await renderComponent(element(markedDoc(), makeOps(), { readOnly: true }));
    expect(check(reader.container, 'a')).toBeNull();
    expect(rowOf(reader.container, 'a').querySelector('p').title).toBe(
      'the: machine-made, unverified',
    );
    await reader.unmount();
    const doc = markedDoc({ marks: [machine, contributed], contributor: 'ann' });
    const r = await renderComponent(element(doc, makeOps()));
    expect(check(r.container, 'a')).not.toBeNull();
    expect(check(r.container, 'b')).toBeNull();
    expect(text(r.container, 2).title).toBe('cat: contributed, awaiting review');
    await r.unmount();
  });
});
