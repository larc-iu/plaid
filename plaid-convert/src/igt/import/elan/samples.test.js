import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { addFiles, rowsOf, startTable } from './table.js';
import { batchOpening, rowSamples } from './samples.js';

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

  it('gives each row its files and a stretch of the first file where it has an annotation', () => {
    const t = batch();
    const samples = rowSamples(t);
    const tx = samples[keyOf(t, 'tx')];
    expect(tx).toMatchObject({ files: ['a.eaf', 'b.eaf', 'c.eaf'], total: 3, file: 'a.eaf' });
    expect(tx.sentence.value).toBe('ya');
    // The translation's first annotation is in the second sentence.
    const f = samples[keyOf(t, 'ft')];
    expect(f.sentence.value).toBe('los perros ladran');
    expect(f.tiers.flatMap((id) => f.stretch.tiers[id] ?? []).map((a) => a.value)).toEqual([
      'the dogs bark',
    ]);
    // A tier of one file alone: that file, 1 of 3.
    const n = samples[keyOf(t, 'nt')];
    expect(n).toMatchObject({ files: ['c.eaf'], total: 3, file: 'c.eaf' });
    expect(n.tiers.flatMap((id) => n.stretch.tiers[id] ?? []).map((a) => a.value)).toEqual([
      'a note',
    ]);
  });

  it('opens on the opening sentence of the largest set’s first file', () => {
    const t = batch();
    expect(batchOpening(t)).toMatchObject({ file: 'a.eaf' });
    expect(batchOpening(t).sentence.value).toBe('los perros ladran');
    expect(batchOpening(tableOf([]))).toBeNull();
  });
});
