// A file's tiers are set in a batch as they are with the file alone, and
// the file's document is built the same: for every fixture file and every
// pair of them (table.js schemaOf, compareSchemas' `defaults`).
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { sessionBuild, sessionProblems } from './session.js';
import { addFiles, BECOMES, LEFT_OUT, rowsOf, setRow, startTable, tableSession } from './table.js';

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

  it('takes every speaker’s top tier as sentences, whatever its name', () => {
    const t = tableOf(['tx-ab.eaf']);
    const d = defaultsIn(t, 'tx-ab.eaf');
    expect([d['tx-A'][0], d['tx-B'][0], d['wd-B'][0]]).toEqual(['sentences', 'sentences', 'words']);
    expect(documentIn(t, 'tx-ab.eaf').sentences).toHaveLength(4);
  });

  it('reads the words under the text of a tier of ids once set so, keeping the ids', () => {
    let t = tableOf(['ids-text.eaf']);
    // A choice, not the default: the file imports as it did before.
    expect(defaultsIn(t, 'ids-text.eaf').wd[0]).toBe('onSentence');
    t = setRow(t, rowsOf(t).find((r) => r.label === 'wd').key, { becomes: BECOMES.WORDS });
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
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    expect(rowsOf(t).find((r) => r.label === 'utterance').choices).toContain(BECOMES.SENTENCES);
    t = setRow(t, key('utterance'), { becomes: BECOMES.SENTENCES });
    const span = rowsOf(t).find((r) => r.label === 'recording');
    expect([span.choices, span.why]).toEqual([[BECOMES.OUT], LEFT_OUT.ABOVE]);
    const translation = rowsOf(t).find((r) => r.label === 'translation');
    expect(translation.becomes).toBe(BECOMES.ON_SENTENCE);
    const doc = documentIn(t, 'span.eaf');
    expect(doc.sentences.map((x) => x.fields.translation)).toEqual(['the dogs', 'a cat']);
  });

  it('starts as Sentences one tier of each speaker of the first one’s type, every sentence timed', () => {
    const t = tableOf(['people.eaf']);
    const d = defaultsIn(t, 'people.eaf');
    expect(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v[0]]))).toEqual({
      'A-tx': 'sentences',
      'B-tx': 'sentences',
      'A-hand': 'out',
      title: 'out',
      notes: 'out',
    });
    // Each keeps its annotation's times, the two speakers overlapping.
    const doc = documentIn(t, 'people.eaf');
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd, a.speaker])).toEqual([
      [0, 0.9, 'A'],
      [0.5, 1.5, 'B'],
      [1, 1.9, 'A'],
    ]);
  });

  it('reads ids on the times of a blank tier as its values: a file without sentences, never a problem', () => {
    const t = tableOf(['ids-blank.eaf']);
    const d = defaultsIn(t, 'ids-blank.eaf');
    expect([d.ID[0], d.Pause[0]]).toEqual(['onSentence', 'sentences']);
    expect(sessionProblems(tableSession(t))).toEqual([]);
    expect(documentIn(t, 'ids-blank.eaf').sentences).toEqual([]);
  });

  it('reads the Upper Tanana shape with its utterances set to Sentences: words from the text, every field kept', () => {
    let t = tableOf(['ids-utt.eaf']);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    t = setRow(t, key('utt'), { becomes: BECOMES.SENTENCES });
    const at = (label) => rowsOf(t).find((r) => r.label === label);
    expect(at('AvisSam').becomes).toBe(BECOMES.ON_SENTENCE);
    expect(at('free trans').becomes).toBe(BECOMES.ON_SENTENCE);
    expect(at('utt cmt').becomes).toBe(BECOMES.ON_SENTENCE);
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

  it('takes a line on the very times of the sentences for the sentences in their place', () => {
    let t = tableOf(['orth-phon.eaf']);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    expect([row('orth').becomes, row('phon').becomes]).toEqual(['sentences', 'onSentence']);
    expect(row('phon').choices).toContain(BECOMES.SENTENCES);
    t = setRow(t, row('phon').key, { becomes: BECOMES.SENTENCES });
    expect([row('orth').becomes, row('phon').becomes]).toEqual(['onSentence', 'sentences']);
    expect(sessionProblems(tableSession(t))).toEqual([]);
    const doc = documentIn(t, 'orth-phon.eaf');
    expect(doc.body).toBe('lo pero\nlaðran');
    expect(doc.sentences.map((x) => x.fields.orth)).toEqual(['los perros', 'ladran']);
    expect(doc.words).toHaveLength(3);
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 0.9],
      [1, 1.9],
    ]);
    // Leaving the first line out leaves the other offering Sentences.
    t = setRow(t, row('phon').key, { becomes: BECOMES.OUT });
    t = setRow(t, row('orth').key, { becomes: BECOMES.OUT });
    expect(row('phon').choices).toContain(BECOMES.SENTENCES);
  });

  it('starts a file imported before as that import set it, alone and in a batch', () => {
    // The first import set gl to Glosses filling "GL", and ft to the field
    // "Translation": a second import lands on the same fields.
    const priorTiers = (name) =>
      name === 'plain.eaf' ? { gl: ['glosses', 'GL'], ft: ['onSentence', 'Translation'] } : null;
    const fields = { Sentence: ['Translation'], Word: [], Morpheme: ['GL'] };
    const withPrior = (names, f = fields) =>
      addFiles(
        startTable({ schema: { skipEmptyTiers: true }, priorTiers, fields: f }),
        names.map((n) => parsed[n]),
      );
    for (const t of [withPrior(['plain.eaf']), withPrior(['plain.eaf', 'speakers.eaf'])]) {
      const d = defaultsIn(t, 'plain.eaf');
      expect([d.gl, d.ft]).toEqual([
        ['glosses', 'GL'],
        ['onSentence', 'Translation'],
      ]);
    }
    expect(rowsOf(withPrior(['plain.eaf'])).find((r) => r.label === 'ft').fromPrior).toBe(true);
    // A file not imported before is untouched.
    expect(defaultsIn(withPrior(['plain.eaf', 'speakers.eaf']), 'speakers.eaf')).toEqual(
      defaultsIn(tableOf(['speakers.eaf']), 'speakers.eaf'),
    );
    // The project's "Translation" renamed since: ft starts from the fixed
    // rules, never a new field of the old name, and gl as recorded.
    const renamed = withPrior(['plain.eaf'], { ...fields, Sentence: ['Free'] });
    const d = defaultsIn(renamed, 'plain.eaf');
    expect(d.ft).toEqual(defaultsIn(tableOf(['plain.eaf']), 'plain.eaf').ft);
    expect(d.gl).toEqual(['glosses', 'GL']);
    expect(rowsOf(renamed).find((r) => r.label === 'ft').fromPrior).toBe(false);
  });

  it('leaves out a translation on times of its own of a speaker with sentences, as before', () => {
    const t = tableOf(['own-times-ft.eaf']);
    const mft = rowsOf(t).find((r) => r.label === 'Mft');
    expect(mft.becomes).toBe(BECOMES.OUT);
    // Its times are not the sentences': no value on each sentence to offer.
    expect(mft.choices).toEqual([BECOMES.SENTENCES, BECOMES.OUT]);
    const doc = sessionBuild(tableSession(t), { media }).documents[0];
    expect(doc.sentences).toHaveLength(2);
    expect(JSON.stringify(doc)).not.toContain('There was a man');
  });

  it('keeps a row’s previous choice in its menu, so one step undoes one step', () => {
    const t0 = tableOf(['ref-doreco.eaf']);
    const wd = rowsOf(t0).find((r) => r.label === 'wd');
    expect(wd.becomes).toBe(BECOMES.WORDS);
    let t = setRow(t0, wd.key, { becomes: BECOMES.SENTENCES });
    expect(rowsOf(t).find((r) => r.label === 'wd').choices).toContain(BECOMES.WORDS);
    t = setRow(t, wd.key, { becomes: BECOMES.WORDS });
    expect(rowsOf(t).map((r) => [r.label, r.becomes])).toEqual(
      rowsOf(t0).map((r) => [r.label, r.becomes]),
    );
  });

  it('puts a value on the times of two sentences on the first only, and says so', () => {
    let t = tableOf(['two-on-times.eaf']);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    // The participant's prefix is not part of a row's name.
    t = setRow(t, key('hand'), { becomes: BECOMES.SENTENCES });
    expect(rowsOf(t).find((r) => r.label === 'ft').becomes).toBe(BECOMES.ON_SENTENCE);
    const built = sessionBuild(tableSession(t), { media });
    const doc = built.documents[0];
    expect(doc.sentences.map((x) => x.fields.ft ?? null)).toEqual(['the dogs', null]);
    expect(
      doc.warnings.find((w) => w.values?.change?.kind === 'onTwoSentences')?.values.change.n,
    ).toBe(1);
  });

  it('makes a top tier above the sentences a value of each where it has their times', () => {
    let t = tableOf(['two-tops.eaf']);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    t = setRow(t, key('utt'), { becomes: BECOMES.SENTENCES });
    const top = rowsOf(t).find((r) => r.label === 'AvisSam');
    expect([top.choices, top.becomes]).toEqual([
      [BECOMES.ON_SENTENCE, BECOMES.OUT],
      BECOMES.ON_SENTENCE,
    ]);
    const doc = documentIn(t, 'two-tops.eaf');
    // RoySam names no speaker, so it is not a sentence tier by default.
    expect(doc.sentences.map((x) => x.fields.AvisSam ?? null)).toEqual(['1', '2']);
  });

  it('offers a top tier set to Sentences on the times of another its value again', () => {
    let t = tableOf(['parallel.eaf']);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    expect(rowsOf(t).find((r) => r.label === 'text1').becomes).toBe(BECOMES.ON_SENTENCE);
    t = setRow(t, key('text1'), { becomes: BECOMES.SENTENCES });
    expect(rowsOf(t).find((r) => r.label === 'text1').choices).toContain(BECOMES.ON_SENTENCE);
    expect(rowsOf(t).find((r) => r.label === 'text0').becomes).toBe(BECOMES.SENTENCES);
  });

  it('leaves out a tier whose parent the file lacks, saying so, and counts its values', () => {
    const text = FILES['plain.eaf'].replace(
      'TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx"',
      'TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="gone"',
    );
    const t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [readEaf(text, 'o.eaf')]);
    const ft = rowsOf(t).find((r) => r.label === 'ft');
    expect([ft.choices, ft.why]).toEqual([[BECOMES.OUT], LEFT_OUT.NO_PARENT]);
  });
});
