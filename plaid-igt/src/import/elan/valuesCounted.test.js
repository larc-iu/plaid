// Every value of a tier kept as a field is imported or counted (RP16 H3).
// Over the real sets, .eaf files and TextGrids: each file alone, its
// sentences on its top tier with
// the most tiers under it, and every other tier kept where its place allows
// (the words, the morphemes, else a value on each sentence, word or
// morpheme, each its own field). Per tier kept as a field, the values in the
// documents' fields and the values said as not imported (left out, on two
// sentences, astray, or under an empty sentence) add up to the values in the
// file. Of a field with values joined
// (several under one annotation), each such place holds two or more.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, haveFixture } from '../../test/fixturesDir.js';
import { readEaf } from '../../../../plaid-convert/src/igt/import/elan/readEaf.js';
import { readTextGridFile } from '../../../../plaid-convert/src/igt/import/elan/readTextGrid.js';
import {
  addFiles,
  BECOMES as B,
  rowsOf,
  setRow,
  startTable,
  tableSession,
} from '../../../../plaid-convert/src/igt/import/elan/table.js';
import {
  sessionBuild,
  sessionProblems,
} from '../../../../plaid-convert/src/igt/import/elan/session.js';

const SETS = ['realdata/doreco-eaf', 'realdata/raw/doreco-more', 'realdata/github-eaf'];
const LIMIT = Number(process.env.VALUES_COUNTED_FILES ?? 400);
const media = { byFile: new Map(), tracks: new Map() };
const KEEP = [B.WORDS, B.MORPHEMES, B.ON_SENTENCE, B.ON_WORD, B.ON_MORPHEME];
const FIELD = new Set([B.ON_SENTENCE, B.ON_WORD, B.ON_MORPHEME]);

const eafsUnder = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(eaf|textgrid)$/i.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
};

const filled = (tier) => tier.annotations.filter((a) => String(a.value ?? '').trim()).length;

// The table of one file, kept as much as its places allow.
function keptAll(parsed) {
  let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [parsed]);
  const rows = rowsOf(t);
  const under = (key) => rows.filter((r) => r.parentKey === key).length;
  const top = rows
    .filter((r) => !r.parentKey && r.choices.includes(B.SENTENCES))
    .sort((a, b) => under(b.key) - under(a.key))[0];
  if (!top) return null;
  t = setRow(t, top.key, { becomes: B.SENTENCES });
  // A TextGrid states no tree: its words and morphemes by DoReCo's names
  // (a test may go by names), then each other tier the deepest value its
  // times offer.
  if (parsed.textGrid) {
    for (const [re, becomes] of [
      [/^wd(@|$)/, B.WORDS],
      [/^mb(@|$)/, B.MORPHEMES],
    ]) {
      for (const { key } of rowsOf(t)) {
        const r = rowsOf(t).find((x) => x.key === key);
        if (re.test(r.label) && r.becomes == null && r.choices.includes(becomes))
          t = setRow(t, key, { becomes });
      }
    }
    for (const { key } of rowsOf(t)) {
      const r = rowsOf(t).find((x) => x.key === key);
      if (r.becomes != null) continue;
      const becomes =
        [B.ON_MORPHEME, B.ON_WORD, B.ON_SENTENCE].find((c) => r.choices.includes(c)) ?? B.OUT;
      t = setRow(t, key, FIELD.has(becomes) ? { becomes, name: `f:${key}` } : { becomes });
    }
  }
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;
    for (const { key } of rowsOf(t)) {
      // Each row as the settings before it leave it.
      const r = rowsOf(t).find((x) => x.key === key);
      if (r.becomes != null) continue;
      const becomes = KEEP.find((c) => r.choices.includes(c)) ?? B.OUT;
      t = setRow(t, r.key, FIELD.has(becomes) ? { becomes, name: `f:${r.key}` } : { becomes });
      changed = true;
    }
    if (!changed) break;
  }
  // Each field its own name, so no two meet in one field.
  for (const r of rowsOf(t)) {
    if (FIELD.has(r.becomes)) t = setRow(t, r.key, { becomes: r.becomes, name: `f:${r.key}` });
  }
  return t;
}

