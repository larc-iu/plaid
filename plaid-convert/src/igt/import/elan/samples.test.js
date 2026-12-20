import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { addFiles, rowsOf, startTable } from './table.js';
import {
  batchOpening,
  foldedOut,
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

  it('takes a row’s example from a set where it holds a value, never “empty” for one empty in the largest set only (RP32 M2)', () => {
    const empty = `<TIER TIER_ID="mr" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('m1', 'a1', '')}${ref('m2', 'a2', '')}</TIER>`;
    const filled = `<TIER TIER_ID="mr" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('m2', 'a2', 'mouth')}</TIER>`;
    const t = tableOf([
      ['a.eaf', eaf(empty + ft)],
      ['b.eaf', eaf(empty + ft)],
      ['c.eaf', eaf(filled + nt)],
    ]);
    const mr = rowSamples(t)[keyOf(t, 'mr')];
    expect(mr.files).toEqual(['a.eaf', 'b.eaf', 'c.eaf']);
    expect(mr.file).toBe('c.eaf');
    expect(mr.stretch).not.toBeNull();
    expect(
      Object.values(mr.stretch.tiers)
        .flat()
        .map((x) => x.value),
    ).toContain('mouth');
  });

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

  it('marks an example from another file than its top tier’s, and no other', () => {
    const t = batch();
    const samples = rowSamples(t);
    // nt is in c.eaf alone while tx is shown from a.eaf.
    expect(samples[keyOf(t, 'nt')].elsewhere).toBe(true);
    for (const label of ['tx', 'wd', 'ft']) expect(samples[keyOf(t, label)].elsewhere).toBe(false);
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
    becomes: preset,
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

  it('of one name say their top tier’s type, and only those (RP12 F9)', () => {
    const typed = (key, label, typeRef) => ({ ...r(key), label, row: { typeRef } });
    const s = overviewSections([
      typed('a', 'ev', 'txt'),
      typed('b', 'ev', 'default'),
      typed('c', 'id', 'x'),
    ]);
    expect(s.map((x) => [x.label, x.type ?? null])).toEqual([
      ['ev', 'txt'],
      ['ev', 'default'],
      ['id', null],
    ]);
  });

  it('put the rows not chosen when the screen opened first in their section, each part in tree order', () => {
    const rows = [r('tx', null, 'sentences'), r('wd', 'tx', 'words'), r('ft', 'tx'), r('nt', 'tx')];
    const s = overviewSections(rows, () => [], new Set(['ft', 'nt']));
    expect(s[0].rows.map((y) => y.key)).toEqual(['ft', 'nt', 'tx', 'wd']);
  });

  it('are all open at first with 25 rows or fewer, else only the one in the most files and of the most rows, if 25 or fewer', () => {
    const section = (key, n) => ({ key, label: key, rows: Array.from({ length: n }, (_, i) => i) });
    const files = { a: 3, b: 12, c: 12 };
    expect(openAtFirst([section('a', 10), section('b', 15)], (k) => files[k])).toEqual(
      new Set(['a', 'b']),
    );
    // 26 rows: b is in the most files, and before c on the tie.
    expect(
      openAtFirst([section('a', 10), section('b', 8), section('c', 8)], (k) => files[k]),
    ).toEqual(new Set(['b']));
    // Of two in as many files, the one of more rows, not one tier alone.
    expect(
      openAtFirst([section('a', 10), section('b', 1), section('c', 15)], (k) => files[k]),
    ).toEqual(new Set(['c']));
    // One section of 150 rows, when it is all there is, is open (RP10 F8).
    expect(openAtFirst([section('a', 150)], () => 1)).toEqual(new Set(['a']));
    expect(openAtFirst([section('a', 150), section('b', 1)], () => 1)).toEqual(new Set());
    expect(OVERVIEW_OPEN_ROWS).toBe(25);
  });
});

describe('a FLEx-shaped file, its words on time slots with no time', () => {
  // segnum: numbered phrases with times, gls their translation. word divides
  // each phrase in time, the slots between its ends unaligned, as FLEx
  // writes them, the first word blank. morph divides the words, gl glosses
  // the morphs, pos and an empty note hang from the words.
  const flex = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="u1"/><TIME_SLOT TIME_SLOT_ID="u2"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1500"/><TIME_SLOT TIME_SLOT_ID="u3"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="3000"/></TIME_ORDER>
<TIER TIER_ID="segnum" LINGUISTIC_TYPE_REF="phrase">${timed('p1', 't1', 't2', '1')}${timed('p2', 't2', 't3', '2')}</TIER>
<TIER TIER_ID="gls" LINGUISTIC_TYPE_REF="item" PARENT_REF="segnum">${ref('g1', 'p1', 'we eat rice')}${ref('g2', 'p2', 'it is good')}</TIER>
<TIER TIER_ID="word" LINGUISTIC_TYPE_REF="word" PARENT_REF="segnum">${timed('w1', 't1', 'u1', '')}${timed('w2', 'u1', 'u2', 'kami')}${timed('w3', 'u2', 't2', 'mangan')}${timed('w4', 't2', 'u3', 'enak')}${timed('w5', 'u3', 't3', 'nya')}</TIER>
<TIER TIER_ID="morph" LINGUISTIC_TYPE_REF="morph" PARENT_REF="word">${ref('m2', 'w2', 'kami')}${ref('m3', 'w3', 'mang')}${ref('m3b', 'w3', '-an', 'm3')}${ref('m4', 'w4', 'enak')}${ref('m5', 'w5', 'nya')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="item" PARENT_REF="morph">${ref('x2', 'm2', '1PL')}${ref('x3', 'm3', 'eat')}${ref('x3b', 'm3b', 'NMLZ')}${ref('x4', 'm4', 'good')}${ref('x5', 'm5', '3SG')}</TIER>
<TIER TIER_ID="pos" LINGUISTIC_TYPE_REF="item" PARENT_REF="word">${ref('q2', 'w2', 'pro')}${ref('q3', 'w3', 'v')}</TIER>
<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="item" PARENT_REF="word"></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="phrase" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="item" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="word" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="morph" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
  const shown = (sample) =>
    sample.tiers
      .flatMap((id) => sample.stretch?.tiers[id] ?? [])
      .filter((a) => a.value.trim())
      .map((a) => a.value);

  it('shows an example for the words and every tier under them, at the opening', () => {
    const t = tableOf([['k.eaf', flex]]);
    const samples = rowSamples(t);
    const of = (label) => shown(samples[keyOf(t, label)]);
    expect(of('gls')).toEqual(['we eat rice']);
    expect(of('word')).toEqual(['kami', 'mangan']);
    expect(of('morph')).toEqual(['kami', 'mang', '-an']);
    expect(of('gl')).toEqual(['1PL', 'eat', 'NMLZ']);
    expect(of('pos')).toEqual(['pro', 'v']);
    // The words' place in the phrase, by the times ELAN gives their slots.
    const words = samples[keyOf(t, 'word')].stretch.tiers.word;
    expect(words.map((a) => [a.from, a.to])).toEqual([
      [0, 1 / 3],
      [1 / 3, 2 / 3],
      [2 / 3, 1],
    ]);
  });

  it('shows "no annotations" only for a tier with no text in any file', () => {
    const t = tableOf([['k.eaf', flex]]);
    const samples = rowSamples(t);
    const empty = rowsOf(t)
      .filter((r) => samples[r.key] && !shown(samples[r.key]).length)
      .map((r) => r.label);
    expect(empty).toEqual(['note']);
    // Every tier with one annotation with text has an example.
    for (const r of rowsOf(t)) {
      const withText = r.row.tierIds.some((id) =>
        readEaf(flex, 'k.eaf')
          .tiers.find((x) => x.id === id)
          ?.annotations.some((a) => String(a.value).trim()),
      );
      if (withText) expect(shown(samples[r.key]).length, r.label).toBeGreaterThan(0);
    }
  });

  it('shows an annotation no sentence holds alone, never "no annotations"', () => {
    // A word on slots with no time anywhere: no stretch can hold it.
    const lost = flex
      .replace('TIME_VALUE="0"', '')
      .replace('TIME_VALUE="1500"', '')
      .replace('TIME_VALUE="3000"', '');
    const t = tableOf([['k.eaf', lost]]);
    const samples = rowSamples(t);
    expect(shown(samples[keyOf(t, 'pos')]).length).toBeGreaterThan(0);
    expect(shown(samples[keyOf(t, 'gl')]).length).toBeGreaterThan(0);
  });
});

describe('the "left out" fold', () => {
  const r = (key, preset, becomes, parentKey = null) => ({
    key,
    label: key,
    parentKey,
    preset,
    becomes,
  });

  it('holds only a row left out by the rules and still so, with no problem', () => {
    expect(foldedOut(r('a', 'out', 'out'))).toBe(true);
    // Set to something else by a person: in place.
    expect(foldedOut(r('a', 'out', 'sentences'))).toBe(false);
    // A problem to fix: in place.
    expect(foldedOut(r('a', 'out', 'out'), ['“a” holds no text.'])).toBe(false);
    expect(foldedOut(r('a', 'onSentence', 'onSentence'))).toBe(false);
    // Above the sentences: at the head of its tree.
    expect(foldedOut({ ...r('a', 'out', 'out'), why: 'above' })).toBe(false);
  });

  it('gives a section to a top row a person set, though the rules leave it out', () => {
    const rows = [
      r('tx', 'sentences', 'sentences'),
      r('code', 'out', 'sentences'),
      r('id', 'out', 'out'),
    ];
    expect(overviewSections(rows).map((x) => x.key)).toEqual(['tx', 'code']);
    expect(overviewSections(rows, (k) => (k === 'id' ? ['x'] : [])).map((x) => x.key)).toEqual([
      'tx',
      'code',
      'id',
    ]);
  });
});
