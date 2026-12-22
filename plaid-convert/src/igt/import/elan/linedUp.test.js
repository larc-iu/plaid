import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { readTextGrid } from './readTextGrid.js';
import { readSubtitles } from '../subtitles/readSubtitles.js';
import { speakerChoices, tierSummary, withPresets } from './settings.js';
import { REQUEST_CHARS, TURN_TASK, requestChars, turnRequest } from './tableTurn.js';
import { STRETCHES_CHARS, STRETCH_VALUES, STRETCH_VALUE_CHARS, linedUp } from './linedUp.js';
import { eafXml } from '../../../../test/elanOutcomes.js';
import { NUMBERED as T, numberedEaf } from '../../../../test/numberedEaf.js';

const TYPES = {
  sub: 'Symbolic_Subdivision',
  assoc: 'Symbolic_Association',
  inc: 'Included_In',
};
// The stretches of `files` with each tier by its row name, one name a tier,
// as `[name, in, values, more]`.
const shown = (files) => {
  const name = new Map(tierSummary(files).map((n) => [n.key, n.name]));
  return linedUp(files, name).map((rows) =>
    rows.map((r) => [r.tier, r.in ?? null, r.values, ...(r.more ? [r.more] : [])]),
  );
};
const eaf = (tiers, name = 'a.eaf') => readEaf(eafXml(tiers, TYPES), name);
const requestOf = (files, more = {}) => {
  const settings = withPresets(files, new Map());
  return turnRequest(tierSummary(files), settings, new Map(), null, {
    speakers: speakerChoices(files, settings),
    ...more,
  });
};
// A TextGrid from tiers of [name, [[begin, end, text], ...]].
const grid = (tiers) =>
  readTextGrid(
    [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '',
      '0 9 <exists>',
      tiers.length,
      ...tiers.flatMap(([name, ivs]) => [
        '"IntervalTier"',
        `"${name}"`,
        '0 9',
        ivs.length,
        ...ivs.map(([b, e, text]) => `${b} ${e} "${text}"`),
      ]),
    ].join('\n'),
    'a.TextGrid',
  );