// The documents' values of each field, as non-empty entries.
function entriesOf(doc) {
  const n = new Map();
  const add = (fields) => {
    for (const [k, v] of Object.entries(fields ?? {})) {
      if (String(v ?? '').trim()) n.set(k, (n.get(k) ?? 0) + 1);
    }
  };
  for (const s of doc.sentences) add(s.fields);
  for (const w of doc.words) {
    add(w.fields);
    for (const m of w.morphemes ?? []) add(m.fields);
  }
  return n;
}

const countedOf = (doc, kinds, label) =>
  doc.warnings
    .filter((w) => kinds.includes(w.values?.change?.kind) && w.values.change.names?.includes(label))
    .reduce((n, w) => n + (w.values.change.n ?? 0), 0);

const files = SETS.flatMap((s) => (haveFixture(fixture(s)) ? eafsUnder(fixture(s)) : [])).slice(
  0,
  LIMIT,
);

describe.skipIf(!files.length)('every value of a field tier', () => {
  it('is imported or counted, over the real sets', async () => {
    const gaps = [];
    let tiersChecked = 0;
    let refused = 0;
    for (const path of files) {
      let parsed;
      try {
        const name = path.split('/').pop();
        parsed = /\.textgrid$/i.test(name)
          ? await readTextGridFile(new File([readFileSync(path)], name))
          : readEaf(readFileSync(path, 'utf8'), name);
      } catch {
        continue;
      }
      const t = keptAll(parsed);
      if (!t) continue;
      let build;
      try {
        build = sessionBuild(tableSession(t), { media });
      } catch {
        refused += 1;
        continue;
      }
      const doc = build?.documents?.[0];
      if (!doc) {
        if (process.env.VALUES_COUNTED_WHY)
          process.stderr.write(
            `refused ${path.split('/').pop()}: ${JSON.stringify(sessionProblems(tableSession(t)).map((p) => p.message))}\n`,
          );
        refused += 1;
        continue;
      }
      const entries = entriesOf(doc);
      const blank = new Set(
        parsed.tiers.flatMap((x) =>
          x.annotations.filter((a) => !String(a.value ?? '').trim()).map((a) => a.id),
        ),
      );
      for (const r of rowsOf(t)) {
        if (!FIELD.has(r.becomes)) continue;
        const tiers = parsed.tiers.filter((x) =>
          r.row.refs.some((ref) => ref.endsWith(`\u0000${x.id}`)),
        );
        const inFile = tiers.reduce((n, x) => n + filled(x), 0);
        if (!inFile) continue;
        tiersChecked += 1;
        const got = entries.get(r.name) ?? 0;
        // Said by tier: left out, on two sentences, or astray in the file.
        // Under an empty sentence: said by the sentence tier, so counted here
        // by the annotation each refers to.
        const under = doc.warnings.some((w) => w.values?.change?.kind === 'underEmpty')
          ? tiers.reduce(
              (n, x) =>
                n +
                x.annotations.filter(
                  (a) => String(a.value ?? '').trim() && a.ref && blank.has(a.ref),
                ).length,
              0,
            )
          : 0;
        // A tier of the row its setting by times does not fit, left out
        // (table.js timesPlan) and counted by its own name.
        const ids = new Set(tiers.map((x) => x.id));
        const byTimes = (build.stats.skipped ?? [])
          .filter((x) => x.tiers.length === 1 && ids.has(x.tiers[0]) && x.label === x.tiers[0])
          .reduce((n, x) => n + x.values, 0);
        const counted =
          countedOf(doc, ['leftOut', 'onTwoSentences', 'strayAnnotations', 'notHeld'], r.label) +
          under +
          byTimes;
        const joined = countedOf(doc, ['severalJoined'], r.label);
        // A place of values joined holds two or more of them and is one
        // value imported, counted once as joined: the file holds at least
        // imported + counted + joined values, exactly so only where every
        // such place joins two. Hence "<=" there.
        const ok = joined ? got + counted + joined <= inFile : got + counted === inFile;
        if (!ok)
          gaps.push(
            `${path.split('/').pop()} ${r.label}: ${inFile} in the file, ${got} imported, ${counted} counted`,
          );
      }
    }
    process.stderr.write(
      `values counted: ${tiersChecked} field tiers of ${files.length} files (${files.filter((f) => /\.textgrid$/i.test(f)).length} TextGrids), ${refused} built nothing\n`,
    );
    expect(tiersChecked).toBeGreaterThan(0);
    expect(gaps).toEqual([]);
  }, 600_000);
});
