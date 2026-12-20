// The build from outcomes over the real sets, .eaf files and TextGrids, each
// file alone under the setup of valuesCounted.test.js (its sentences on its
// top tier with the most tiers under it, every other tier kept where its
// place allows), translated to one setting per tier name. Asserted: every
// annotation one outcome (outcomesOf throws otherwise) and every count of
// the documents a sum over the outcomes. Logged, never asserted: where the
// old build (sessionBuild) and the outcomes import a different number,
// per tier name. VALUES_COUNTED_SETS and VALUES_COUNTED_FILES as there,
// OUTCOMES_DIFF a file to write the differences to as tab-separated lines.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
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
import { sessionBuild } from '../../../../plaid-convert/src/igt/import/elan/session.js';
import { tierName } from '../../../../plaid-convert/src/igt/import/elan/settings.js';
import { buildFromOutcomes } from '../../../../plaid-convert/src/igt/import/elan/writeDocuments.js';
import { countsOf } from '../../../../plaid-convert/src/igt/import/elan/counts.js';
import { sumsOf } from '../../../../plaid-convert/test/elanOutcomes.js';

const SETS = (
  process.env.VALUES_COUNTED_SETS ??
  'realdata/doreco-eaf,realdata/raw/doreco-more,realdata/github-eaf'
).split(',');
const LIMIT = Number(process.env.VALUES_COUNTED_FILES ?? 400);
const media = { byFile: new Map(), tracks: new Map() };
const KEEP = [B.WORDS, B.MORPHEMES, B.ON_SENTENCE, B.ON_WORD, B.ON_MORPHEME];
const FIELD = new Set([B.ON_SENTENCE, B.ON_WORD, B.ON_MORPHEME, B.ON_DOCUMENT]);

const filesUnder = (dir) => {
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

// The table of one file, kept as much as its places allow: as
// valuesCounted.test.js keptAll.
function keptAll(parsed) {
  let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [parsed]);
  const set = (key, becomes) =>
    (t = setRow(t, key, FIELD.has(becomes) ? { becomes, name: `f:${key}` } : { becomes }));
  const rowOf = (key) => rowsOf(t).find((x) => x.key === key);
  const rows = rowsOf(t);
  const under = (key) => rows.filter((r) => r.parentKey === key).length;
  const top = rows
    .filter((r) => !r.parentKey && r.choices.includes(B.SENTENCES))
    .sort((a, b) => under(b.key) - under(a.key))[0];
  if (!top) return null;
  set(top.key, B.SENTENCES);
  if (parsed.textGrid) {
    for (const [re, becomes] of [
      [/^wd(@|$)/, B.WORDS],
      [/^mb(@|$)/, B.MORPHEMES],
    ]) {
      for (const { key } of rowsOf(t)) {
        const r = rowOf(key);
        if (re.test(r.label) && r.becomes == null && r.choices.includes(becomes)) set(key, becomes);
      }
    }
    for (const { key } of rowsOf(t)) {
      const r = rowOf(key);
      if (r.becomes != null) continue;
      set(
        key,
        [B.ON_MORPHEME, B.ON_WORD, B.ON_SENTENCE, B.ON_DOCUMENT].find((c) =>
          r.choices.includes(c),
        ) ?? B.OUT,
      );
    }
  }
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;
    for (const { key } of rowsOf(t)) {
      const r = rowOf(key);
      if (r.becomes != null) continue;
      set(
        key,
        KEEP.find((c) => r.choices.includes(c)) ??
          (r.choices.includes(B.ON_DOCUMENT) ? B.ON_DOCUMENT : B.OUT),
      );
      changed = true;
    }
    if (!changed) break;
  }
  for (const r of rowsOf(t)) if (FIELD.has(r.becomes)) set(r.key, r.becomes);
  return t;
}

// The table's settings by tier name: each row's setting on every name its
// tiers have, its field named after the name. A name two rows set
// differently keeps the first and is counted.
function byName(parsed, t) {
  const settings = new Map();
  const rowsOfName = new Map();
  let clashes = 0;
  for (const r of rowsOf(t)) {
    if (r.becomes == null) continue;
    for (const ref of r.row.refs ?? []) {
      const tier = parsed.tiers.find((x) => ref === `${parsed.fileName}\u0000${x.id}`);
      if (!tier) continue;
      const { name } = tierName(tier);
      rowsOfName.set(name, [...new Set([...(rowsOfName.get(name) ?? []), r])]);
      const s = FIELD.has(r.becomes)
        ? { becomes: r.becomes, field: `f:${name}` }
        : { becomes: r.becomes };
      if (!settings.has(name)) settings.set(name, s);
      else if (settings.get(name).becomes !== s.becomes) clashes += 1;
    }
  }
  return { settings, rowsOfName, clashes };
}