describe('the stretches of the files a request shows', () => {
  it('lines up every tier of a sentence with the values it is linked to', () => {
    const [first, second] = shown([readEaf(numberedEaf(), 'n.eaf')]);
    expect(first).toEqual([
      [T.number, null, [['1']]],
      [T.translation, T.number, [['the houses are near']]],
      [T.words, T.number, [['tavi', 'moku', 'ren']]],
      [T.pos, T.words, [['n'], ['v'], ['adv']]],
      [T.morphemes, T.words, [['tav', '-i'], ['moku'], ['ren']]],
      [T.glosses, T.morphemes, [['house'], ['PL'], ['be.near'], ['here']]],
    ]);
    // The second is of the other sentence.
    expect(second[0]).toEqual([T.number, null, [['2']]]);
  });

  it('leaves an empty list where a value holds none, and shows a blank value others lie under', () => {
    const [rows] = shown([
      eaf([
        { id: 'num', anns: [['s', '', 0, 900]] },
        {
          id: 'wd',
          type: 'sub',
          parent: 'num',
          anns: [
            ['w1', 'los', 's'],
            ['w2', 'perros', 's', 'w1'],
          ],
        },
        { id: 'nt', type: 'assoc', parent: 'wd', anns: [['n2', 'hm', 'w2']] },
      ]),
    ]);
    expect(rows).toEqual([
      ['num', null, [['']]],
      ['wd', 'num', [['los', 'perros']]],
      ['nt', 'wd', [[], ['hm']]],
    ]);
  });

  it('puts a tier with no link in the finest tier that holds its values by time', () => {
    const [rows] = shown([
      grid([
        [
          'phones',
          [
            [0, 1, 'l'],
            [1, 2, 'o'],
            [2, 3, 'm'],
            [3, 4, 'a'],
            [4, 5, 'n'],
          ],
        ],
        [
          'words',
          [
            [0, 2, 'lo'],
            [2, 5, 'man'],
          ],
        ],
        ['phrase', [[0, 5, 'lo man']]],
      ]),
    ]);
    expect(rows).toEqual([
      ['phrase', null, [['lo man']]],
      ['words', 'phrase', [['lo', 'man']]],
      [
        'phones',
        'words',
        [
          ['l', 'o'],
          ['m', 'a', 'n'],
        ],
      ],
    ]);
  });

  it('keeps each speaker’s values in that speaker’s sentences, as the import does', () => {
    const tiers = ['A', 'B'].flatMap((p, i) => [
      { id: `tx@${p}`, anns: [[`s${p}`, `line ${p}`, i * 100, 1000]] },
      { id: `wd@${p}`, anns: [[`w${p}`, `word ${p}`, 200, 600]] },
    ]);
    expect(shown([eaf(tiers)])).toEqual([
      [
        ['tx@', null, [['line A']]],
        ['wd@', 'tx@', [['word A']]],
      ],
      [
        ['tx@', null, [['line B']]],
        ['wd@', 'tx@', [['word B']]],
      ],
    ]);
  });

  it('shows a sentence, not the whole text, and not a pause written on every tier', () => {
    // Written `~` for a pause, "<p:>" in the file.
    const lines = Array.from(
      { length: 20 },
      (_, i) => ['~', 'uno dos', '~', 'tres cuatro cinco'][i % 4],
    );
    const words = lines.flatMap((line, i) => line.split(' ').map((w, j) => [`w${i}${j}`, w, i, j]));
    const pause = (v) => v.replace('~', '&lt;p:>');
    const [first, second] = shown([
      eaf([
        { id: 'text', anns: [['t', 'A text', 0, 20000]] },
        {
          id: 'tx',
          type: 'inc',
          parent: 'text',
          anns: lines.map((v, i) => [`s${i}`, pause(v), i * 1000, (i + 1) * 1000]),
        },
        {
          id: 'wd',
          type: 'sub',
          parent: 'tx',
          anns: words.map(([id, v, i, j]) => [id, pause(v), `s${i}`, j ? `w${i}${j - 1}` : null]),
        },
        {
          id: 'ph',
          type: 'sub',
          parent: 'wd',
          anns: words.flatMap(([id, v]) =>
            [...v].map((c, k) => [`${id}p${k}`, pause(c), id, k ? `${id}p${k - 1}` : null]),
          ),
        },
      ]),
    ]);
    expect(first).toEqual([
      ['tx', null, [['uno dos']]],
      ['wd', 'tx', [['uno', 'dos']]],
      [
        'ph',
        'wd',
        [
          ['u', 'n', 'o'],
          ['d', 'o', 's'],
        ],
      ],
    ]);
    expect(second[0]).toEqual(['tx', null, [['uno dos']]]);
  });

  it('cuts a long tier and a long value, saying how many values are not shown', () => {
    const long = 'x'.repeat(STRETCH_VALUE_CHARS + 5);
    const [rows] = shown([
      eaf([
        { id: 'tx', anns: [['s', long, 0, 900]] },
        {
          id: 'wd',
          type: 'sub',
          parent: 'tx',
          anns: Array.from({ length: 20 }, (_, i) => [`w${i}`, `w${i}`, 's', i ? `w${i - 1}` : '']),
        },
      ]),
    ]);
    expect(rows[0][2]).toEqual([[`${long.slice(0, STRETCH_VALUE_CHARS)}…`]]);
    expect(rows[1][2][0]).toHaveLength(STRETCH_VALUES);
    expect(rows[1][3]).toBe(20 - STRETCH_VALUES);
  });

  it('shows none of subtitles or a file of one tier, which line nothing up', () => {
    const srt = readSubtitles('1\n00:00:00,000 --> 00:00:01,000\nhello\n', 'a.srt');
    expect(shown([srt])).toEqual([]);
    expect(requestOf([srt], { stretches: [srt] }).task).toBe(TURN_TASK);
  });
});

