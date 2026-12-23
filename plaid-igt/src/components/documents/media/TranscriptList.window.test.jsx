// A long transcript draws only the rows near its view (rowWindow.js). What a
// row does is unchanged: the keys move between rows across the edge of what
// is drawn, the row typed in stays while the rows scroll, playback and the
// timeline bring their row into view, and what is typed is saved, not lost.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { createPlaybackClock } from './playbackClock.js';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '@/domain/test-helpers.js';
import { segmentServer } from '@/test/segmentServer.js';

vi.mock('@/utils/feedback', () => ({
  notifyWarning: () => {},
  notifyError: () => {},
}));

const N = 5000;
// Segment i (from 0) is the word `w<i>`, from i s to i + 0.8 s.
function makeDoc(count = N) {
  const words = Array.from({ length: count }, (_, i) => `w${i}`);
  const tokens = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    tokens.push({
      id: `s${i}`,
      begin: at,
      end: at + words[i].length,
      metadata: { timeBegin: i, timeEnd: i + 0.8, ...(i % 3 === 0 ? { speaker: 'Ana' } : {}) },
    });
    at += words[i].length + 1;
  }
  return {
    body: words.join(' '),
    isSaving: false,
    dataVersion: 0,
    alignmentTokens: tokens,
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
  };
}

const makeOps = (over = {}) => {
  const clock = over.clock ?? createPlaybackClock();
  return {
    mediaReady: true,
    duration: N,
    getCurrentTime: () => null,
    segmentFocusRequest: null,
    isPlaying: false,
    playingNow: () => false,
    playingSelection: null,
    selection: null,
    setSelection: vi.fn(),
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

const element = (doc, ops, readOnly = false) => (
  <DocumentProvider value={{ doc, readOnly }}>
    <TranscriptList mediaOps={ops} readOnly={readOnly} />
  </DocumentProvider>
);

const rows = (root) => root.querySelectorAll('[data-segment-id]');
const text = (root, n) => root.querySelector(`textarea[aria-label="Segment ${n} text"]`);
const listOf = (root) => rows(root)[0].parentElement;
const press = (el, key, init = {}) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const frames = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(done));
};
// jsdom lays nothing out: the box is given a scroll position to report.
const scrollable = (box) => {
  let top = 0;
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v) => {
      top = v;
    },
  });
  return (to) => {
    top = to;
    box.dispatchEvent(new Event('scroll'));
  };
};
// The rows drawn, as segment numbers from 1.
const drawn = (root) => [...rows(root)].map((r) => Number(r.dataset.segmentId.slice(1)) + 1);

