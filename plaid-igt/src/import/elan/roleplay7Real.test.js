// Role-play round 7 on the real DoReCo files the hunters used (RP26 H1 and
// H3, RP27 H2 and H3), in their click order. The files are not ours to check
// in: each suite skips, and says so, when ~/.plaid_fixtures lacks them.
// Only tier names and counts are asserted, never the files' text.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixture, haveFixture } from '../../test/fixturesDir.js';
import { readTextGrid } from '../../../../plaid-convert/src/igt/import/elan/readTextGrid.js';
import { readEaf } from '../../../../plaid-convert/src/igt/import/elan/readEaf.js';
import { sessionBuild } from '../../../../plaid-convert/src/igt/import/elan/session.js';
import {
  addFiles,
  BECOMES as B,
  leaveOutRest,
  rowsOf,
  setRow,
  startTable,
  tableSession,
} from '../../../../plaid-convert/src/igt/import/elan/table.js';

const SVAN = 'realdata/raw/doreco-more/svan1243/x/doreco_svan1243_core_v2.0';
const SVV30 = fixture(SVAN, 'doreco_svan1243_svv30_10.TextGrid');
const SVV33 = fixture(SVAN, 'doreco_svan1243_svv33_03.TextGrid');
const KAMAS = fixture(
  'realdata/raw/doreco-more/kama1351/x/doreco_kama1351_core_v2.0',
  'doreco_kama1351_PKZ_1964_SU0205.TextGrid',
);
const media = { byFile: new Map(), tracks: new Map() };

const read = (path) => readTextGrid(readFileSync(path, 'utf8'), path.split('/').pop());
const open = (paths) => {
  const files = paths.map(read);
  let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), files);
  const row = (label) => rowsOf(t).find((r) => r.label === label);
  const set = (label, becomes, name) => {
    t = setRow(t, row(label).key, name ? { becomes, name } : { becomes });
  };
  const build = () => sessionBuild(tableSession(t), { media }).documents;
  const stray = () => tableSession(t).timesStray ?? [];
  return { files, row, set, build, stray };
};
// The speaker of each sentence, by the alignment that starts where it does.
const speakerOf = (doc, s) => doc.alignments.find((a) => a.begin === s.begin)?.speaker;
const filled = (file, re) =>
  file.tiers
    .filter((x) => re.test(x.id))
    .flatMap((x) => x.annotations)
    .filter((a) => a.value?.trim()).length;

describe.skipIf(!haveFixture(SVV30) || !haveFixture(SVV33))(
  'svan: a comment of one speaker goes to that speaker’s sentences (RP26 H1, rule M)',
  () => {
    it('no comment lands on the other speaker’s long pause, and every one is in a sentence', () => {
      // RP26's walk: ref Sentences, com On every sentence, nothing else asked.
      const w = open([SVV30, SVV33]);
      w.set('ref', B.SENTENCES);
      expect(w.row('com').choices).toContain(B.ON_SENTENCE);
      w.set('com', B.ON_SENTENCE, 'Comment');
      expect(w.row('com').holders).toBeUndefined();
      const docs = w.build();
      for (const [i, doc] of docs.entries()) {
        const file = w.files[i];
        const commented = doc.sentences.filter((s) => s.fields?.Comment);
        // Each sentence holding a comment is of the speaker the comment tier
        // names, less its trailing hyphen ("com@LO-LS-" is LO-LS).
        const own = new Set(
          file.tiers
            .filter((x) => /^com@/.test(x.id) && x.annotations.some((a) => a.value?.trim()))
            .map((x) => x.id.slice(4).replace(/-$/, '')),
        );
        expect(commented.length).toBeGreaterThan(1);
        for (const s of commented) expect(own).toContain(speakerOf(doc, s));
      }
    });
  },
);

describe.skipIf(!haveFixture(SVV30))(
  'svan: tx set to Sentences swaps with ref (RP26 H3, rule E on timed tiers)',
  () => {
    it('the sentences do not double, ref is On every sentence as "ref", and back', () => {
      const w = open([SVV30]);
      w.set('ref', B.SENTENCES);
      const before = w.build()[0].sentences.length;
      w.set('tx', B.SENTENCES);
      expect(w.row('ref').becomes).toBe(B.ON_SENTENCE);
      expect(w.row('ref').name).toBe('ref');
      expect(w.row('tx').becomes).toBe(B.SENTENCES);
      expect(w.build()[0].sentences.length).toBe(before);
      w.set('ref', B.SENTENCES);
      expect(w.row('tx').becomes).toBe(B.ON_SENTENCE);
      expect(w.build()[0].sentences.length).toBe(before);
    });
  },
);

