import { describe, expect, it } from 'vitest';
import { writerPolicy } from '@larc-iu/plaid-client';
import { layoutWords, moveEdge, segmentWork } from './alignRow.js';

const SEGMENT = { timeBegin: 10, timeEnd: 14 };
// 'a' with no time, ['a', 10, 11] with one, and a fourth value its `of`.
const words = (...rows) =>
  rows.map((row, i) => {
    const [text, begin, end, of = text, more = {}] = [].concat(row);
    return {
      id: `w${i}`,
      text,
      metadata: begin === undefined ? {} : { timing: { begin, end, of, ...more } },
    };
  });
const laid = (...rows) => layoutWords(words(...rows), SEGMENT);
const places = (blocks) => blocks.map((b) => [b.begin, b.end, b.state]);

describe('layoutWords', () => {
  it('lays words with no time evenly over what is left between timed ones', () => {
    expect(places(laid('a', 'b', 'c', 'd'))).toEqual([
      [10, 11, 'guess'],
      [11, 12, 'guess'],
      [12, 13, 'guess'],
      [13, 14, 'guess'],
    ]);
    expect(places(laid('a', ['b', 11, 12], 'c', 'd'))).toEqual([
      [10, 11, 'guess'],
      [11, 12, 'firm'],
      [12, 13, 'guess'],
      [13, 14, 'guess'],
    ]);
  });

  it('draws an out-of-date time where it is, unless it may not stand there', () => {
    expect(places(laid(['a', 10.5, 11, 'aa'], 'b'))).toEqual([
      [10.5, 11, 'outOfDate'],
      [11, 14, 'guess'],
    ]);
    const over = laid(['a', 10, 12], ['b', 11, 13, 'bb'], 'c');
    expect(places(over)).toEqual([
      [10, 12, 'firm'],
      [12, 13, 'outOfDate'],
      [13, 14, 'guess'],
    ]);
    expect(over[1].problem).toBe('overlap');
  });

  it('brings a time that leaves the segment back into reach, and says why', () => {
    const [first, second] = laid(['a', 10, 12], ['b', 13, 15]);
    expect([first.state, second.state, second.problem]).toEqual(['firm', 'broken', 'outside']);
    expect([second.begin, second.end]).toEqual([12, 14]);
    // A broken time stands in nobody's way.
    expect(laid(['a', 9, 13], ['b', 11, 12]).map((b) => b.state)).toEqual(['broken', 'firm']);
  });

  it('takes words that touch as floats add up for words that touch', () => {
    const blocks = laid(['a', 10.1, 10.1 + 0.2], ['b', 10.3, 10.3 + 0.6], ['c', 10.9, 14 + 1e-9]);
    expect(blocks.map((b) => b.state)).toEqual(['firm', 'firm', 'firm']);
    const moved = moveEdge(blocks, SEGMENT, { index: 1, side: 'end', time: 11 });
    expect(moved.map((m) => m.index)).toEqual([1, 2]);
    expect(moved[0].end).toBe(moved[1].begin);
  });

  it('marks a word with no room', () => {
    const blocks = laid(['a', 10, 12], 'b', ['c', 12, 14]);
    expect(blocks[1]).toMatchObject({ begin: 12, end: 12, cramped: true });
  });
});

