import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { useReviewGestures } from './useReviewGestures.js';

// Ctrl/Cmd+Enter writes and then hops, with a beat between the two so the mark
// going away is visible before the next cell scrolls in. Both halves of that
// are about ORDER, and the place they can go wrong is a second gesture arriving
// before the first has finished:
//
//   - a write that did not land must not hop, or a held-down sweep carries the
//     reader past every second word (a save already in flight makes the next
//     confirmTokens a no-op that returns false);
//   - a keystroke during the beat must flush it, or the character lands in the
//     cell being left rather than the one being moved to.
//
// A test that only reads where the caret ended up sees neither: the hop happens
// either way, and the beat resolves itself a moment later.

const MACHINE = { prov: 'inferred', provSource: 'service:stanza-parser' };

// Three words in one sentence, each with a machine lemma, so every one of them
// is a stop the gestures have something to do at.
const SENTENCES = [
  {
    id: 's1',
    tokens: ['w1', 'w2', 'w3'].map((id) => ({
      token: { id },
      lemma: { id: `${id}-lemma-span`, metadata: MACHINE },
      feats: [],
    })),
    relations: [],
  },
];

const Probe = ({ doc }) => {
  const onKeyDown = useReviewGestures({
    sentences: SENTENCES,
    doc,
    readOnly: false,
    visibleFields: { lemma: true },
    revealSentence: () => {},
  });
  return (
    <div onKeyDown={onKeyDown}>
      {SENTENCES.map((sentence) => (
        <div key={sentence.id} data-sentence-row={sentence.id}>
          {sentence.tokens.map((entry) => (
            <input key={entry.token.id} id={`${entry.token.id}-lemma`} data-orig="" />
          ))}
        </div>
      ))}
    </div>
  );
};

const cell = (view, tokenId) => view.container.querySelector(`#${tokenId}-lemma`);
const focusedId = () => document.activeElement?.id ?? null;
const press = (el, key, init) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
});
afterEach(() => vi.useRealTimers());

describe('the accept gesture', () => {
  it('does not hop off a word whose write did not land', async () => {
    // The second confirm is the one a save already in flight turns down.
    const confirmTokens = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const doc = { writer: { reviewable: (meta) => !!meta?.prov }, confirmTokens };
    const view = await renderComponent(<Probe doc={doc} />);

    const first = cell(view, 'w1');
    await view.step(async () => first.focus());
    await view.step(async () => press(first, 'Enter', { ctrlKey: true }));
    await view.step(() => vi.advanceTimersByTime(250));
    expect(confirmTokens).toHaveBeenCalledWith(['w1']);
    expect(focusedId()).toBe('w2-lemma');

    // Second press, on the word the first one landed on. Nothing is written.
    await view.step(async () => press(cell(view, 'w2'), 'Enter', { ctrlKey: true }));
    await view.step(() => vi.advanceTimersByTime(250));
    expect(confirmTokens).toHaveBeenCalledWith(['w2']);
    expect(focusedId()).toBe('w2-lemma');
    await view.unmount();
  });

  it('a keystroke during the beat hops at once, so the character lands in the next cell', async () => {
    const confirmTokens = vi.fn(() => Promise.resolve(true));
    const doc = { writer: { reviewable: (meta) => !!meta?.prov }, confirmTokens };
    const view = await renderComponent(<Probe doc={doc} />);

    const first = cell(view, 'w1');
    await view.step(async () => first.focus());
    await view.step(async () => press(first, 'Enter', { ctrlKey: true }));
    // The write has landed and the beat is running: the caret has not moved yet.
    expect(focusedId()).toBe('w1-lemma');

    await view.step(async () => press(first, 'a'));
    // No timer has been advanced. The beat was flushed by the keystroke.
    expect(focusedId()).toBe('w2-lemma');

    // And it happened once, not again when the beat would have come due.
    await view.step(() => vi.advanceTimersByTime(250));
    expect(focusedId()).toBe('w2-lemma');
    await view.unmount();
  });
});