describe.skipIf(!haveFixture(KAMAS))('Kamas (RP27 H2 and H3)', () => {
  it('ref then tx set to Sentences swap, in both orders, never 1062 sentences', () => {
    for (const [first, second] of [
      ['ref', 'tx'],
      ['tx', 'ref'],
    ]) {
      const w = open([KAMAS]);
      const n = filled(w.files[0], new RegExp(`^${first}@`));
      w.set(first, B.SENTENCES);
      w.set(second, B.SENTENCES);
      expect(w.row(first).becomes).toBe(B.ON_SENTENCE);
      expect(w.row(first).name).toBe(first);
      const [doc] = w.build();
      expect(doc.sentences.length).toBe(n);
      // Every value of the swapped tier is on its sentence, and its row
      // names none as in no sentence, though the two speakers overlap.
      expect(doc.sentences.filter((x) => x.fields?.[first]).length).toBe(n);
      expect(w.stray().filter((x) => x.key === w.row(first).key)).toEqual([]);
    }
  });

  it('ft is not offered On the document, and a tier over sentences holds every value there, one a line (rule O)', () => {
    // RP27's walk, tx Sentences. Every ft value is on its own speaker's
    // sentence, none over two of them (placeAmong, rule A), so ft is not
    // offered On the document (rule C). mb-PKZ, whose values run over
    // sentences, is, and keeps every value, one a line.
    const w = open([KAMAS]);
    w.set('tx', B.SENTENCES);
    expect(w.row('ft').choices).not.toContain(B.ON_DOCUMENT);
    const label = 'mb-PKZ (mb-PKZ)';
    expect(w.row(label).choices).toContain(B.ON_DOCUMENT);
    w.set(label, B.ON_DOCUMENT, 'notes');
    const [doc] = w.build();
    const n = filled(w.files[0], /^mb-PKZ/);
    expect(n).toBeGreaterThan(1);
    expect(doc.metadata.notes.split('\n')).toHaveLength(n);
    const joined = doc.warnings.find((x) => x.values?.change?.kind === 'documentJoined');
    expect(joined.values.change.n).toBe(n);
  });
});

// Rule P (RP35 H1) on the four SSLC files together, Glosa_DH S1 and S2 the
// sentences and every other top tier On every sentence. A signer's sign
// inside the other signer's sentence is left out and counted. The batch
// builds: a sentence field empty in some files (Munrörelse S2 in two) is
// nothing to place there. Counts only.
const SSLC = 'realdata/github-eaf/robertostling__ud-swl';
const SSLC_FILES = [
  'SSLC01_003_UD.eaf',
  'SSLC01_104_UD.eaf',
  'SSLC01_162_UD.eaf',
  'SSLC01_320_UD_MG_161108.eaf',
].map((n) => fixture(SSLC, n));

describe.skipIf(!SSLC_FILES.every((p) => haveFixture(p)))('SSLC, four files, rule P', () => {
  it('builds, each sign inside the other signer’s sentence counted on its row', () => {
    const files = SSLC_FILES.map((p) => readEaf(readFileSync(p, 'utf8'), p.split('/').pop()));
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), files);
    for (const r of rowsOf(t).filter((x) => /^Glosa_DH S\d$/.test(x.label)))
      t = setRow(t, r.key, { becomes: B.SENTENCES });
    for (const r of rowsOf(t).filter((x) => !x.parentKey && x.becomes == null))
      if (r.choices.includes(B.ON_SENTENCE))
        t = setRow(t, r.key, { becomes: B.ON_SENTENCE, name: `f:${r.key}` });
    t = leaveOutRest(t);
    const docs = sessionBuild(tableSession(t), { media }).documents;
    expect(docs).toHaveLength(4);
    const notHeld = {};
    for (const d of docs)
      for (const w of d.warnings) {
        const c = w.values?.change;
        if (c?.kind === 'notHeld') for (const l of c.names) notHeld[l] = (notHeld[l] ?? 0) + c.n;
      }
    // 45, 43, 15 and 13 at b7225d6c5, file by file: 10 more, all in SSLC01_162.
    expect(notHeld).toEqual({
      'Glosa_NonDH S1': 47,
      'Glosa_NonDH S2': 46,
      'Glosa_DH_extra S1': 17,
      'Glosa_DH_extra S2': 16,
      'Moas kommentarer': 5,
    });
  });
});