describe('moveEdge', () => {
  const move = (blocks, index, side, time, alone) =>
    moveEdge(blocks, SEGMENT, { index, side, time, alone });

  it('moves the edge two firm words share, or one of them alone', () => {
    const blocks = laid(['a', 10, 12], ['b', 12, 14]);
    expect(move(blocks, 0, 'end', 12.5)).toEqual([
      { index: 0, begin: 10, end: 12.5 },
      { index: 1, begin: 12.5, end: 14 },
    ]);
    expect(move(blocks, 1, 'begin', 11.5)).toEqual([
      { index: 1, begin: 11.5, end: 14 },
      { index: 0, begin: 10, end: 11.5 },
    ]);
    expect(move(blocks, 0, 'end', 11.5, true)).toEqual([{ index: 0, begin: 10, end: 11.5 }]);
    // Alone it has nowhere to go but back.
    expect(move(blocks, 0, 'end', 12.5, true)).toEqual([]);
    expect(move(blocks, 0, 'end', 20)[0].end).toBeCloseTo(13.98);
    expect(move(blocks, 0, 'end', 0)[0].end).toBeCloseTo(10.02);
  });

  it('stops at a firm word, at the segment and short of the guesses between', () => {
    const blocks = laid(['a', 10, 11], 'b', ['c', 13, 13.5]);
    expect(move(blocks, 0, 'end', 13)[0].end).toBeCloseTo(12.98);
    expect(move(blocks, 2, 'end', 99)).toEqual([{ index: 2, begin: 13, end: 14 }]);
    // A guess beside it is never written.
    expect(move(laid('a', 'b'), 0, 'end', 11)).toEqual([{ index: 0, begin: 10, end: 11 }]);
  });

  it('moves a guess alone, and never into a stored time beside it', () => {
    const blocks = laid(['a', 10, 11], 'b', ['c', 13, 13.5]);
    for (const alone of [false, true]) {
      expect(move(blocks, 1, 'begin', 11.5, alone)).toEqual([{ index: 1, begin: 11.5, end: 13 }]);
      expect(move(blocks, 1, 'end', 12, alone)).toEqual([{ index: 1, begin: 11, end: 12 }]);
      expect(move(blocks, 1, 'begin', 10.5, alone)).toEqual([]);
      expect(move(blocks, 1, 'end', 13.2, alone)).toEqual([]);
    }
    // Past the guess beside it, as far as the stored time and the least of a word.
    const two = laid(['a', 10, 11], 'b', 'c', ['d', 13, 14]);
    expect(move(two, 1, 'end', 99)).toEqual([{ index: 1, begin: 11, end: 12.98 }]);
    // An out-of-date time drawn where it is stored is one too.
    const old = laid(['a', 10, 11, 'aa'], 'b');
    expect(move(old, 1, 'begin', 10.5)).toEqual([]);
  });

  it('moves a word drawn where its time is not stored alone, as a guess', () => {
    // b is stored as 11 to 13, over a, and drawn from 12.
    const blocks = laid(['a', 10, 12], ['b', 11, 13, 'bb']);
    expect(blocks[1].begin).toBe(12);
    expect(move(blocks, 1, 'begin', 11.5)).toEqual([]);
    expect(move(blocks, 1, 'begin', 12.5)).toEqual([{ index: 1, begin: 12.5, end: 14 }]);
  });

  it('moves an out-of-date word alone, and a firm word beside it alone', () => {
    // d is firm and ends at 12, where e, out of date, begins.
    const blocks = laid(['d', 10, 12], ['e', 12, 14, 'ee']);
    expect(blocks[1]).toMatchObject({ begin: 12, end: 14, state: 'outOfDate' });
    for (const alone of [false, true]) {
      expect(move(blocks, 1, 'begin', 12.5, alone)).toEqual([{ index: 1, begin: 12.5, end: 14 }]);
      // It stops at the firm word's stored end.
      expect(move(blocks, 1, 'begin', 11.5, alone)).toEqual([]);
      expect(move(blocks, 0, 'end', 11.5, alone)).toEqual([{ index: 0, begin: 10, end: 11.5 }]);
    }
  });

  it('keeps whole milliseconds, and the edge it stops at as stored', () => {
    const blocks = laid(['a', 10, 11], ['b', 12.34567, 13]);
    expect(move(blocks, 0, 'end', 11.23456)[0].end).toBe(11.235);
    expect(move(blocks, 0, 'end', 13)[0].end).toBe(12.34567);
  });

  it('moves nothing for no move, and a word with no room not at all', () => {
    expect(move(laid(['a', 10, 11]), 0, 'end', 11.0001)).toEqual([]);
    expect(move(laid(['a', 10, 12], 'b', ['c', 12, 14]), 1, 'end', 13)).toEqual([]);
  });
});