// The answer to a gesture is a round trip away, and the person may have moved
// to another cell by then, or type in one during the beat after it.
describe('the hop, when the caret has moved on', () => {
  const setUp = async () => {
    let land;
    const write = vi.fn(() => new Promise((resolve) => (land = resolve)));
    const doc = {
      writer: { reviewable: (meta) => !!meta?.prov },
      confirmTokens: write,
      discardTokens: write,
    };
    const view = await renderComponent(<Probe doc={doc} />);
    await view.step(async () => cell(view, 'w1').focus());
    return { view, write, land: () => view.step(async () => land(true)) };
  };

  for (const key of ['Enter', 'Backspace']) {
    it(`Ctrl+${key} leaves it where it went before the answer`, async () => {
      const { view, write, land } = await setUp();
      await view.step(async () => press(cell(view, 'w1'), key, { ctrlKey: true }));
      expect(write).toHaveBeenCalledWith(['w1']);
      await view.step(async () => cell(view, 'w3').focus());
      await land();
      await view.step(() => vi.advanceTimersByTime(250));
      expect(focusedId()).toBe('w3-lemma');
    });
  }

  // The first letter went in this word and the rest in the next one.
  it('stays in the cell typed in before the answer', async () => {
    const { view, land } = await setUp();
    await view.step(async () => press(cell(view, 'w1'), 'Enter', { ctrlKey: true }));
    await view.step(async () => press(cell(view, 'w1'), 'r'));
    await land();
    await view.step(async () => press(cell(view, 'w1'), 'u'));
    await view.step(() => vi.advanceTimersByTime(250));
    expect(focusedId()).toBe('w1-lemma');
    await view.unmount();
  });

  it('leaves it where it went during the beat', async () => {
    const { view, land } = await setUp();
    await view.step(async () => press(cell(view, 'w1'), 'Enter', { ctrlKey: true }));
    await land();
    await view.step(async () => cell(view, 'w3').focus());
    await view.step(async () => press(cell(view, 'w3'), 'r'));
    expect(focusedId()).toBe('w3-lemma');
  });
});

// Ctrl+Enter or Ctrl+Backspace pressed twice quickly is for two words, as in
// igt's grid. The second press came on the word already done and did nothing.
describe('a second Ctrl+Enter', () => {
  const setUp = async () => {
    const answers = [];
    const confirmTokens = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    const doc = { writer: { reviewable: (meta) => !!meta?.prov }, confirmTokens };
    const view = await renderComponent(<Probe doc={doc} />);
    await view.step(async () => cell(view, 'w1').focus());
    const enter = (init) =>
      view.step(async () => press(document.activeElement, 'Enter', { ctrlKey: true, ...init }));
    const answer = (ok) => view.step(async () => answers.shift()(ok));
    const asked = () => confirmTokens.mock.calls.map(([ids]) => ids[0]);
    return { view, enter, answer, asked };
  };

  it('during the beat accepts the word moved to', async () => {
    const { view, enter, answer, asked } = await setUp();
    await enter();
    await answer(true);
    await enter();
    expect(asked()).toEqual(['w1', 'w2']);
    expect(focusedId()).toBe('w2-lemma');
    await view.unmount();
  });

  it('before the answer accepts the next word once it has come', async () => {
    const { view, enter, answer, asked } = await setUp();
    await enter();
    await enter();
    expect(asked()).toEqual(['w1']);
    await answer(true);
    expect(asked()).toEqual(['w1', 'w2']);
    expect(focusedId()).toBe('w2-lemma');
    await view.unmount();
  });

  it('accepts nothing more when the first was refused', async () => {
    const { view, enter, answer, asked } = await setUp();
    await enter();
    await enter();
    await answer(false);
    await view.step(() => vi.advanceTimersByTime(250));
    expect(asked()).toEqual(['w1']);
    expect(focusedId()).toBe('w1-lemma');
    await view.unmount();
  });

  it('is not for a word the caret was taken to meanwhile', async () => {
    const { view, enter, answer, asked } = await setUp();
    await enter();
    await enter();
    await view.step(async () => cell(view, 'w3').focus());
    await answer(true);
    expect(asked()).toEqual(['w1']);
    expect(focusedId()).toBe('w3-lemma');
    await view.unmount();
  });

  it('has a second Ctrl+Backspace like it', async () => {
    const discardTokens = vi.fn(() => Promise.resolve(true));
    const doc = { writer: { reviewable: (meta) => !!meta?.prov }, discardTokens };
    const view = await renderComponent(<Probe doc={doc} />);
    await view.step(async () => cell(view, 'w1').focus());
    for (let i = 0; i < 2; i++) {
      await view.step(async () => press(document.activeElement, 'Backspace', { ctrlKey: true }));
    }
    expect(discardTokens.mock.calls).toEqual([[['w1']], [['w2']]]);
    await view.unmount();
  });

  it('of a key held down only moves on', async () => {
    const { view, enter, answer, asked } = await setUp();
    await enter();
    await enter({ repeat: true });
    await answer(true);
    await enter({ repeat: true });
    expect(asked()).toEqual(['w1']);
    expect(focusedId()).toBe('w2-lemma');
    await view.unmount();
  });
});