// The units holding a value of each field, by field name.
function entriesOf(doc) {
  const n = new Map();
  const add = (fields) => {
    for (const [k, v] of Object.entries(fields ?? {}))
      if (String(v ?? '').trim()) n.set(k, (n.get(k) ?? 0) + 1);
  };
  for (const s of doc.sentences) add(s.fields);
  for (const w of doc.words) {
    add(w.fields);
    for (const m of w.morphemes ?? []) add(m.fields);
  }
  for (const [k, v] of Object.entries(doc.metadata ?? {}))
    if (String(v ?? '').trim()) n.set(`doc:${k}`, String(v).split('\n').length);
  return n;
}

const files = SETS.flatMap((s) =>
  haveFixture(fixture(s)) ? filesUnder(fixture(s)).map((p) => ({ set: s, p })) : [],
).slice(0, LIMIT);

describe.skipIf(!files.length)('the build from outcomes over the real sets', () => {
  it('gives every annotation one outcome and every count as a sum over them', async () => {
    const breaches = [];
    const gaps = [];
    const diffs = [];
    let checked = 0;
    let annotations = 0;
    let clashes = 0;
    const reasons = {};
    for (const { set, p } of files) {
      const name = p.split('/').pop();
      const corpus = relative(fixture(set), p).split('/').slice(0, -1).join('/') || set;
      let parsed;
      try {
        parsed = /\.textgrid$/i.test(name)
          ? await readTextGridFile(new File([readFileSync(p)], name))
          : readEaf(readFileSync(p, 'utf8'), name);
      } catch {
        continue;
      }
      const t = keptAll(parsed);
      if (!t) continue;
      const mapped = byName(parsed, t);
      clashes += mapped.clashes;
      let build;
      try {
        build = buildFromOutcomes([parsed], mapped.settings);
      } catch (e) {
        breaches.push(`${name}: ${e.message}`);
        continue;
      }
      checked += 1;
      annotations += build.outcomes.length;
      const tiers = parsed.tiers.reduce((n, x) => n + x.annotations.length, 0);
      if (build.outcomes.length !== tiers)
        breaches.push(`${name}: ${build.outcomes.length} outcomes of ${tiers} annotations`);
      for (const [why, n] of Object.entries(countsOf(build.outcomes).all.why))
        reasons[why] = (reasons[why] ?? 0) + n;
      gaps.push(...sumsOf([parsed], build, mapped.settings));

      // The old build of the same table, per tier name.
      let old;
      try {
        old = sessionBuild(tableSession(t), { media })?.documents?.[0];
      } catch {
        old = null;
      }
      const doc = build.documents[0];
      const line = (what, a, b) => {
        if (a !== b) diffs.push([set, corpus, name, what, a ?? 'refused', b].join('\t'));
      };
      if (!old) {
        line('document', null, 1);
        continue;
      }
      line('(all) words', old.words.length, doc.words.length);
      line(
        '(all) morphemes',
        old.words.reduce((n, w) => n + w.morphemes.length, 0),
        doc.words.reduce((n, w) => n + w.morphemes.length, 0),
      );
      const tierOfAnn = new Map(
        parsed.tiers.flatMap((x) => x.annotations.map((a) => [a.id, tierName(x).name])),
      );
      const sentencesOf = (d) => {
        const n = new Map();
        for (const s of d.sentences)
          n.set(tierOfAnn.get(s.annotation), (n.get(tierOfAnn.get(s.annotation)) ?? 0) + 1);
        return n;
      };
      const [oldS, newS] = [sentencesOf(old), sentencesOf(doc)];
      for (const k of new Set([...oldS.keys(), ...newS.keys()]))
        line(`${k} sentences`, oldS.get(k) ?? 0, newS.get(k) ?? 0);
      const [oldE, newE] = [entriesOf(old), entriesOf(doc)];
      // Per row of the old table set to a field: the units holding its
      // value there, and in the fields of the names its tiers have here.
      for (const r of rowsOf(t)) {
        if (!FIELD.has(r.becomes)) continue;
        const prefix = r.becomes === B.ON_DOCUMENT ? 'doc:' : '';
        const names = [...mapped.rowsOfName].filter(([, rows]) => rows.includes(r)).map(([n]) => n);
        const after = names.reduce(
          (n, k) => n + (newE.get(`${prefix}${mapped.settings.get(k).field}`) ?? 0),
          0,
        );
        line(
          `${r.label} ${r.becomes} (${names.join(', ')})`,
          oldE.get(`${prefix}f:${r.key}`) ?? 0,
          after,
        );
      }
    }
    process.stderr.write(
      `outcomes: ${checked} files, ${annotations} annotations, reasons ${JSON.stringify(reasons)}, ${clashes} names set two ways, ${diffs.length} differences from the old build\n`,
    );
    if (process.env.OUTCOMES_DIFF)
      writeFileSync(process.env.OUTCOMES_DIFF, `${diffs.join('\n')}\n`);
    expect(checked).toBeGreaterThan(0);
    expect(breaches).toEqual([]);
    expect(gaps).toEqual([]);
  }, 900_000);
});