// Made-up rows of every kind of word, and every edge dragged somewhere.
describe('whatever is moved or placed', () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const time = () => 9.8 + random() * 4.4;
  const row = () =>
    words(
      ...Array.from({ length: 1 + Math.floor(random() * 6) }, (_, i) => {
        const kind = random();
        if (kind < 0.35) return `w${i}`;
        // In step with the text most of the time, anywhere the rest.
        const begin = kind < 0.85 ? 10 + i * 0.6 + random() * 0.1 : time();
        const end = kind < 0.85 ? begin + 0.1 + random() * 0.5 : time();
        return [`w${i}`, begin, end, random() < 0.2 ? 'old' : `w${i}`];
      }),
    );
  const placed = (list, changes) =>
    list.map((word, i) => {
      const at = changes.find(({ index }) => index === i);
      return at
        ? { ...word, metadata: { timing: { begin: at.begin, end: at.end, of: word.text } } }
        : word;
    });
  const firmIn = (blocks) => blocks.flatMap((b, i) => (b.state === 'firm' ? [i] : []));

  it('stands, and what stood goes on standing', () => {
    let moves = 0;
    for (let n = 0; n < 3000; n += 1) {
      const list = row();
      const blocks = layoutWords(list, SEGMENT);
      for (let i = 1; i < blocks.length; i += 1) {
        expect(blocks[i].begin).toBeGreaterThanOrEqual(blocks[i - 1].end);
      }
      const index = Math.floor(random() * list.length);
      const changes = moveEdge(blocks, SEGMENT, {
        index,
        side: random() < 0.5 ? 'begin' : 'end',
        time: time(),
        alone: random() < 0.3,
      });
      const { id: _, ...here } = { ...blocks[index], index };
      for (const made of [changes, here.cramped ? [] : [here]]) {
        if (!made.length) continue;
        moves += 1;
        // Only words with a stored time share an edge.
        if (made.length > 1) expect(made.every((m) => blocks[m.index].timing)).toBe(true);
        const after = firmIn(layoutWords(placed(list, made), SEGMENT));
        expect(after).toEqual(expect.arrayContaining([...firmIn(blocks), index]));
      }
    }
    expect(moves).toBeGreaterThan(3000);
  });
});

describe('segmentWork', () => {
  const MACHINE = { prov: 'inferred', provSource: 'service:x' };
  const mine = { prov: 'contributed', provSource: 'user:me' };
  const verifier = writerPolicy(null).reviewable;
  const contributor = writerPolicy('me').reviewable;

  it('is checked when every time stands and is a person’s or confirmed', () => {
    const done = laid(['a', 10, 11], ['b', 11, 12, 'b', { ...MACHINE, provConfirmed: true }]);
    expect(segmentWork(done, verifier)).toMatchObject({ checked: true, mine: false });
    expect(segmentWork([], verifier)).toMatchObject({ checked: false, mine: false });
  });

  it('says what stops it by the first word that does, and how many it stops', () => {
    const stop = (...rows) => segmentWork(laid(...rows), verifier).stop;
    expect(stop('a', ['b', 11, 12, 'bb'], 'c')).toEqual({ reason: 'noTime', count: 2 });
    expect(stop(['a', 10, 11, 'aa'], 'b')).toEqual({ reason: 'outOfDate', count: 1 });
    expect(stop(['a', 10, 12], ['b', 11, 13], 'c')).toEqual({ reason: 'overlap', count: 1 });
    expect(stop(['a', 9, 11], ['b', 11, 12])).toEqual({ reason: 'outside', count: 1 });
    expect(stop(['a', 12, 11])).toEqual({ reason: 'reversed', count: 1 });
    expect(stop(['a', 10, 11, 'a', MACHINE])).toBeNull();
    expect(segmentWork(laid(['a', 10, 11, 'a', MACHINE], 'b'), verifier)).toMatchObject({
      unchecked: 1,
      checked: false,
      mine: true,
    });
  });

  it('leaves a contributor’s times to a reviewer', () => {
    const blocks = laid(['a', 10, 11, 'a', mine]);
    expect(segmentWork(blocks, verifier)).toMatchObject({ checked: false, mine: true });
    expect(segmentWork(blocks, contributor)).toMatchObject({ checked: false, mine: false });
  });
});
