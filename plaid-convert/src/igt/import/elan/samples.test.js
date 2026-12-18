import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { addFiles, rowsOf, startTable } from './table.js';
import {
  batchOpening,
  openAtFirst,
  overviewSections,
  OVERVIEW_OPEN_ROWS,
  rowSamples,
} from './samples.js';

const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const timed = (id, s1, s2, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;

// Two sentences, the first of one word, the second of three, words under
// them, and `extra` tiers.
const eaf = (extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'ya')}${timed('a2', 't2', 't3', 'los perros ladran')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w0', 'a1', 'ya')}${ref('w1', 'a2', 'los')}${ref('w2', 'a2', 'perros', 'w1')}${ref('w3', 'a2', 'ladran', 'w2')}</TIER>
${extra}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

const tableOf = (files) =>
  addFiles(
    startTable({ schema: { skipEmptyTiers: true } }),
    files.map(([name, text]) => readEaf(text, name)),
  );
const keyOf = (t, label) => rowsOf(t).find((r) => r.label === label).key;

describe('every tier of a batch', () => {
  // A translation only on the second sentence, and in c.eaf alone a note.
  const ft = `<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f2', 'a2', 'the dogs bark')}</TIER>`;
  const nt = `<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('n1', 'a1', 'a note')}</TIER>`;
  const batch = () =>
    tableOf([
      ['a.eaf', eaf(ft)],
      ['b.eaf', eaf(ft)],
      ['c.eaf', eaf(ft + nt)],
    ]);

  it('shows every row of a set of files at the set’s one opening stretch, so rows line up', () => {
    const t = batch();
    const samples = rowSamples(t);
    const tx = samples[keyOf(t, 'tx')];
    expect(tx).toMatchObject({ files: ['a.eaf', 'b.eaf', 'c.eaf'], total: 3, file: 'a.eaf' });
    // The opening is the second sentence, and the sentence, its words and
    // its translation are all shown there, in the same file.
    for (const label of ['tx', 'wd', 'ft']) {
      const s = samples[keyOf(t, label)];
      expect(s.file).toBe('a.eaf');
      expect(s.sentence.value).toBe('los perros ladran');
    }
    const f = samples[keyOf(t, 'ft')];
    expect(f.tiers.flatMap((id) => f.stretch.tiers[id] ?? []).map((a) => a.value)).toEqual([
      'the dogs bark',
    ]);
  });

  it('takes a row with nothing at the opening from its first annotation in that set', () => {
    const t = batch();
    // The note is in c.eaf alone, its own set, on the first sentence only.
    const n = rowSamples(t)[keyOf(t, 'nt')];
    expect(n).toMatchObject({ files: ['c.eaf'], total: 3, file: 'c.eaf', index: 0 });
    expect(n.sentence.value).toBe('ya');
    expect(n.tiers.flatMap((id) => n.stretch.tiers[id] ?? []).map((a) => a.value)).toEqual([
      'a note',
    ]);
  });

  it('takes a row from the largest set that has it, never a later file of another set', () => {
    // The translation is in b.eaf and c.eaf, c.eaf with a note too, so b.eaf
    // and a.eaf are not one set. b.eaf's set is larger (a.eaf and b.eaf
    // differ, so take two b-like files against one c).
    const t = tableOf([
      ['a.eaf', eaf(nt)],
      ['b.eaf', eaf(ft)],
      ['d.eaf', eaf(ft)],
      ['c.eaf', eaf(ft + nt)],
    ]);
    const f = rowSamples(t)[keyOf(t, 'ft')];
    expect(f.files).toEqual(['b.eaf', 'd.eaf', 'c.eaf']);
    expect(f.file).toBe('b.eaf');
  });

  it('opens on the opening sentence of the largest set’s first file', () => {
    const t = batch();
    expect(batchOpening(t)).toMatchObject({ file: 'a.eaf' });
    expect(batchOpening(t).sentence.value).toBe('los perros ladran');
    expect(batchOpening(tableOf([]))).toBeNull();
  });
});

describe('a file whose every tier starts with pauses', () => {
  // Four sentences: two pauses, one of five words, one of four. The words
  // and the translation start with the pauses too. Of the notes, nt has
  // text on a pause and the third sentence, nb on a pause and the last, and
  // the mark on a pause only.
  const words = (s, list) =>
    list.map((w, i) => ref(`${s}w${i}`, s, w, i ? `${s}w${i - 1}` : null)).join('');
  // A pause mark, as the XML writes it.
  const P = '&lt;p:&gt;';
  const SENT = [
    ['s1', P],
    ['s2', P],
    ['s3', 'the big dog barks loud'],
    ['s4', 'ok well so then'],
  ];
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${[0, 1, 2, 3, 4].map((i) => `<TIME_SLOT TIME_SLOT_ID="t${i}" TIME_VALUE="${i * 1000}"/>`).join('')}</TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${SENT.map(([id, v], i) => timed(id, `t${i}`, `t${i + 1}`, v)).join('')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${SENT.map(([id, v]) => words(id, v.split(' '))).join('')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 's1', P)}${ref('f2', 's2', P)}${ref('f3', 's3', 'the big dog barks loudly')}${ref('f4', 's4', 'ok well so then')}</TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('n1', 's1', P)}${ref('n3', 's3', 'a note')}</TIER>
<TIER TIER_ID="nb" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('b1', 's1', P)}${ref('b4', 's4', 'a later note')}</TIER>
<TIER TIER_ID="mk" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('k2', 's2', P)}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
  const t = tableOf([['p.eaf', text]]);
  const samples = rowSamples(t);
  const sentenceOf = (label) => samples[keyOf(t, label)].sentence?.value;

  it('shows the sentence, its words and its translation at the opening, never a pause', () => {
    expect(batchOpening(t).sentence.value).toBe('the big dog barks loud');
    for (const label of ['tx', 'wd', 'ft', 'nt'])
      expect(sentenceOf(label)).toBe('the big dog barks loud');
  });

  it('takes a row with nothing at the opening from a sentence a file could open on, before a pause', () => {
    expect(sentenceOf('nb')).toBe('ok well so then');
  });

  it('shows a pause only for a row with nothing else', () => {
    expect(sentenceOf('mk')).toBe('<p:>');
  });
});

