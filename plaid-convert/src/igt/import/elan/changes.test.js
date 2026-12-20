import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { addFiles, BECOMES, BY, rowsOf, setRow, startTable, tableSession } from './table.js';
import { sessionBuild } from './session.js';
import { matchMediaFiles } from './buildDocuments.js';
import { buildChanges, CHANGE, change, changesOf } from './changes.js';
import { message } from '../../../messages.js';

const timed = (id, s1, s2, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const ref = (id, of, v) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;

// Two sentences, the second empty, a translation of the first, an annotator
// on the sentences and a recording named.
const eaf = (name) => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///${name}.wav" MIME_TYPE="audio/x-wav"/></HEADER>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt" ANNOTATOR="KM">${timed('a1', 't1', 't2', 'hola amigos')}${timed('a2', 't2', 't3', '')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 'a1', 'hello friends')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

// The files' table with each top tier `tx` set to Sentences.
const picked = (files) => {
  let t = addFiles(startTable(), files);
  for (const r of rowsOf(t)) {
    if (!r.parentKey && r.label === 'tx') {
      t = setRow(t, r.key, { becomes: BECOMES.SENTENCES }, { by: BY.ASSISTANT });
    }
  }
  return t;
};

describe('the changes of an import', () => {
  it('counts the values of a second tier of an id another tier has as left out', () => {
    const twice = eaf('a').replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      `<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f9', 'a1', 'hi')}</TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"`,
    );
    const files = [readEaf(twice, 'a.eaf')];
    expect(files[0].duplicateTiers).toEqual([{ id: 'ft', values: 1 }]);
    const t = picked(files);
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    const out = buildChanges(build).find((c) => c.kind === CHANGE.LEFT_OUT);
    expect(out).toMatchObject({ n: 1, items: [{ names: ['ft'], files: ['a.eaf'] }] });
  });

  it('counts an annotation naming a time slot the file does not have', () => {
    const missing = eaf('a').replace(
      'TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"',
      'TIME_SLOT_REF1="t9" TIME_SLOT_REF2="t3"',
    );
    const files = [readEaf(missing, 'a.eaf')];
    const t = picked(files);
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    const bad = buildChanges(build).find((c) => c.kind === CHANGE.BAD_TIMES);
    expect(bad).toMatchObject({ n: 1, items: [{ files: ['a.eaf'] }] });
  });

  it('counts a sentence time that ends where it starts under its kind, with its file, and counts only the times kept', () => {
    const zero = eaf('a')
      .replace(
        '<TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/>',
        '<TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1000"/>',
      )
      .replace(
        '<ANNOTATION_VALUE></ANNOTATION_VALUE>',
        '<ANNOTATION_VALUE>otra</ANNOTATION_VALUE>',
      );
    const files = [readEaf(zero, 'a.eaf')];
    const t = picked(files);
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    const bad = buildChanges(build).find((c) => c.kind === CHANGE.BAD_TIMES);
    expect(bad).toMatchObject({ n: 1, items: [{ n: 1, files: ['a.eaf'] }] });
    expect(build.stats.alignments).toBe(1);
    expect(build.documents[0].alignments).toHaveLength(1);
  });

  it('says the sentences that are only a mark, such as a pause, as a note', () => {
    const paused = eaf('a')
      .replace("timed('a2'", '')
      .replace(
        '<ANNOTATION_VALUE></ANNOTATION_VALUE>',
        '<ANNOTATION_VALUE>&lt;p:&gt;</ANNOTATION_VALUE>',
      );
    const files = [readEaf(paused, 'a.eaf')];
    const t = picked(files);
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    const marks = buildChanges(build).find((c) => c.kind === CHANGE.MARKS_ONLY);
    expect(marks).toMatchObject({ note: true, n: 1, items: [{ names: ['tx'], n: 1 }] });
    expect(build.documents[0].body).toContain('<p:>');
  });

  it('says each kind once, summed over the files, the notes last', () => {
    const files = ['a', 'b', 'c'].map((n) => readEaf(eaf(n), `${n}.eaf`));
    const t = picked(files);
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    const changes = buildChanges(build);
    expect(changes.map((c) => c.kind)).toEqual([
      CHANGE.EMPTY_ANNOTATIONS,
      CHANGE.ANNOTATORS,
      CHANGE.NO_RECORDING,
    ]);
    const [empty, annotators, recording] = changes;
    expect(empty).toMatchObject({
      note: false,
      n: 3,
      items: [{ names: ['tx'], n: 3, files: ['a.eaf', 'b.eaf', 'c.eaf'] }],
    });
    expect(annotators).toMatchObject({ n: null, items: [{ names: ['KM'] }] });
    expect(recording).toMatchObject({
      note: true,
      n: 3,
      items: [{ files: ['a.eaf', 'b.eaf', 'c.eaf'] }],
    });
  });

  it('counts a change said once for each file, its message with no count, in every file', () => {
    // RP12 F12: "1 file: placeholder times not imported" named five files.
    const files = ['a', 'b', 'c'].map((n) => ({
      ...readEaf(eaf(n), `${n}.eaf`),
      placeholderTimes: true,
    }));
    const build = sessionBuild(tableSession(picked(files)), {
      media: matchMediaFiles(files, []),
    });
    const times = buildChanges(build).find((c) => c.kind === CHANGE.PLACEHOLDER_TIMES);
    expect(times).toMatchObject({ n: 3, items: [{ n: 3, files: ['a.eaf', 'b.eaf', 'c.eaf'] }] });
  });

  it('counts the text of a tier in time inside the sentences, left out, among the values left out', () => {
    // RP12 F2, and the owner's ruling of 2026-12-20: no setting keeps such a
    // tier's times alone.
    const xml = eaf('a')
      .replace(
        '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
        '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="incl" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      )
      .replace(
        '<TIER TIER_ID="ft"',
        `<TIER TIER_ID="voice" LINGUISTIC_TYPE_REF="incl" PARENT_REF="tx">${timed('v1', 't1', 't2', 'creaky')}</TIER>\n<TIER TIER_ID="ft"`,
      );
    const files = [readEaf(xml, 'a.eaf')];
    let t = picked(files);
    const voice = rowsOf(t).find((r) => r.label === 'voice');
    expect(voice.choices).not.toContain('times');
    t = setRow(t, voice.key, { becomes: BECOMES.OUT });
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    const out = buildChanges(build).find((c) => c.kind === CHANGE.LEFT_OUT);
    expect(out.items).toContainEqual({ names: ['voice'], n: 1, files: ['a.eaf'] });
  });

  it('counts the id on the times of an empty sentence as in no sentence', () => {
    // Review item 3: `ref` set On every sentence, its value on the empty
    // second sentence goes nowhere.
    const xml = eaf('a').replace(
      '<TIER TIER_ID="ft"',
      `<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="utt">${timed('r1', 't1', 't2', '001')}${timed('r2', 't2', 't3', '002')}</TIER>\n<TIER TIER_ID="ft"`,
    );
    const files = [readEaf(xml, 'a.eaf')];
    let t = picked(files);
    const ref = rowsOf(t).find((r) => r.label === 'ref');
    expect(ref.choices).toContain(BECOMES.ON_SENTENCE);
    t = setRow(t, ref.key, { becomes: BECOMES.ON_SENTENCE });
    const build = sessionBuild(tableSession(t), { media: matchMediaFiles(files, []) });
    // An empty annotation is no sentence (placeAmong): the id on its times
    // is in none, and said so.
    const none = buildChanges(build).find((c) => c.kind === CHANGE.NOT_HELD);
    expect(none).toMatchObject({ n: 1 });
  });

  it('sums a kind over its tiers, and keeps a warning with no kind as it is', () => {
    const joined = (tier, n) =>
      change(message('{tier} joined in {n} places', { tier, n }), CHANGE.SEVERAL_JOINED, {
        n,
        names: [tier],
      });
    const changes = changesOf([
      { text: joined('gl', 2), documents: ['a'] },
      { text: joined('ps', 1), documents: ['a'] },
      { text: joined('gl', 3), documents: ['b'] },
      { text: 'Something else.', documents: ['a'] },
      { text: 'Something else.', documents: ['b'] },
    ]);
    expect(changes).toEqual([
      {
        kind: CHANGE.SEVERAL_JOINED,
        note: false,
        n: 6,
        items: [
          { names: ['gl'], n: 5, files: ['a', 'b'] },
          { names: ['ps'], n: 1, files: ['a'] },
        ],
      },
      { kind: null, note: false, n: null, items: [], text: 'Something else.' },
    ]);
  });
});
