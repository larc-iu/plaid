// A file's tiers are set in a batch as they are with the file alone, and
// the file's document is built the same: for every fixture file and every
// pair of them. Only what ELAN states sets a row (table.js structuralOf),
// so it holds by construction.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { sessionBuild, sessionProblems } from './session.js';
import { withSpine } from '../../../../test/elanRoles.js';
import {
  addFiles,
  BECOMES,
  BY,
  LEFT_OUT,
  rowsOf,
  setRow,
  startTable,
  tableSession,
  unchosenOf,
} from './table.js';

// An .eaf of tiers given as `[id, type, parent, annotations, participant]`,
// each annotation `[value, from, to]` (ms) on a time-aligned tier, else
// `[value, parentIndex]` (the parent tier's annotation it refers to).
const TYPES = {
  top: 'TIME_ALIGNABLE="true"',
  label: 'TIME_ALIGNABLE="true"',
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
  // A top tier on the sentences' times with a tier dividing it (RP9 F7, n03b).
  'field-under.eaf': eaf([
    ...speaker(null),
    [
      'orth',
      'top',
      null,
      [
        ['Los perros', 0, 900],
        ['Ladran', 1000, 1900],
      ],
      null,
    ],
    [
      'orthw',
      'sub',
      'orth',
      [
        ['Los', 0],
        ['perros', 0],
        ['Ladran', 1],
      ],
      null,
    ],
  ]),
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
  // Two speakers' tiers of one type, a second tier of the first speaker,
  // a title of another type and a tier of no one (RP7 F1, the review's B).
  'people.eaf': eaf([
    [
      'A-tx',
      'top',
      null,
      [
        ['los perros', 0, 900],
        ['ladran', 1000, 1900],
      ],
      'A',
    ],
    ['B-tx', 'top', null, [['hola', 500, 1500]], 'B'],
    [
      'A-hand',
      'top',
      null,
      [
        ['PERRO', 100, 800],
        ['LADRAR', 1100, 1800],
      ],
      'A',
    ],
    ['title', 'label', null, [['The dogs', 0, 1900]], 'UNK'],
    ['notes', 'top', null, [['a note', 200, 700]]],
  ]),
  // Ids on the times of a tier not transcribed yet (the e2e's z.eaf).
  'ids-blank.eaf': eaf([
    [
      'ID',
      'top',
      null,
      [
        ['1', 0, 900],
        ['2', 1000, 1900],
      ],
    ],
    [
      'Pause',
      'top',
      null,
      [
        ['', 0, 900],
        ['', 1000, 1900],
        ['', 2000, 2900],
      ],
    ],
  ]),
  // The Upper Tanana shape: a top tier of ids, the utterance dividing its
  // time, a translation of the utterance and a comment on the id (RP5 F1,
  // F2, the review's D).
  'ids-utt.eaf': eaf([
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
    [
      'free trans',
      'assoc',
      'utt',
      [
        ['the dogs', 0],
        ['bark', 1],
      ],
      'W',
    ],
    [
      'utt cmt',
      'assoc',
      'AvisSam',
      [
        ['a comment', 0],
        ['', 1],
      ],
      'W',
    ],
  ]),
  // The RINCO shape: a top tier of ids, the text Included_In it on the same
  // times, and the id's other tiers Included_In it beside the text (RP12 F4).
  'ids-incl.eaf': eaf([
    [
      'ID',
      'top',
      null,
      [
        ['q1', 0, 900],
        ['q2', 1000, 1900],
      ],
    ],
    [
      'Text',
      'incl',
      'ID',
      [
        ['los perros', 0, 900],
        ['ladran', 1000, 1900],
      ],
    ],
    [
      'Voice',
      'incl',
      'ID',
      [
        ['male', 0, 900],
        ['female', 1000, 1900],
      ],
    ],
  ]),
  // A speaker's transcription tx@KZ under the ids, and a top tier named tx
  // (RP10 F4).
  'two-tx.eaf': eaf([
    ['ref@KZ', 'top', null, [['1', 0, 900]], 'KZ'],
    ['tx@KZ', 'assoc', 'ref@KZ', [['los perros', 0]], 'KZ'],
    ['tx', 'top', null, [['pause', 0, 900]]],
  ]),
  // Two tiers of one speaker on the same times, and a translation on them
  // (RP7 F2).
  'two-on-times.eaf': eaf([
    ['A-tx', 'top', null, [['los perros', 0, 900]], 'A'],
    ['A-hand', 'top', null, [['PERRO', 0, 900]], 'A'],
    ['A-ft', 'top', null, [['the dogs', 0, 900]], 'A'],
  ]),
  // DoReCo Beja's shape: a free translation of the same speaker on times
  // of its own, across the sentences' (RP8 F1).
  'own-times-ft.eaf': eaf([
    [
      'ref@AH',
      'top',
      null,
      [
        ['0001', 0, 900],
        ['0002', 1000, 1900],
      ],
      'AH',
    ],
    [
      'wd@AH',
      'sub',
      'ref@AH',
      [
        ['tag', 0],
        ['iːfiʔ', 1],
      ],
      'AH',
    ],
    ['Mft', 'label', null, [['There was a man', 0, 1500]], 'AH'],
  ]),
  // An orthographic line with words and a phonetic line on its very times
  // (RP6 H1).
  'orth-phon.eaf': eaf([
    [
      'orth',
      'top',
      null,
      [
        ['los perros', 0, 900],
        ['ladran', 1000, 1900],
      ],
      'A',
    ],
    [
      'orth-words',
      'sub',
      'orth',
      [
        ['los', 0],
        ['perros', 0],
        ['ladran', 1],
      ],
      'A',
    ],
    [
      'phon',
      'top',
      null,
      [
        ['lo pero', 0, 900],
        ['laðran', 1000, 1900],
      ],
      'A',
    ],
  ]),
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
  // Sentences of ids, the text under them and the words under the text
  // (RP4 H2).
  'ids-text.eaf': eaf([
    [
      'ref',
      'top',
      null,
      [
        ['001', 0, 900],
        ['002', 1000, 1900],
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
      'sub',
      'tx',
      [
        ['los', 0],
        ['perros', 0],
        ['ladran', 1],
      ],
    ],
    [
      'ft',
      'assoc',
      'ref',
      [
        ['the dogs', 0],
        ['bark', 1],
      ],
    ],
  ]),
  // Two speakers' tiers named apart, overlapping (RP4 H1).
  'tx-ab.eaf': eaf([
    [
      'tx-A',
      'top',
      null,
      [
        ['los perros', 0, 900],
        ['ladran', 1000, 1900],
      ],
      'A',
    ],
    [
      'wd-A',
      'sub',
      'tx-A',
      [
        ['los', 0],
        ['perros', 0],
        ['ladran', 1],
      ],
      'A',
    ],
    [
      'tx-B',
      'top',
      null,
      [
        ['un gato', 500, 1400],
        ['maúlla', 1500, 2400],
      ],
      'B',
    ],
    [
      'wd-B',
      'sub',
      'tx-B',
      [
        ['un', 0],
        ['gato', 0],
        ['maúlla', 1],
      ],
      'B',
    ],
  ]),
  // One annotation over the recording, the utterances under it (RP4 H3).
  'span.eaf': eaf([
    ['recording', 'top', null, [['', 0, 2000]]],
    [
      'utterance',
      'timesub',
      'recording',
      [
        ['los perros', 0, 900],
        ['un gato', 900, 2000],
      ],
    ],
    [
      'translation',
      'assoc',
      'utterance',
      [
        ['the dogs', 0],
        ['a cat', 1],
      ],
    ],
  ]),
  // Two top tiers on the same times, one with a translation, one with
  // morphemes (RP3 F9).
  'parallel.eaf': eaf([
    ['text0', 'top', null, [['los perros', 0, 900]]],
    ['trans', 'assoc', 'text0', [['the dogs', 0]]],
    ['text1', 'top', null, [['los perros', 0, 900]]],
    [
      'morph',
      'sub',
      'text1',
      [
        ['lo', 0],
        ['-s', 0],
      ],
    ],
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
const parsed = Object.fromEntries(
  Object.entries(FILES).map(([n, x]) => [n, readEaf(x, n, { structural: true })]),
);
const B = BECOMES;
const tableOf = (names) =>
  addFiles(
    startTable(),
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

const row = (t, label) => rowsOf(t).find((r) => r.label === label);
// Rows set by label, in order, as an assistant sets them.
const pick = (t, settings) => {
  let out = t;
  for (const [label, becomes] of Object.entries(settings)) {
    out = setRow(out, row(out, label).key, { becomes }, { by: BY.ASSISTANT });
  }
  return out;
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

  it('sets no top tier with annotations of any fixture, and Import waits for each', () => {
    for (const name of names) {
      const t = tableOf([name]);
      const open = rowsOf(t).filter((r) => r.becomes == null);
      for (const r of rowsOf(t).filter((x) => !x.parentKey && x.row.annotationCount > 0)) {
        expect(open, `${name} ${r.label}`).toContain(r);
      }
      // A one-to-one tier under a top tier not chosen waits for it (rule E):
      // Import waits for that top tier.
      const waiting = open.filter(
        (r) => r.parentKey && open.some((x) => x.key === r.parentKey),
      ).length;
      if (open.length)
        expect(unchosenOf(t).flatMap((g) => g.rows).length).toBe(open.length - waiting);
    }
  });

  it('builds every fixture once a person sets its sentences', () => {
    const sentencesOf = {
      'plain.eaf': ['tx'],
      'speakers.eaf': ['tx'],
      'tx-ab.eaf': ['tx-A', 'tx-B'],
      'people.eaf': ['tx'],
    };
    for (const [name, labels] of Object.entries(sentencesOf)) {
      const t = pick(tableOf([name]), Object.fromEntries(labels.map((l) => [l, B.SENTENCES])));
      expect(documentIn(t, name)?.sentences.length, name).toBeGreaterThan(0);
    }
  });

  it('keeps the morphemes and glosses of a file whose speakers’ tiers differ in type', () => {
    const t = withSpine(pick(tableOf(['plain.eaf', 'mixed-types.eaf']), { tx: B.SENTENCES }));
    const d = defaultsIn(t, 'mixed-types.eaf');
    expect(d['mb@A'][0]).toBe('morphemes');
    expect(d['mb@B'][0]).toBe('morphemes');
  });

  it('starts every speaker’s top tier not chosen, and takes each set to Sentences', () => {
    let t = tableOf(['tx-ab.eaf']);
    expect([row(t, 'tx-A').becomes, row(t, 'tx-B').becomes]).toEqual([null, null]);
    t = pick(t, { 'tx-A': B.SENTENCES, 'tx-B': B.SENTENCES });
    expect(row(t, 'wd-B').becomes).toBeNull();
    t = withSpine(t);
    expect(row(t, 'wd-B').becomes).toBe(B.WORDS);
    expect(documentIn(t, 'tx-ab.eaf').sentences).toHaveLength(4);
  });

  it('reads the words under the text of a tier of ids once set so, keeping the ids', () => {
    let t = pick(tableOf(['ids-text.eaf']), { ref: B.SENTENCES });
    // Under a one-to-one tier of the sentences: not chosen.
    expect(row(t, 'wd').becomes).toBeNull();
    t = pick(t, { wd: B.WORDS });
    const doc = documentIn(t, 'ids-text.eaf');
    expect(doc.body).toBe('los perros\nladran');
    expect(doc.sentences.map((x) => x.fields.ref)).toEqual(['001', '002']);
    expect(doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''))).toEqual([
      'los',
      'perros',
      'ladran',
    ]);
  });

  it('offers Sentences on a time-aligned tier under a span, and leaves the span out, saying why', () => {
    let t = tableOf(['span.eaf']);
    expect(row(t, 'utterance').choices).toContain(B.SENTENCES);
    t = pick(t, { utterance: B.SENTENCES });
    const span = row(t, 'recording');
    expect([span.choices, span.why]).toEqual([[B.OUT], LEFT_OUT.ABOVE]);
    expect(row(t, 'translation').becomes).toBe(B.ON_SENTENCE);
    const doc = documentIn(t, 'span.eaf');
    expect(doc.sentences.map((x) => x.fields.translation)).toEqual(['the dogs', 'a cat']);
  });

  it('keeps each speaker’s times once both are set to Sentences, and leaves the rest to choose', () => {
    let t = tableOf(['people.eaf']);
    // The speakers' prefixes are not part of a row's name: A-tx and B-tx
    // are one row, tx.
    t = pick(t, { tx: B.SENTENCES });
    const d = defaultsIn(t, 'people.eaf');
    expect(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v[0]]))).toEqual({
      'A-tx': 'sentences',
      'B-tx': 'sentences',
      'A-hand': null,
      title: null,
      notes: null,
    });
    const doc = documentIn(t, 'people.eaf');
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd, a.speaker])).toEqual([
      [0, 0.9, 'A'],
      [0.5, 1.5, 'B'],
      [1, 1.9, 'A'],
    ]);
  });

  it('reads ids on the times of a blank tier as its values once set so: a file without sentences, never a problem', () => {
    let t = pick(tableOf(['ids-blank.eaf']), { Pause: B.SENTENCES });
    expect(row(t, 'ID')).toMatchObject({ becomes: null });
    expect(row(t, 'ID').choices).toContain(B.ON_SENTENCE);
    t = pick(t, { ID: B.ON_SENTENCE });
    expect(sessionProblems(tableSession(t))).toEqual([]);
    expect(documentIn(t, 'ids-blank.eaf').sentences).toEqual([]);
  });

  it('reads the Upper Tanana shape with its utterances set to Sentences: words from the text, every field kept', () => {
    let t = pick(tableOf(['ids-utt.eaf']), { utt: B.SENTENCES });
    // The tier of ids above, on their times, is offered as a value, not set.
    expect(row(t, 'AvisSam')).toMatchObject({ becomes: null });
    expect(row(t, 'free trans').becomes).toBe(B.ON_SENTENCE);
    t = pick(t, { AvisSam: B.ON_SENTENCE });
    // The comment on an id, read through it.
    expect(row(t, 'utt cmt').becomes).toBe(B.ON_SENTENCE);
    expect(sessionProblems(tableSession(t))).toEqual([]);
    const doc = documentIn(t, 'ids-utt.eaf');
    expect(doc.body).toBe('los perros\nladran');
    expect(doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''))).toEqual([
      'los',
      'perros',
      'ladran',
    ]);
    expect(doc.sentences.map((x) => x.fields)).toEqual([
      { AvisSam: '1', 'free trans': 'the dogs', 'utt cmt': 'a comment' },
      { AvisSam: '2', 'free trans': 'bark' },
    ]);
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 0.9],
      [1, 1.9],
    ]);
  });

  it('reads a tier in time under an id tier, beside the sentences, as a value once the ids are one', () => {
    let t = pick(tableOf(['ids-incl.eaf']), { Text: B.SENTENCES });
    expect(row(t, 'ID').choices).toEqual([B.ON_SENTENCE, B.OUT]);
    expect(row(t, 'Voice')).toMatchObject({ becomes: null });
    t = pick(t, { ID: B.ON_SENTENCE });
    expect(row(t, 'Text').choices).toContain(B.SENTENCES);
    // RP16: by its times too, inside the sentences.
    expect(row(t, 'Voice').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.TIMES, B.SENTENCES, B.OUT]);
    t = pick(t, { Voice: B.ON_SENTENCE });
    expect(sessionProblems(tableSession(t))).toEqual([]);
    expect(documentIn(t, 'ids-incl.eaf').sentences.map((x) => x.fields)).toEqual([
      { ID: 'q1', Voice: 'male' },
      { ID: 'q2', Voice: 'female' },
    ]);
  });

  it('labels two rows of one name by their tier ids, in the table and in what is left out', () => {
    let t = tableOf(['two-tx.eaf']);
    expect(rowsOf(t).map((r) => r.label)).toEqual(['ref', 'tx@KZ', 'tx']);
    t = pick(t, { ref: B.SENTENCES, tx: B.OUT });
    const build = sessionBuild(tableSession(t), { media });
    expect(build.stats.skipped.map((x) => [x.label, x.values])).toEqual([['tx', 1]]);
  });

  it('reads a line on the very times of the sentences as a top tier, a value or the sentences', () => {
    let t = tableOf(['orth-phon.eaf']);
    // Not hung under the other: two top tiers, neither chosen.
    expect([row(t, 'orth').parentKey, row(t, 'phon').parentKey]).toEqual([null, null]);
    expect([row(t, 'orth').becomes, row(t, 'phon').becomes]).toEqual([null, null]);
    t = pick(t, { phon: B.SENTENCES });
    expect(row(t, 'orth').choices).toContain(B.ON_SENTENCE);
    t = pick(t, { orth: B.ON_SENTENCE });
    expect(sessionProblems(tableSession(t))).toEqual([]);
    const doc = documentIn(t, 'orth-phon.eaf');
    expect(doc.body).toBe('lo pero\nlaðran');
    expect(doc.sentences.map((x) => x.fields.orth)).toEqual(['los perros', 'ladran']);
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 0.9],
      [1, 1.9],
    ]);
  });

  it('starts a file imported before as that import set it, alone and in a batch', () => {
    // The first import set tx to Sentences, gl to Glosses filling "GL",
    // and ft to the field "Translation": a second import lands on the same
    // fields.
    const priorTiers = (name) =>
      name === 'plain.eaf'
        ? {
            tx: ['sentences'],
            wd: ['words'],
            mb: ['morphemes'],
            gl: ['glosses', 'GL'],
            ft: ['onSentence', 'Translation'],
          }
        : null;
    const fields = { Sentence: ['Translation'], Word: [], Morpheme: ['GL'] };
    const withPrior = (list, f = fields) =>
      addFiles(
        startTable({ schema: { skipEmptyTiers: true }, priorTiers, fields: f }),
        list.map((n) => parsed[n]),
      );
    for (const t of [withPrior(['plain.eaf']), withPrior(['plain.eaf', 'speakers.eaf'])]) {
      const d = defaultsIn(t, 'plain.eaf');
      expect([d.tx[0], d.gl, d.ft]).toEqual([
        'sentences',
        ['glosses', 'GL'],
        ['onSentence', 'Translation'],
      ]);
    }
    expect(row(withPrior(['plain.eaf']), 'ft').fromPrior).toBe(true);
    // A file new to the project shares the rows, and so the settings.
    expect(defaultsIn(withPrior(['plain.eaf', 'speakers.eaf']), 'speakers.eaf')['tx@A'][0]).toBe(
      'sentences',
    );
    // The project's "Translation" renamed since: ft starts as if never
    // imported, never a new field of the old name, and gl as recorded.
    const renamed = withPrior(['plain.eaf'], { ...fields, Sentence: ['Free'] });
    const d = defaultsIn(renamed, 'plain.eaf');
    expect(d.ft).toEqual(
      defaultsIn(pick(tableOf(['plain.eaf']), { tx: B.SENTENCES }), 'plain.eaf').ft,
    );
    expect(d.gl).toEqual(['glosses', 'GL']);
    expect(row(renamed, 'ft').fromPrior).toBe(false);
  });

  it('keeps a record only where every tier above it in the file is recorded too', () => {
    // RP11 H1: Plaid's own export of a document, imported back under the
    // file's name. The record names ft as the sentences and gl, but not tx,
    // wd or mb above them: tx stays free to be the sentences.
    const priorTiers = (name) =>
      name === 'plain.eaf' ? { ft: ['sentences'], gl: ['glosses', 'GL'] } : null;
    const t = addFiles(startTable({ schema: { skipEmptyTiers: true }, priorTiers }), [
      parsed['plain.eaf'],
    ]);
    expect(row(t, 'tx').choices).toContain(B.SENTENCES);
    expect(row(t, 'ft').fromPrior).toBe(false);
    expect(row(t, 'gl').fromPrior).toBe(false);
    expect(row(t, 'tx').becomes).toBeNull();
  });

  it('offers a tier dividing a top tier kept on the very times of the sentences as under the sentences', () => {
    // RP9 F7, RP16 H6: orth, a top tier on the sentences' times, kept On
    // every sentence: a tier dividing it divides the sentences.
    const t = pick(tableOf(['field-under.eaf']), { tx: B.SENTENCES, orth: B.ON_SENTENCE });
    expect(row(t, 'orthw').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.OUT]);
    expect(row(t, 'orthw').becomes).toBeNull();
  });

  it('joins a top tier to the row of its own name and type, whatever other types of that name came before', () => {
    // RP12 F10, RP9 F4: Evenki's `ev` of several types made a row for
    // every file after the second type.
    const file = (name, type) =>
      readEaf(
        eaf([
          [
            'ev',
            type,
            null,
            [
              ['a', 0, 900],
              ['b', 1000, 1900],
            ],
            null,
          ],
          // A tier of its own, so that each file is a pattern of its own.
          [`own${name.replace(/\W/g, '')}`, 'top', null, [['z', 0, 900]], null],
        ]),
        name,
        { structural: true },
      );
    const t = addFiles(startTable(), [
      file('1.eaf', 'top'),
      file('2.eaf', 'label'),
      file('3.eaf', 'top'),
      file('4.eaf', 'label'),
      file('5.eaf', 'top'),
    ]);
    expect(rowsOf(t).filter((r) => r.label === 'ev')).toHaveLength(2);
  });

  it('offers a translation over two whole sentences On the document, not on one of them (rules A and C)', () => {
    const t = pick(tableOf(['own-times-ft.eaf']), { ref: B.SENTENCES });
    const mft = row(t, 'Mft');
    expect(mft.becomes).toBeNull();
    expect(mft.choices).toEqual(expect.arrayContaining([B.ON_DOCUMENT, B.SENTENCES, B.OUT]));
    expect(mft.choices).not.toContain(B.ON_SENTENCE);
  });

  it('keeps a row’s previous choice in its menu, so one step undoes one step', () => {
    const t0 = pick(tableOf(['ref-doreco.eaf']), { ref: B.SENTENCES, wd: B.WORDS });
    const wd = row(t0, 'wd');
    let t = setRow(t0, wd.key, { becomes: B.SENTENCES });
    expect(row(t, 'wd').choices).toContain(wd.becomes ?? B.OUT);
    t = setRow(t, wd.key, { becomes: B.WORDS });
    expect(row(t, 'wd').becomes).toBe(B.WORDS);
    t = setRow(t, wd.key, { becomes: B.ON_SENTENCE });
    expect(row(t, 'wd').choices).toContain(B.WORDS);
  });

  it('swaps a second top tier set to Sentences on the very times of the first, never doubling the sentences (rule E on timed tiers)', () => {
    let t = pick(tableOf(['two-on-times.eaf']), { tx: B.SENTENCES, hand: B.SENTENCES });
    expect(row(t, 'tx')).toMatchObject({ becomes: B.ON_SENTENCE, name: 'tx' });
    expect(row(t, 'hand').swapped).toBe('tx');
    expect(row(t, 'ft').becomes).toBeNull();
    t = pick(t, { ft: B.ON_SENTENCE });
    expect(unchosenOf(t)).toEqual([]);
    const doc = sessionBuild(tableSession(t), { media }).documents[0];
    expect(doc.sentences.map((x) => [x.fields.tx, x.fields.ft])).toEqual([
      ['los perros', 'the dogs'],
    ]);
  });

  it('offers a top tier above the sentences as a value of each where it has their times', () => {
    let t = pick(tableOf(['two-tops.eaf']), { utt: B.SENTENCES });
    const top = row(t, 'AvisSam');
    expect([top.choices, top.becomes]).toEqual([[B.ON_SENTENCE, B.OUT], null]);
    t = pick(t, { AvisSam: B.ON_SENTENCE });
    expect(documentIn(t, 'two-tops.eaf').sentences.map((x) => x.fields.AvisSam ?? null)).toEqual([
      '1',
      '2',
    ]);
  });

  it('offers a top tier set to Sentences on the times of another its value again', () => {
    let t = pick(tableOf(['parallel.eaf']), { text0: B.SENTENCES });
    expect(row(t, 'text1')).toMatchObject({ becomes: null });
    expect(row(t, 'text1').choices).toContain(B.ON_SENTENCE);
    // On the very times of text0: the two swap (rule E on timed tiers),
    // and text0 offers Sentences again to swap back.
    t = pick(t, { text1: B.SENTENCES });
    expect(row(t, 'text0')).toMatchObject({ becomes: B.ON_SENTENCE, name: 'text0' });
    expect(row(t, 'text0').choices).toContain(B.SENTENCES);
    expect(row(t, 'text1').swapped).toBe('text0');
    t = pick(t, { text0: B.SENTENCES });
    expect(row(t, 'text1').becomes).toBe(B.ON_SENTENCE);
    expect(row(t, 'text0').becomes).toBe(B.SENTENCES);
  });

  it('leaves out a tier whose parent the file lacks, saying so, and counts its values', () => {
    const text = FILES['plain.eaf'].replace(
      'TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx"',
      'TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="gone"',
    );
    const t = addFiles(startTable(), [readEaf(text, 'o.eaf')]);
    const ft = rowsOf(t).find((r) => r.label === 'ft');
    expect([ft.choices, ft.why]).toEqual([[BECOMES.OUT], LEFT_OUT.NO_PARENT]);
  });
});