describe('the Overview’s sections', () => {
  // r(key, parent, preset): a row as rowsOf gives it, as far as sections go.
  const r = (key, parentKey = null, preset = 'onSentence') => ({
    key,
    label: key,
    parentKey,
    preset,
  });

  it('are one for each top tier with every row under it, without the rows left out', () => {
    const rows = [
      r('tx', null, 'sentences'),
      r('wd', 'tx', 'words'),
      r('mb', 'wd', 'morphemes'),
      r('ft', 'tx'),
      r('id', null, 'out'),
      r('ref', null, 'sentences'),
      r('nt', 'ref', 'out'),
      r('gl', 'ref'),
    ];
    const s = overviewSections(rows);
    expect(s.map((x) => [x.label, x.rows.map((y) => y.key)])).toEqual([
      ['tx', ['tx', 'wd', 'mb', 'ft']],
      ['ref', ['ref', 'gl']],
    ]);
  });

  it('are all open at first with 25 rows or fewer, else only the one in the most files', () => {
    const section = (key, n) => ({ key, label: key, rows: Array.from({ length: n }, (_, i) => i) });
    const files = { a: 3, b: 12, c: 12 };
    expect(openAtFirst([section('a', 10), section('b', 15)], (k) => files[k])).toEqual(
      new Set(['a', 'b']),
    );
    // 26 rows: b is in the most files, and before c on the tie.
    expect(
      openAtFirst([section('a', 10), section('b', 8), section('c', 8)], (k) => files[k]),
    ).toEqual(new Set(['b']));
    expect(OVERVIEW_OPEN_ROWS).toBe(25);
  });
});