describe('a transcript of 5,000 segments', () => {
  it('draws a bounded number of a reader’s proposals too', async () => {
    const proposals = Array.from({ length: N }, (_, i) => ({
      id: `p${i}`,
      timeBegin: i,
      timeEnd: i + 0.5,
    }));
    const doc = { ...makeDoc(), alignmentTokens: [] };
    const r = await renderComponent(
      element(doc, makeOps({ vad: { proposals, dismiss: vi.fn() } }), true),
    );
    expect(rows(r.container).length).toBeGreaterThan(5);
    expect(rows(r.container).length).toBeLessThan(60);
    expect(rows(r.container)[0].hasAttribute('data-vad-proposal-row')).toBe(true);
    await r.unmount();
  });

  it('draws a bounded number of rows, standing in for the rest', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const n = rows(r.container).length;
    expect(n).toBeGreaterThan(5);
    expect(n).toBeLessThan(60);
    expect(drawn(r.container)[0]).toBe(1);
    // One block stands in for every row after the window, as tall as they are.
    const gap = listOf(r.container).lastElementChild;
    expect(gap.getAttribute('aria-hidden')).toBe('true');
    expect(parseFloat(gap.style.height)).toBeGreaterThan(40 * (N - n));
    await r.unmount();
  });

  it('draws the rows of wherever the box is scrolled to, in order', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => scrollTo(48 * 2500));
    const shown = drawn(r.container);
    expect(shown.length).toBeLessThan(60);
    expect(shown).toContain(2501);
    // The first row may stay drawn, as the row playback was in when the list
    // opened. The rows after it are not.
    expect(shown).not.toContain(2);
    expect([...shown].sort((a, b) => a - b)).toEqual(shown);
    await r.unmount();
  });

  it('moves down and up across the edge of the rows drawn', async () => {
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const last = Math.max(...drawn(r.container));
    expect(text(r.container, last + 1)).toBeNull();
    await r.step(() => text(r.container, last).focus());
    // Down from the end of the text, then Alt+Down.
    const el = text(r.container, last);
    el.setSelectionRange(el.value.length, el.value.length);
    await r.step(() => press(el, 'ArrowDown'));
    await frames(2);
    expect(document.activeElement).toBe(text(r.container, last + 1));
    await r.step(() => press(document.activeElement, 'ArrowDown', { altKey: true }));
    await frames(2);
    expect(document.activeElement).toBe(text(r.container, last + 2));
    // From far down the list back to the first row, drawn again for it.
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => scrollTo(48 * 4000));
    expect(text(r.container, 2)).toBeNull();
    // The row typed in stays drawn, out of view.
    expect(document.activeElement).toBe(text(r.container, last + 2));
    await r.unmount();
  });

  it('keeps the row typed in, and what is typed, while the rows scroll, and saves it on leaving', async () => {
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => text(r.container, 3).focus());
    await r.step(() => setValue(text(r.container, 3), 'w2 typed'));
    await r.step(() => scrollTo(48 * 3000));
    expect(drawn(r.container)).toContain(3001);
    expect(document.activeElement).toBe(text(r.container, 3));
    expect(text(r.container, 3).value).toBe('w2 typed');
    await r.step(() => scrollTo(0));
    expect(text(r.container, 3).value).toBe('w2 typed');
    expect(doc.editAlignment).not.toHaveBeenCalled();
    // Into a row far away: the blur saves the row left.
    await r.step(() => scrollTo(48 * 3000));
    await r.step(() => text(r.container, 3001).focus());
    expect(doc.editAlignment).toHaveBeenCalledWith(
      's2',
      expect.objectContaining({ text: 'w2 typed' }),
    );
    await r.unmount();
  });

  it('follows playback into a row not drawn while nothing is typed in', async () => {
    const clock = createPlaybackClock();
    const r = await renderComponent(element(makeDoc(), makeOps({ clock })));
    const box = listOf(r.container);
    scrollable(box);
    expect(r.container.querySelector('[data-segment-id="s3000"]')).toBeNull();
    await r.step(() => clock.set(3000.2));
    await frames();
    const row = r.container.querySelector('[data-segment-id="s3000"]');
    expect(row).not.toBeNull();
    expect(row.className).toMatch(/border-primary/);
    expect(box.scrollTop).toBeGreaterThan(48 * 2900);
    await r.unmount();
  });

  it('brings the row of a segment picked on the timeline into view, and Enter there gives it the caret', async () => {
    const doc = makeDoc();
    const ops = makeOps();
    const r = await renderComponent(element(doc, ops));
    scrollable(listOf(r.container));
    await r.rerender(
      element(doc, { ...ops, selection: { id: 's4321', start: 4321, end: 4321.8 } }),
    );
    await frames();
    const row = r.container.querySelector('[data-segment-id="s4321"]');
    expect(row).not.toBeNull();
    expect(row.hasAttribute('data-selected')).toBe(true);
    await r.rerender(
      element(doc, {
        ...ops,
        selection: { id: 's4321', start: 4321, end: 4321.8 },
        segmentFocusRequest: { id: 's4400' },
      }),
    );
    await frames(2);
    const el = text(r.container, 4401);
    expect(document.activeElement).toBe(el);
    expect(el.selectionStart).toBe(el.value.length);
    await r.unmount();
  });
});

