// A file's tiers are set in a batch as they are with the file alone, and
// the file's document is built the same: for every fixture file and every
// pair of them (table.js schemaOf, compareSchemas' `defaults`).
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { sessionBuild } from './session.js';
import { addFiles, rowsOf, startTable, tableSession } from './table.js';

// An .eaf of tiers given as `[id, type, parent, annotations, participant]`,
// each annotation `[value, from, to]` (ms) on a time-aligned tier, else
// `[value, parentIndex]` (the parent tier's annotation it refers to).
const TYPES = {
  top: 'TIME_ALIGNABLE="true"',
  timesub: 'TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"',
  incl: 'TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"',
  sub: 'TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"',
  assoc: 'TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"',
};
function eaf(tiers) {
  const slots = [];
  const slot = (ms) => {
    slots.push(ms);
    return `t${slots.length}`;
  };
  const ids = new Map();
  const body = tiers
    .map(([id, type, parent, anns, who]) => {
      const list = anns.map((a, i) => {
        const aid = `${id.replace(/\W/g, '_')}_${i}`;
        ids.set(`${id}\u0000${i}`, aid);
        if (a.length === 3) {
          return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${aid}" TIME_SLOT_REF1="${slot(a[1])}" TIME_SLOT_REF2="${slot(a[2])}"><ANNOTATION_VALUE>${a[0]}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
        }
        const prev =
          i && anns[i - 1][1] === a[1]
            ? ` PREVIOUS_ANNOTATION="${id.replace(/\W/g, '_')}_${i - 1}"`
            : '';
        return `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${aid}" ANNOTATION_REF="${ids.get(`${parent}\u0000${a[1]}`)}"${prev}><ANNOTATION_VALUE>${a[0]}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
      });
      return `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}${who ? ` PARTICIPANT="${who}"` : ''}>${list.join('')}</TIER>`;
    })
    .join('\n');
  const order = slots.map((ms, i) => `<TIME_SLOT TIME_SLOT_ID="t${i + 1}" TIME_VALUE="${ms}"/>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${order.join('')}</TIME_ORDER>
${body}
${Object.entries(TYPES)
  .map(([id, attrs]) => `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" ${attrs}/>`)
  .join('\n')}
</ANNOTATION_DOCUMENT>`;
}

// Sentences, words, morphemes and glosses for one speaker, the words and
// morphemes of the types given.
const speaker = (who, { tx = 'tx', wd = 'sub', mb = 'sub', gl = 'assoc', at = 0 } = {}) => {
  const s = (n) => (who ? `${n}@${who}` : n);
  return [
    [
      s(tx),
      'top',
      null,
      [
        ['los perros', at, at + 900],
        ['ladran', at + 1000, at + 1900],
      ],
      who,
    ],
    [
      s('wd'),
      wd,
      s(tx),
      wd === 'sub'
        ? [
            ['los', 0],
            ['perros', 0],
            ['ladran', 1],
          ]
        : [
            ['los', at, at + 400],
            ['perros', at + 400, at + 900],
            ['ladran', at + 1000, at + 1900],
          ],
      who,
    ],
    [
      s('mb'),
      mb,
      s('wd'),
      [
        ['lo', 0],
        ['-s', 0],
        ['perro', 1],
        ['-s', 1],
        ['ladr', 2],
        ['-an', 2],
      ],
      who,
    ],
    [
      s('gl'),
      gl,
      s('mb'),
      [
        ['the', 0],
        ['PL', 1],
        ['dog', 2],
        ['PL', 3],
        ['bark', 4],
        ['3PL', 5],
      ],
      who,
    ],
    [
      s('ft'),
      'assoc',
      s(tx),
      [
        ['the dogs', 0],
        ['bark', 1],
      ],
      who,
    ],
  ];
};

const FILES = {
  // Every speaker's copies of one type.
  'plain.eaf': eaf(speaker(null)),
  'speakers.eaf': eaf([...speaker('A'), ...speaker('B', { at: 3000 })]),
  // Speakers' copies of `mb` and `gl` of different types (RP2).
  'mixed-types.eaf': eaf([...speaker('A'), ...speaker('B', { at: 3000, gl: 'sub' })]),
  // A top tier `ref` with the words under another name (RP3).
  'ref-orth.eaf': eaf([
    [
      'ref',
      'top',
      null,
      [
        ['uno', 0, 900],
        ['dos', 1000, 1900],
      ],
      'SP1',
    ],
    [
      'orth',
      'sub',
      'ref',
      [
        ['a', 0],
        ['b', 0],
        ['c', 1],
      ],
      'SP1',
    ],
    [
      'morph',
      'sub',
      'orth',
      [
        ['a', 0],
        ['b', 1],
        ['c', 2],
      ],
      'SP1',
    ],
    [
      'gloss',
      'assoc',
      'morph',
      [
        ['A', 0],
        ['B', 1],
        ['C', 2],
      ],
      'SP1',
    ],
  ]),
  // DoReCo's shape: ids on `ref`, the text and words under it.
  'ref-doreco.eaf': eaf([
    [
      'ref',
      'top',
      null,
      [
        ['0001', 0, 900],
        ['0002', 1000, 1900],
      ],
    ],
    [
      'tx',
      'assoc',
      'ref',
      [
        ['los perros', 0],
        ['ladran', 1],
      ],
    ],
    [
      'wd',
      'timesub',
      'ref',
      [
        ['los', 0, 400],
        ['perros', 400, 900],
        ['ladran', 1000, 1900],
      ],
    ],
    [
      'mb',
      'sub',
      'wd',
      [
        ['lo', 0],
        ['-s', 0],
        ['perro', 1],
        ['ladr', 2],
      ],
    ],
    [
      'gl',
      'assoc',
      'mb',
      [
        ['the', 0],
        ['PL', 1],
        ['dog', 2],
        ['bark', 3],
      ],
    ],
  ]),
  // The words tier named `words` (RP4 H4).
  'words.eaf': eaf([
    ['tx', 'top', null, [['los perros', 0, 900]]],
    [
      'words',
      'sub',
      'tx',
      [
        ['los', 0],
        ['perros', 0],
      ],
    ],
    ['free translation', 'assoc', 'tx', [['the dogs', 0]]],
  ]),
  // A second top tier in a gap of the first (RP1).
  'two-tops.eaf': eaf([
    [
      'AvisSam',
      'top',
      null,
      [
        ['1', 0, 900],
        ['2', 1000, 1900],
      ],
      'W',
    ],
    [
      'utt',
      'timesub',
      'AvisSam',
      [
        ['los perros', 0, 900],
        ['ladran', 1000, 1900],
      ],
      'W',
    ],
    ['RoySam', 'top', null, [['3', 2000, 2900]]],
    ['utt-rs', 'timesub', 'RoySam', [['hola', 2000, 2900]]],
  ]),
  // A blank sentence over words with text.
  'blank.eaf': eaf([
    ['tx', 'top', null, [['', 0, 900]]],
    [
      'wd',
      'sub',
      'tx',
      [
        ['los', 0],
        ['perros', 0],
      ],
    ],
  ]),
};

const media = { byFile: new Map(), tracks: new Map() };
const parsed = Object.fromEntries(Object.entries(FILES).map(([n, x]) => [n, readEaf(x, n)]));
const tableOf = (names) =>
  addFiles(
    startTable({ schema: { skipEmptyTiers: true } }),
    names.map((n) => parsed[n]),
  );
// What each tier of a file becomes, and its field name, by tier id.
const defaultsIn = (t, fileName) =>
  Object.fromEntries(
    rowsOf(t).flatMap((r) =>
      (r.row.refs ?? [])
        .filter((ref) => ref.startsWith(`${fileName}\u0000`))
        .map((ref) => [ref.split('\u0000')[1], [r.becomes, r.name]]),
    ),
  );
const documentIn = (t, fileName) => {
  const built = sessionBuild(tableSession(t), { media });
  const doc = built?.documents.find((d) => d.name === fileName.replace(/\.eaf$/, ''));
  if (!doc) return null;
  const { id: _id, ...rest } = doc;
  return rest;
};

const names = Object.keys(FILES);
const pairs = names.flatMap((a, i) => names.slice(i + 1).map((b) => [a, b]));

describe('a file in a batch', () => {
  it.each(pairs)('%s and %s: each file’s tiers set and built as alone', (a, b) => {
    const both = tableOf([a, b]);
    for (const name of [a, b]) {
      const alone = tableOf([name]);
      expect(defaultsIn(both, name), name).toEqual(defaultsIn(alone, name));
      expect(documentIn(both, name), name).toEqual(documentIn(alone, name));
    }
  });

  it('builds a document for every fixture alone, with its sentences', () => {
    for (const name of names) {
      expect(documentIn(tableOf([name]), name), name).not.toBeNull();
    }
  });

  it('keeps the morphemes and glosses of a file whose speakers’ tiers differ in type', () => {
    const t = tableOf(['plain.eaf', 'mixed-types.eaf']);
    const d = defaultsIn(t, 'mixed-types.eaf');
    expect(d['mb@A'][0]).toBe('morphemes');
    expect(d['mb@B'][0]).toBe('morphemes');
  });

  it('keeps the words of a file with a top tier `ref` beside a DoReCo file', () => {
    const d = defaultsIn(tableOf(['ref-doreco.eaf', 'ref-orth.eaf']), 'ref-orth.eaf');
    expect(d.orth[0]).toBe('words');
    expect(d.morph[0]).toBe('morphemes');
  });
});
