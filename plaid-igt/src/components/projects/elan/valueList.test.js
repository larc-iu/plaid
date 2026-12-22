import { describe, it, expect } from 'vitest';
import { eafOf } from '@/test/elanScreen.js';
import { valueList } from './valueList.js';
import { IMPORT_WORDS, CONVERT_WORDS } from './hostWords.js';
import { readEaf } from '@/import/elan/readEaf';
import { outcomesOf } from '@/import/elan/outcomes';
import { BECOMES as B, tierSummary, withPresets } from '@/import/elan/settings';
import { BOM } from '@/utils/csv.js';
import { parseDelimited } from '@ui/lib/delimited.js';

// The list says of every annotation what outcomesOfFile says of it, and
// nothing else: each kind of destination and each kind of reason here.

const FILE = readEaf(
  eafOf([
    {
      id: 'tx',
      anns: [
        ['s1', 0, 2000, 'perros'],
        ['s2', 2000, 4000, 'otra "línea", así'],
      ],
    },
    {
      id: 'wd',
      parent: 'tx',
      anns: [
        ['w1', 's1', 'perros'],
        ['w2', 's2', 'dos'],
        ['w3', 's2', ''],
      ],
    },
    {
      id: 'mb',
      parent: 'wd',
      anns: [
        ['m1', 'w1', 'perro'],
        ['m2', 'w1', '-s'],
        ['m3', 'w2', 'dos'],
        ['m4', 'w3', 'x'],
      ],
    },
    {
      id: 'ge',
      parent: 'mb',
      type: 'assoc',
      anns: [
        ['g1', 'm1', 'dog'],
        ['g2', 'm2', '-PL'],
      ],
    },
    { id: 'ipa', parent: 'wd', type: 'assoc', anns: [['i1', 'w1', 'pe']] },
    {
      id: 'nt',
      anns: [
        ['n1', 100, 200, 'a'],
        ['n2', 300, 400, 'b'],
        ['n3', 9000, 9500, 'late'],
      ],
    },
    { id: 'id', anns: [['x1', 0, 2000, '1']] },
    { id: 'zz', anns: [['z1', 0, 2000, 'q']] },
  ]),
  'a.eaf',
);
const CHOSEN = {
  tx: { becomes: B.SENTENCES },
  wd: { becomes: B.WORDS },
  mb: { becomes: B.MORPHEMES },
  ge: { becomes: B.GLOSSES },
  ipa: { becomes: B.SPELLING, field: 'IPA' },
  nt: { becomes: B.ON_SENTENCE, field: 'Note' },
  id: { becomes: B.OUT },
};
const settingsOf = (files) =>
  withPresets(
    files,
    new Map(tierSummary(files).flatMap((n) => (CHOSEN[n.name] ? [[n.key, CHOSEN[n.name]]] : []))),
  );
const rowsOf = async (files, words = IMPORT_WORDS) => {
  const settings = settingsOf(files);
  const outcomes = outcomesOf(files, settings);
  const text = (await valueList(files, outcomes, settings, words)).join('');
  expect(text.startsWith(BOM)).toBe(true);
  const [header, ...rows] = parseDelimited(text.slice(1), ',').map((r) => r.cells);
  return { header, rows, outcomes };
};

describe('the list of values', () => {
  it('has a row for each annotation, in the screen’s words', async () => {
    const { header, rows } = await rowsOf([FILE]);
    expect(header).toEqual(['File', 'Tier', 'Value', 'Start', 'End', 'Destination', 'Note']);
    expect(rows).toEqual([
      ['a.eaf', 'tx', 'perros', '00:00:00.000', '00:00:02.000', 'Sentences', ''],
      [
        'a.eaf',
        'tx',
        'otra "línea", así',
        '00:00:02.000',
        '00:00:04.000',
        'Sentences',
        '1 sentence is rebuilt from its words, with its typed line kept in a sentence field.',
      ],
      ['a.eaf', 'wd', 'perros', '', '', 'Words', ''],
      ['a.eaf', 'wd', 'dos', '', '', 'Words', ''],
      ['a.eaf', 'wd', '', '', '', '', 'Blank. Not imported.'],
      ['a.eaf', 'mb', 'perro', '', '', 'Morphemes', ''],
      // Guarded, so a spreadsheet does not read it as a formula.
      ['a.eaf', 'mb', "'-s", '', '', 'Morphemes', ''],
      ['a.eaf', 'mb', 'dos', '', '', '', 'Not imported: same as its word.'],
      ['a.eaf', 'mb', 'x', '', '', '', 'Not imported: the word here is blank (wd).'],
      ['a.eaf', 'ge', 'dog', '', '', 'Glosses', ''],
      ['a.eaf', 'ge', "'-PL", '', '', 'Glosses', ''],
      ['a.eaf', 'ipa', 'pe', '', '', 'Orthography: IPA', ''],
      ...['a', 'b'].map((v, i) => [
        'a.eaf',
        'nt',
        v,
        `00:00:00.${i ? 3 : 1}00`,
        `00:00:00.${i ? 4 : 2}00`,
        'Sentence Field: Note',
        'Joined with 1 other value of its sentence.',
      ]),
      [
        'a.eaf',
        'nt',
        'late',
        '00:00:09.000',
        '00:00:09.500',
        '',
        'Not imported: not inside any sentence.',
      ],
      ['a.eaf', 'id', '1', '00:00:00.000', '00:00:02.000', '', 'Tier left out.'],
      ['a.eaf', 'zz', 'q', '00:00:00.000', '00:00:02.000', '', 'Tier unassigned.'],
    ]);
  });

  it('says converted on the converter page', async () => {
    const page = await rowsOf([FILE], CONVERT_WORDS);
    expect(page.rows[4][6]).toBe('Blank. Not converted.');
    expect(page.rows[7][6]).toBe('Not converted: same as its word.');
  });

  it('gives the page its turn while it writes a large upload', async () => {
    const n = 9000;
    const big = {
      ...FILE,
      fileName: 'big.eaf',
      tiers: [
        {
          ...FILE.tiers.find((x) => x.id === 'nt'),
          annotations: Array.from({ length: n }, (_, i) => ({
            id: `n${i}`,
            kind: 'alignable',
            value: `v${i}`,
            beginMs: i,
            endMs: i + 1,
          })),
        },
      ],
    };
    let turns = 0;
    const timer = setInterval(() => (turns += 1), 0);
    const settings = settingsOf([big]);
    const outcomes = outcomesOf([big], settings);
    turns = 0;
    const parts = await valueList([big], outcomes, settings, IMPORT_WORDS);
    clearInterval(timer);
    expect(turns).toBeGreaterThan(0);
    expect(parts.join('').split('\r\n')).toHaveLength(n + 2);
  });
});