describe('a long transcript row whose edit lost to another change', () => {
  // 300 segments over "x0 x1 … x299", a second each, on the real document.
  const RAW = () => {
    const words = Array.from({ length: 300 }, (_, i) => `x${i}`);
    const spans = [];
    let at = 0;
    for (const w of words) {
      spans.push([at, at + w.length]);
      at += w.length + 1;
    }
    return buildRawDoc({
      body: words.join(' '),
      words: spans.map(([b, e], i) => ({ id: `w-${i}`, begin: b, end: e })),
      morphemes: [],
      alignmentTokens: spans.map(([b, e], i) => ({
        id: `a-${i}`,
        text: 'text-1',
        begin: b,
        end: e,
        metadata: { timeBegin: i, timeEnd: i + 1 },
      })),
    });
  };
  const row = (root, n) => root.querySelector(`textarea[aria-label="Segment ${n} text"]`);
  const noteOf = (root, n) => {
    const id = row(root, n).getAttribute('aria-describedby');
    return id ? root.querySelector(`#${id}`)?.textContent : null;
  };

  it('shows the note again when its row is drawn again', async () => {
    resetIds();
    const server = segmentServer(RAW());
    const doc = makeIgtDoc({
      raw: structuredClone(server.stored),
      client: server.client,
      user: { id: 'a' },
    });
    const r = await renderComponent(
      <DocumentProvider value={{ doc, readOnly: false }}>
        <TranscriptList mediaOps={makeOps({ duration: 300 })} />
      </DocumentProvider>,
    );
    const drain = () =>
      r.step(async () => {
        for (let i = 0; i < 5 || doc.isSaving; i += 1) await settle();
      });
    server.otherRetypes('a-1', 'deux');
    await r.step(() => row(r.container, 2).focus());
    await r.step(() => setValue(row(r.container, 2), 'dos'));
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    // Out of the row beside it, which keeps it drawn.
    await r.step(() => row(r.container, 6).focus());
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => scrollTo(48 * 250));
    expect(row(r.container, 2)).toBeNull();
    await r.step(() => scrollTo(0));
    expect(row(r.container, 2).value).toBe('deux');
    expect(noteOf(r.container, 2)).toBe('Yours: dos · Enter to keep yours');
    await r.unmount();
  });
});

describe('the rows drawn as the box scrolls', () => {
  it('draws the rows of a new place in the scroll event itself, not a frame later', async () => {
    // A drag of the scroll bar moves past the rows drawn beyond the view in
    // one frame. Drawn after the frame was painted, the box showed blank.
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    scrollTo(48 * 2500);
    expect(drawn(r.container)).toContain(2501);
    await r.step(() => {});
    await r.unmount();
  });

  it('keeps the rows in place when one more row makes the transcript long', async () => {
    // 100 rows all drawn, scrolled to row 46, the caret in row 50. A 101st
    // row starts the window there, so the rows around the caret stay drawn
    // and the view does not move.
    const doc = makeDoc(100);
    const r = await renderComponent(element(doc, makeOps({ duration: 101 })));
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => scrollTo(48 * 45));
    await r.step(() => text(r.container, 50).focus());
    const before = r.container.querySelector('[data-segment-id="s47"]');
    expect(rows(r.container).length).toBe(100);
    const last = doc.alignmentTokens.at(-1);
    doc.body += ' w100';
    doc.alignmentTokens = [
      ...doc.alignmentTokens,
      {
        id: 's100',
        begin: last.end + 1,
        end: last.end + 5,
        metadata: { timeBegin: 100, timeEnd: 100.8 },
      },
    ];
    await r.rerender(element(doc, makeOps({ duration: 101 })));
    expect(rows(r.container).length).toBeLessThan(60);
    expect(r.container.querySelector('[data-segment-id="s47"]')).toBe(before);
    expect(document.activeElement).toBe(text(r.container, 50));
    await r.unmount();
  });
});

