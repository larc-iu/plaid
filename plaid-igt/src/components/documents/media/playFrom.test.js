import { describe, it, expect } from 'vitest';
import { playFrom } from './playFrom.js';

// Every state a stretch may be played from, one line each. MARY and TOM talk
// at once (2.4 to 3), NOE is elsewhere, TWIN is over Mary's own times, and a
// stretch marked on the timeline has no id.
const MARY = { start: 0.5, end: 3, id: 'mary' };
const TOM = { start: 2.4, end: 5, id: 'tom' };
const NOE = { start: 10, end: 12, id: 'noe' };
const TWIN = { ...MARY, id: 'twin' };
const MARK = { start: 0.5, end: 3 };
const longer = (range) => ({ ...range, end: 4 });
const paused = (range) => ({ played: range });
const ended = (range) => ({ ended: { at: range.end, range } });

const ON = 'on';
const START = 'start';

const STATES = [
  // what, the stretch played, the playhead, who left it there, from where
  ['nothing played yet, playback elsewhere', MARY, 8, {}, START],
  ['nothing played yet, playback before it', MARY, 0, {}, START],
  ['nothing played yet, playback inside it (a click there)', MARY, 1.5, {}, ON],
  ['playback at its very start', MARY, 0.5, {}, ON],
  ['playback just short of its end', MARY, 2.97, {}, START],
  ['no playhead yet', MARY, NaN, {}, START],

  ['itself, paused partway', MARY, 1.5, paused(MARY), ON],
  ['itself, paused partway, its end moved since', longer(MARY), 1.5, paused(MARY), ON],
  [
    'itself, paused partway, its start moved past the pause',
    { ...MARY, start: 2 },
    1.5,
    paused(MARY),
    START,
  ],
  ['itself, played to its end', MARY, 3, ended(MARY), START],
  ['itself, played to its end, the end extended since', longer(MARY), 3, ended(MARY), ON],

  ['another, paused elsewhere', TOM, 11, paused(NOE), START],
  ['another, paused inside both', TOM, 2.7, paused(MARY), START],
  ['another, played to its end inside this one', TOM, 3, ended(MARY), START],
  ['another over the same times, paused partway', TWIN, 1.5, paused(MARY), START],
  [
    'another over the same times, played to its end, this one longer',
    longer(TWIN),
    3,
    ended(MARY),
    START,
  ],
  ['another played to its end, playback moved inside this one since', TOM, 4, ended(MARY), ON],
  ['another ended there, then itself paused there', TOM, 3, { ...ended(MARY), ...paused(TOM) }, ON],
  [
    'itself ended there, then another paused there',
    longer(MARY),
    3,
    { ...ended(MARY), ...paused(TOM) },
    START,
  ],

  ['a marked stretch, paused partway', MARK, 1.5, paused(MARK), ON],
  ['a segment made over the marked stretch paused partway', MARY, 1.5, paused(MARK), ON],
  [
    'a marked stretch over another, paused inside both',
    { start: 1, end: 5 },
    2,
    paused(MARK),
    START,
  ],
];

describe('playFrom', () => {
  it.each(STATES)('%s', (_what, range, at, left, from) => {
    expect(playFrom(range, { at, ...left })).toBe(from === ON ? at : range.start);
  });
});