// 12 files of 27 tiers each, 60 tiers in all: 24 in every file and 3 of its own.
const many = Array.from({ length: 12 }, (_, f) => {
  const names = [
    ...Array.from({ length: 23 }, (_, i) => `shared tier ${i}`),
    ...Array.from({ length: 3 }, (_, i) => `file ${f} tier ${i}`),
  ];
  return eaf(
    [
      {
        id: 'tx',
        anns: [0, 1, 2].map((s) => [`s${s}`, `sentence ${s} `.repeat(9), s * 1000, s * 1000 + 900]),
      },
      ...names.map((id, i) => ({
        id,
        type: 'sub',
        parent: 'tx',
        anns: [0, 1, 2].flatMap((s) =>
          Array.from({ length: 10 }, (_, k) => [
            `t${i}s${s}k${k}`,
            `value ${i} ${s} ${k}`,
            `s${s}`,
            k ? `t${i}s${s}k${k - 1}` : null,
          ]),
        ),
      })),
    ],
    `${f}.eaf`,
  );
});

describe('a request with stretches', () => {
  const files = [readEaf(numberedEaf(), 'n.eaf')];

  it('has them only where they are asked for, the rest of it the same', () => {
    const off = requestOf(files);
    const on = requestOf(files, { stretches: files });
    expect(off.data.stretches).toBeUndefined();
    expect(off.task).toBe(TURN_TASK);
    expect(TURN_TASK).not.toMatch(/stretches/);
    const { stretches, ...rest } = on.data;
    expect(rest).toEqual(off.data);
    expect(on.schema).toEqual(off.schema);
    expect(on.task).toMatch(/^- `stretches`: /m);
    expect(on.task.replace(/^- `stretches`: .*\n/m, '')).toBe(TURN_TASK);
    // Every tier by an id of the request.
    const ids = on.data.tiers.map((t) => t.id);
    for (const r of stretches.flat()) {
      expect(ids).toContain(r.tier);
      if (r.in) expect(ids).toContain(r.in);
    }
  });

  it('is the same each time, and changes nothing it reads', () => {
    const before = JSON.stringify(files);
    const once = requestOf(files, { stretches: files }).data;
    expect(requestOf(files, { stretches: files }).data).toEqual(once);
    expect(requestOf([readEaf(numberedEaf(), 'n.eaf')], { stretches: files }).data).toEqual(once);
    expect(JSON.stringify(files)).toBe(before);
  });

  it('grows by a fixed budget at most, for 60 tiers in 12 patterns too', () => {
    expect(tierSummary(many)).toHaveLength(60);
    const off = requestOf(many);
    const on = requestOf(many, { stretches: many });
    expect(on.data.patterns).toHaveLength(12);
    const chars = JSON.stringify(on.data.stretches).length;
    expect(chars).toBeGreaterThan(0);
    expect(chars).toBeLessThanOrEqual(STRETCHES_CHARS);
    expect(requestChars(on) - requestChars(off)).toBeLessThanOrEqual(STRETCHES_CHARS + 600);
  });

  it('goes without them before it loses anything else where it would be too big', () => {
    const conversation = Array.from({ length: 16 }, () => ({
      by: 'person',
      wrote: 'x'.repeat(1000),
    }));
    const pad = REQUEST_CHARS - requestChars(requestOf(many, { conversation })) - 100;
    conversation[15].wrote += 'y'.repeat(pad);
    const off = requestOf(many, { conversation });
    expect(requestChars(off)).toBe(REQUEST_CHARS - 100);
    const on = requestOf(many, { conversation, stretches: many });
    expect(on.data).toEqual(off.data);
    expect(on.task).toBe(TURN_TASK);
  });
});