describe('a row holding something not saved', () => {
  const regions = (n, over = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({
      id: `vad-${i}`,
      timeBegin: i,
      timeEnd: i + 0.8,
      ...over(i),
    }));
  const box = (root, i, which) =>
    root
      .querySelector(`[data-vad-proposal-row="vad-${i}"]`)
      ?.querySelector(which === 'speaker' ? 'input' : 'textarea');

  it('stays drawn with the text and speaker of a proposal whose save was refused', async () => {
    const doc = makeDoc(150);
    doc.createAlignment = vi.fn(async () => false);
    const proposals = [{ id: 'vad-0', timeBegin: 2.2, timeEnd: 2.7, speaker: 'Ben' }];
    const ops = makeOps({ vad: { proposals, dismiss: vi.fn() } });
    const r = await renderComponent(element(doc, ops));
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => box(r.container, 0, 'speaker').focus());
    await r.step(() => setValue(box(r.container, 0, 'speaker'), 'Ana'));
    await r.step(() => box(r.container, 0, 'text').focus());
    await r.step(() => setValue(box(r.container, 0, 'text'), 'a long sentence typed'));
    await r.step(() => text(r.container, 6).focus());
    const asked = doc.createAlignment.mock.calls.length;
    expect(asked).toBeGreaterThan(0);
    await r.step(() => scrollTo(48 * 100));
    await r.step(() => scrollTo(0));
    expect(box(r.container, 0, 'text').value).toBe('a long sentence typed');
    expect(box(r.container, 0, 'speaker').value).toBe('Ana');
    // Not sent, and refused, a second time by the scroll.
    expect(doc.createAlignment).toHaveBeenCalledTimes(asked);
    await r.unmount();
  });

  it("stays drawn with a segment's refused speaker", async () => {
    const doc = makeDoc(150);
    doc.updateAlignmentSpeaker = vi.fn(async () => false);
    const r = await renderComponent(element(doc, makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    const speaker = () => r.container.querySelector('input[aria-label="Segment 3 speaker"]');
    await r.step(() => speaker().focus());
    await r.step(() => setValue(speaker(), 'Ana'));
    await r.step(() => text(r.container, 6).focus());
    await r.step(() => scrollTo(48 * 100));
    await r.step(() => scrollTo(0));
    expect(speaker().value).toBe('Ana');
    expect(doc.updateAlignmentSpeaker).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  it('stays drawn with a speaker typed into a proposal without text', async () => {
    const ops = makeOps({ vad: { proposals: regions(150), dismiss: vi.fn() } });
    const r = await renderComponent(element(makeDoc(0), ops));
    const scrollTo = scrollable(listOf(r.container));
    for (const [i, name] of ['Ana', 'Ben', 'Ana'].entries()) {
      await r.step(() => box(r.container, i, 'speaker').focus());
      await r.step(() => setValue(box(r.container, i, 'speaker'), name));
    }
    await r.step(() => scrollTo(48 * 100));
    // A row with nothing typed is let go.
    expect(box(r.container, 5, 'speaker')).toBeUndefined();
    await r.step(() => scrollTo(0));
    expect([0, 1, 2, 3].map((i) => box(r.container, i, 'speaker').value)).toEqual([
      'Ana',
      'Ben',
      'Ana',
      '',
    ]);
    await r.unmount();
  });
});

describe('the rows beside the one with the caret', () => {
  it('stay drawn while the rows scroll, so Tab goes to them', async () => {
    const r = await renderComponent(element(makeDoc(150), makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => text(r.container, 5).focus());
    await r.step(() => scrollTo(48 * 100));
    // The browser's Tab goes to the next box in the page.
    expect(drawn(r.container).slice(0, 5)).toEqual(expect.arrayContaining([4, 5, 6]));
    await r.unmount();
  });
});

describe('a row whose delete question is open', () => {
  it('stays drawn, with its question, while the rows scroll', async () => {
    const doc = makeDoc();
    doc.segmentDeleteLoss = vi.fn(() => ({
      annotations: 2,
      links: 0,
      shortened: { annotations: 0, links: 0 },
    }));
    const r = await renderComponent(element(doc, makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    const row = r.container.querySelector('[data-segment-id="s4"]');
    await r.step(() => row.querySelector('button[aria-label="Delete segment"]').click());
    const asking = () =>
      [...document.querySelectorAll('button')].some((b) => b.textContent === 'Keep text');
    expect(asking()).toBe(true);
    await r.step(() => scrollTo(48 * 3000));
    expect(r.container.querySelector('[data-segment-id="s4"]')).toBe(row);
    expect(asking()).toBe(true);
    await r.step(() => scrollTo(0));
    expect(asking()).toBe(true);
    // Answered, the row is no longer kept.
    await r.step(() =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Keep text').click(),
    );
    expect(doc.editAlignment).not.toHaveBeenCalled();
    await r.unmount();
  });
});

// jsdom lays nothing out: the rows' heights are reported by a stand-in
// ResizeObserver, as the browser's would.
describe('the rows of different heights', () => {
  let observers = [];
  afterEach(() => {
    vi.unstubAllGlobals();
    observers = [];
  });
  const stubObserver = () => {
    class Observer {
      constructor(fn) {
        this.fn = fn;
        this.els = new Set();
        observers.push(this);
      }
      observe(el) {
        this.els.add(el);
      }
      unobserve(el) {
        this.els.delete(el);
      }
      disconnect() {
        this.els.clear();
      }
    }
    vi.stubGlobal('ResizeObserver', Observer);
  };
  // Report rows (by segment id) as `px` tall.
  const report = (root, sizes) => {
    for (const o of observers) {
      const entries = Object.entries(sizes)
        .map(([id, px]) => [root.querySelector(`[data-segment-id="${id}"]`), px])
        .filter(([el]) => el && o.els.has(el))
        .map(([el, px]) => ({ target: el, borderBoxSize: [{ blockSize: px }] }));
      if (entries.length) o.fn(entries);
    }
  };
  // Where the list puts a drawn row: the blocks and rows before it, each with
  // the 4 px gap after it, rows at their reported height or 48 px a slot.
  const topOf = (root, id, sizes) => {
    let y = 0;
    for (const el of listOf(root).children) {
      if (el.dataset.segmentId === id) return y;
      if (el.dataset.segmentId) y += sizes[el.dataset.segmentId] + 4 || 48;
      else if (el.style.height) y += parseFloat(el.style.height) + 4;
    }
    return null;
  };

  it('places every row after the heights of the rows before it', async () => {
    stubObserver();
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    const sizes = { s0: 100, s1: 60, s2: 44, s3: 80, s4: 44 };
    await r.step(() => report(r.container, sizes));
    await r.step(() => scrollTo(48 * 2500));
    expect(topOf(r.container, 's2500', sizes)).toBe(48 * 2500 + 56 + 16 + 36);
    await r.unmount();
  });

  it('keeps the rows in view still when a row above them changes height', async () => {
    stubObserver();
    const r = await renderComponent(element(makeDoc(), makeOps()));
    const box = listOf(r.container);
    const scrollTo = scrollable(box);
    await r.step(() => scrollTo(48 * 2500));
    await r.step(() => report(r.container, { s2495: 92 }));
    expect(box.scrollTop).toBe(48 * 2500 + 48);
    expect(topOf(r.container, 's2500', { s2495: 92 })).toBe(48 * 2500 + 48);
    // One below the top of the view moves nothing above it.
    await r.step(() => report(r.container, { s2505: 92 }));
    expect(box.scrollTop).toBe(48 * 2500 + 48);
    // Back to one line, the scroll comes back by as much.
    await r.step(() => report(r.container, { s2495: 44 }));
    expect(box.scrollTop).toBe(48 * 2500);
    await r.unmount();
  });

  it('counts a deleted row no more', async () => {
    stubObserver();
    const doc = makeDoc();
    const r = await renderComponent(element(doc, makeOps()));
    const scrollTo = scrollable(listOf(r.container));
    await r.step(() => report(r.container, { s3: 200 }));
    await r.step(() => scrollTo(48 * 2500));
    expect(topOf(r.container, 's2500', { s3: 200 })).toBe(48 * 2500 + 156);
    doc.alignmentTokens = doc.alignmentTokens.filter((tok) => tok.id !== 's3');
    await r.rerender(element(doc, makeOps()));
    expect(topOf(r.container, 's2500', {})).toBe(48 * 2499);
    await r.unmount();
  });
});
