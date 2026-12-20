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
  leaveOutRest,
  rowsOf,
  setRow,
  startTable,
  tableSession,
  unchosenOf,
} from '../../../../plaid-convert/src/igt/import/elan/table.js';
import {
  sessionBuild,
  sessionProblems,
} from '../../../../plaid-convert/src/igt/import/elan/session.js';
import { refOf } from '../../../../plaid-convert/src/igt/import/elan/schema.js';

// VALUES_COUNTED_SETS, comma-separated folders of the fixtures, runs it
// over others (every real file: realdata/raw, realdata/doreco-eaf, ...).
const SETS = (
  process.env.VALUES_COUNTED_SETS ??
  'realdata/doreco-eaf,realdata/raw/doreco-more,realdata/github-eaf'
).split(',');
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
        [B.ON_MORPHEME, B.ON_WORD, B.ON_SENTENCE, B.ON_DOCUMENT].find((c) =>
          r.choices.includes(c),
        ) ?? B.OUT;
      t = setRow(
        t,
        key,
        FIELD.has(becomes) || becomes === B.ON_DOCUMENT
          ? { becomes, name: `f:${key}` }
          : { becomes },
      );
    }
  }
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;
    for (const { key } of rowsOf(t)) {
      // Each row as the settings before it leave it.
      const r = rowsOf(t).find((x) => x.key === key);
      if (r.becomes != null) continue;
      // A tier kept nowhere else may be On the document (rule O).
      const becomes =
        KEEP.find((c) => r.choices.includes(c)) ??
        (r.choices.includes(B.ON_DOCUMENT) ? B.ON_DOCUMENT : B.OUT);
      t = setRow(
        t,
        r.key,
        FIELD.has(becomes) || becomes === B.ON_DOCUMENT
          ? { becomes, name: `f:${r.key}` }
          : { becomes },
      );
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

const isMarkValue = (v) => {
  const x = String(v ?? '').trim();
  return !/[\p{L}\p{N}]/u.test(x) || /^<[^<>]*>$/u.test(x);
};
// Per field tier on each sentence of `t`, by an oracle of its own, not the
// import's code: each value on the very times of an imported sentence, its
// own speaker's first, or whose midpoint lies in exactly one imported
// sentence and that holds no two sentences' midpoints (rule A: its own
// speaker's where that speaker has a Sentences tier, else all), must be in
// that sentence's field. `lost` lists those that are not, `overA` counts the
// values rule A keeps out of their one sentence, `wrongReason` the rows
// counting more values "in no sentence" than lie in none.
function onUnits(parsed, t, doc) {
  const byId = new Map();
  for (const x of parsed.tiers) for (const a of x.annotations) byId.set(a.id, [x, a]);
  const timedOf = (a) => (a.beginMs == null && a.ref ? (byId.get(a.ref)?.[1] ?? a) : a);
  const units = doc.sentences
    .map((s) => {
      const [x, a] = byId.get(s.annotation) ?? [];
      return a ? { s, who: x.participant ?? '', a: timedOf(a) } : null;
    })
    .filter((u) => u && u.a.beginMs != null && u.a.endMs > u.a.beginMs);
  const rows = rowsOf(t);
  const tiersOf = (r) =>
    parsed.tiers.filter((x) => (r.row.refs ?? []).some((ref) => ref.endsWith(`\u0000${x.id}`)));
  const speakers = new Set(
    rows
      .filter((r) => r.becomes === B.SENTENCES)
      .flatMap((r) => tiersOf(r).map((x) => x.participant ?? '')),
  );
  const mid = (a) => (a.beginMs + a.endMs) / 2;
  const holds = (u, a) =>
    a.beginMs === a.endMs
      ? a.beginMs > u.a.beginMs && a.beginMs <= u.a.endMs
      : mid(a) >= u.a.beginMs && mid(a) < u.a.endMs;
  const over = (a, list) =>
    new Set(list.map((u) => mid(u.a)).filter((m) => m > a.beginMs && m < a.endMs)).size > 1;
  const lost = [];
  let overA = 0;
  let checked = 0;
  const wrongReason = [];
  for (const r of rows.filter((x) => x.becomes === B.ON_SENTENCE)) {
    let none = 0;
    for (const tier of tiersOf(r)) {
      const who = tier.participant ?? '';
      const counted = who && speakers.has(who) ? units.filter((u) => u.who === who) : units;
      for (const a0 of tier.annotations) {
        const v = String(a0.value ?? '').trim();
        if (!v) continue;
        const a = timedOf(a0);
        if (a.beginMs == null || a.endMs == null) continue;
        const exact = units.filter((u) => u.a.beginMs === a.beginMs && u.a.endMs === a.endMs);
        let to = exact.find((u) => u.who === who) ?? exact[0] ?? null;
        if (!to) {
          // Rule P: a speaker with sentences here, only theirs.
          const ownHas = who && units.some((u) => u.who === who);
          const holders = units.filter((u) => holds(u, a) && (!ownHas || u.who === who));
          if (!holders.length || over(a, counted)) none += 1;
          if (holders.length === 1) {
            if (over(a, counted)) overA += isMarkValue(v) ? 0 : 1;
            else to = holders[0];
          }
        }
        if (!to || isMarkValue(v)) continue;
        checked += 1;
        if (!String(to.s.fields?.[r.name] ?? '').includes(v))
          lost.push(
            `${tier.id} ${a.beginMs}-${a.endMs} "${v.slice(0, 30)}"${exact.length ? ' exact' : ''}`,
          );
      }
    }
    const said = doc.warnings
      .filter(
        (w) => w.values?.change?.kind === 'notHeld' && w.values.change.names?.includes(r.label),
      )
      .reduce((n, w) => n + (w.values.change.n ?? 0), 0);
    if (said > none)
      wrongReason.push(`${r.label}: ${said} said in no sentence, ${none} lie in none`);
  }
  return { lost, overA, checked, wrongReason };
}

// The tiers On the document checked, over every check.
let docTiersChecked = 0;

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

const countedOfKind = (doc, kind) =>
  doc.warnings
    .filter((w) => w.values?.change?.kind === kind)
    .reduce((n, w) => n + (w.values.change.n ?? 0), 0);

// Per field tier of the table `t` of one parsed file and its build: the
// gaps, each a line, the tiers checked, and the values counted as in no
// holder by times (notHeld).
function check(path, parsed, t, build) {
  const doc = build.documents[0];
  const gaps = [];
  let tiersChecked = 0;
  const notHeld = countedOfKind(doc, 'notHeld');
  const entries = entriesOf(doc);
  const blank = new Set(
    parsed.tiers.flatMap((x) =>
      x.annotations.filter((a) => !String(a.value ?? '').trim()).map((a) => a.id),
    ),
  );
  for (const r of rowsOf(t)) {
    // On the document (rule O): every value of its tiers in the file, one a
    // line in the one field, none counted.
    if (r.becomes === B.ON_DOCUMENT) {
      const tiers = parsed.tiers.filter((x) =>
        r.row.refs.some((ref) => ref.endsWith(`\u0000${x.id}`)),
      );
      const inFile = tiers.reduce((n, x) => n + filled(x), 0);
      if (!inFile) continue;
      tiersChecked += 1;
      docTiersChecked += 1;
      const value = doc.metadata?.[r.name] ?? '';
      const lines = tiers.reduce(
        (n, x) =>
          n +
          x.annotations
            .filter((a) => String(a.value ?? '').trim())
            .reduce((k, a) => k + String(a.value).trim().split('\n').length, 0),
        0,
      );
      const got = value ? value.split('\n').length : 0;
      const counted = countedOf(
        doc,
        ['leftOut', 'notHeld', 'strayAnnotations', 'underNotImported', 'marksBeside', 'tooLong'],
        r.label,
      );
      // Too long to keep (RP36 H1): the whole field not imported, each of
      // its lines counted.
      const long = countedOf(doc, ['tooLong'], r.label);
      if (long ? got !== 0 || long !== lines || counted !== long : got !== lines || counted)
        gaps.push(
          `${path.split('/').pop()} ${r.label} (On the document): ${inFile} in the file, ${got} lines imported, ${counted} counted`,
        );
      continue;
    }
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
            x.annotations.filter((a) => String(a.value ?? '').trim() && a.ref && blank.has(a.ref))
              .length,
          0,
        )
      : 0;
    // A tier of the row its setting by times does not fit, left out
    // (table.js timesPlan) and counted by its own name.
    const ids = new Set(tiers.map((x) => x.id));
    const byTimes = (build.stats.skipped ?? [])
      .filter((x) => x.tiers.length === 1 && ids.has(x.tiers[0]) && x.label === x.tiers[0])
      .reduce((n, x) => n + x.values, 0);
    const own =
      countedOf(
        doc,
        [
          'leftOut',
          'onTwoSentences',
          'strayAnnotations',
          'notHeld',
          'underNotImported',
          'marksBeside',
        ],
        r.label,
      ) + byTimes;
    const counted = own + under;
    const joined = countedOf(doc, ['severalJoined'], r.label);
    // A place of values joined holds two or more of them and is one
    // value imported, counted once as joined: the file holds at least
    // imported + counted + joined values, exactly so only where every
    // such place joins two. Hence "<=" there. A value under a blank
    // annotation is counted by its own row or under the sentence tier's
    // name (underEmpty): each of those somewhere between.
    const ok = joined
      ? got + own + joined <= inFile
      : under
        ? got + own <= inFile && inFile <= got + own + under
        : got + own === inFile;
    if (!ok)
      gaps.push(
        `${path.split('/').pop()} ${r.label}: ${inFile} in the file, ${got} imported, ${counted} counted`,
      );
  }
  return { gaps, tiersChecked, notHeld };
}

const files = SETS.flatMap((s) => (haveFixture(fixture(s)) ? eafsUnder(fixture(s)) : [])).slice(
  0,
  LIMIT,
);

describe.skipIf(!files.length)('every value of a field tier', () => {
  it('is imported or counted, over the real sets', async () => {
    const gaps = [];
    const lost = [];
    const wrong = [];
    let onUnitsChecked = 0;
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
      const one = check(path, parsed, t, build);
      gaps.push(...one.gaps);
      tiersChecked += one.tiersChecked;
      // Imported on the sentence it lies on, and in no sentence only where
      // it lies in none (R9-H1, R9-H2).
      const on = onUnits(parsed, t, doc);
      const name = path.split('/').pop();
      lost.push(...on.lost.map((x) => `${name} ${x}`));
      wrong.push(...on.wrongReason.map((x) => `${name} ${x}`));
      onUnitsChecked += on.checked;
    }
    process.stderr.write(
      `values counted: ${tiersChecked} field tiers (${docTiersChecked} On the document) of ${files.length} files (${files.filter((f) => /\.textgrid$/i.test(f)).length} TextGrids), ${refused} built nothing\n`,
    );
    process.stderr.write(`values on a sentence checked: ${onUnitsChecked}\n`);
    expect(tiersChecked).toBeGreaterThan(0);
    if (gaps.length) process.stderr.write(`GAPS ${JSON.stringify(gaps)}\n`);
    expect(gaps).toEqual([]);
    expect(onUnitsChecked).toBeGreaterThan(0);
    expect(lost).toEqual([]);
    expect(wrong).toEqual([]);
  }, 600_000);
});

// Plans by times with values outside their holders (REV R6-M1): the news
// file AD5a and an SSLC file, the sentences and words named, every other
// tier a value on each word or sentence its times offer. Some values lie in
// no holder: the invariant holds only if they are counted (notHeld).
const BY_TIMES = [
  {
    path: 'realdata/raw/zenodo/8119302-rinco/x/INTON-EAF/4-News/inton-news-r--v1-AD5a.eaf',
    sentences: /^Utterance$/,
    words: /^Word$/,
  },
  {
    path: 'realdata/github-eaf/robertostling__ud-swl/SSLC01_003_UD.eaf',
    sentences: /^Översättning S\d$/,
    words: /^Glosa_DH S\d$/,
  },
].filter((x) => haveFixture(fixture(x.path)));

describe.skipIf(!BY_TIMES.length)('every value of a field tier set by its times', () => {
  it('is imported or counted, the values in no holder counted', () => {
    const gaps = [];
    let checked = 0;
    let notHeld = 0;
    for (const plan of BY_TIMES) {
      const name = plan.path.split('/').pop();
      const parsed = readEaf(readFileSync(fixture(plan.path), 'utf8'), name);
      let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [parsed]);
      for (const [label, becomes] of [
        [plan.sentences, B.SENTENCES],
        [plan.words, B.WORDS],
      ]) {
        for (const r of rowsOf(t).filter((x) => label.test(x.label) && x.choices.includes(becomes)))
          t = setRow(t, r.key, { becomes });
      }
      for (const { key } of rowsOf(t)) {
        const r = rowsOf(t).find((x) => x.key === key);
        if (r.becomes != null) continue;
        const becomes = [B.ON_WORD, B.ON_SENTENCE].find((c) => r.choices.includes(c)) ?? B.OUT;
        t = setRow(t, key, FIELD.has(becomes) ? { becomes, name: `f:${key}` } : { becomes });
      }
      const build = sessionBuild(tableSession(t), { media });
      expect(build.documents).toHaveLength(1);
      const one = check(plan.path, parsed, t, build);
      gaps.push(...one.gaps);
      checked += one.tiersChecked;
      notHeld += one.notHeld;
    }
    process.stderr.write(
      `values counted by times: ${checked} field tiers, ${notHeld} in no holder\n`,
    );
    expect(checked).toBeGreaterThan(0);
    expect(notHeld).toBeGreaterThan(0);
    expect(gaps).toEqual([]);
  }, 120_000);
});

// Speakers from ELAN's PARTICIPANT attribute: SSLC with one Sentences tier
// per signer and every other top tier a value on each sentence. A value
// whose midpoint lies in a sentence of its own signer (rule P: a signer with
// sentences, only theirs; else any signer's), and that holds no two
// sentences of both signers together (rule N), is imported: only the others
// may be counted, so a count line never names a value a sentence holds.
const SSLC_ALL = [
  'SSLC01_003_UD.eaf',
  'SSLC01_104_UD.eaf',
  'SSLC01_162_UD.eaf',
  'SSLC01_320_UD_MG_161108.eaf',
]
  .map((f) => `realdata/github-eaf/robertostling__ud-swl/${f}`)
  .filter((p) => haveFixture(fixture(p)));

describe.skipIf(!SSLC_ALL.length)('a tier whose speaker is its PARTICIPANT', () => {
  it('keeps every value a sentence of its own signer holds (rule P)', () => {
    const gaps = [];
    let checked = 0;
    for (const path of SSLC_ALL) {
      const name = path.split('/').pop();
      const parsed = readEaf(readFileSync(fixture(path), 'utf8'), name);
      let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [parsed]);
      for (const r of rowsOf(t).filter((x) => /^Glosa_DH S\d$/.test(x.label)))
        t = setRow(t, r.key, { becomes: B.SENTENCES });
      const fields = [];
      for (const r of rowsOf(t).filter((x) => !x.parentKey && x.becomes == null)) {
        if (!r.choices.includes(B.ON_SENTENCE)) continue;
        t = setRow(t, r.key, { becomes: B.ON_SENTENCE, name: `f:${r.key}` });
        fields.push(r);
      }
      t = leaveOutRest(t);
      const build = sessionBuild(tableSession(t), { media });
      const doc = build.documents[0];
      const sentenceTiers = parsed.tiers.filter((x) => /^Glosa_DH S\d$/.test(x.id));
      const mid = (a) => (a.beginMs + a.endMs) / 2;
      const inIt = (a, y) => mid(a) >= y.beginMs && mid(a) < y.endMs;
      for (const r of fields) {
        const tiers = parsed.tiers.filter((x) =>
          r.row.refs.some((ref) => ref.endsWith(`\u0000${x.id}`)),
        );
        const values = tiers.flatMap((x) =>
          x.annotations
            .filter((a) => String(a.value ?? '').trim() && a.beginMs != null)
            .map((a) => ({ ...a, who: x.participant ?? '' })),
        );
        if (!values.length) continue;
        checked += 1;
        const poolOf = (who) => {
          const own = sentenceTiers.filter((x) => x.participant === who && x.annotations.length);
          return who && own.length ? own : sentenceTiers;
        };
        const held = values.filter(
          (a) =>
            poolOf(a.who).some((x) => x.annotations.some((y) => inIt(a, y))) &&
            // Rule N: the sentences of both signers counted together.
            new Set(sentenceTiers.flatMap((x) => x.annotations.filter((y) => inIt(y, a)).map(mid)))
              .size < 2,
        ).length;
        const counted = countedOf(
          doc,
          [
            'leftOut',
            'onTwoSentences',
            'strayAnnotations',
            'notHeld',
            'underNotImported',
            'marksBeside',
          ],
          r.label,
        );
        if (counted > values.length - held)
          gaps.push(`${name} ${r.label}: ${held} held of ${values.length}, ${counted} counted`);
      }
    }
    process.stderr.write(`PARTICIPANT tiers checked: ${checked}\n`);
    expect(checked).toBeGreaterThan(0);
    expect(gaps).toEqual([]);
  }, 120_000);
});

// A row's setting applies in a file only where that file's tier has
// annotations (the owner's rule J, RP24 H1): setting a tier to Words or
// Morphemes never leaves a file with fewer sentences or words than it has
// with that row unset. The news batch, where only AD5a's Word tier has words.
const NEWS = 'realdata/raw/zenodo/8119302-rinco/x/INTON-EAF/4-News';

describe.skipIf(!haveFixture(fixture(NEWS)))('a file in a batch', () => {
  it('never imports fewer sentences or words because another file’s tier was set', () => {
    const dir = fixture(NEWS);
    const parsed = readdirSync(dir)
      .filter((n) => n.endsWith('.eaf'))
      .sort()
      .map((n) => readEaf(readFileSync(join(dir, n), 'utf8'), n));
    let base = addFiles(startTable({}), parsed);
    for (const r of rowsOf(base).filter(
      (x) => x.label === 'Utterance' && x.choices.includes(B.SENTENCES),
    ))
      base = setRow(base, r.key, { becomes: B.SENTENCES });
    const counts = (t) =>
      new Map(
        sessionBuild(tableSession(t), { media }).documents.map((d) => [
          d.id,
          `${d.sentences.length} sentences, ${d.words.length} words`,
        ]),
      );
    const before = counts(base);
    const fewer = [];
    let tried = 0;
    for (const becomes of [B.WORDS, B.MORPHEMES]) {
      for (const r of rowsOf(base).filter(
        (x) => x.becomes == null && x.choices.includes(becomes),
      )) {
        const t = setRow(base, r.key, { becomes });
        if (sessionProblems(tableSession(t)).length) continue;
        tried += 1;
        const after = counts(t);
        for (const f of parsed) {
          // Only a file whose tiers of that row are empty or absent.
          const own = f.tiers.filter((x) => (r.row.refs ?? []).includes(refOf(f.fileName, x.id)));
          if (own.some((x) => filled(x))) continue;
          const [b, a] = [before.get(f.fileName), after.get(f.fileName)];
          const n = (s) => s.match(/\d+/g).map(Number);
          if (a && b && (n(a)[0] < n(b)[0] || n(a)[1] < n(b)[1]))
            fewer.push(`${f.fileName} with ${r.label} ${becomes}: ${b} before, ${a} after`);
        }
      }
    }
    expect(tried).toBeGreaterThan(0);
    expect(fewer).toEqual([]);
  }, 300_000);
});

// Leave out the rest finishes in one press (RP24 M2: SSLC needed two), and a
// row's count of values in no holder is the build's (RP24 M1: the news
// file's Word said 1,149, the build leaves out 7).
const SSLC = 'realdata/github-eaf/robertostling__ud-swl/SSLC01_003_UD.eaf';
const AD5A = `${NEWS}/inton-news-r--v1-AD5a.eaf`;

describe.skipIf(!haveFixture(fixture(SSLC)))('Leave out the rest', () => {
  it('leaves nothing to choose after one press', () => {
    const parsed = readEaf(readFileSync(fixture(SSLC), 'utf8'), 'SSLC01_003_UD.eaf');
    let t = addFiles(startTable({}), [parsed]);
    for (const r of rowsOf(t).filter((x) => /^Översättning S\d$/.test(x.label)))
      t = setRow(t, r.key, { becomes: B.SENTENCES });
    expect(unchosenOf(t).length).toBeGreaterThan(0);
    expect(unchosenOf(leaveOutRest(t, 0))).toEqual([]);
  });
});

describe.skipIf(!haveFixture(fixture(AD5A)))('a row set by its times', () => {
  it('counts on its row the values the build leaves out', () => {
    const parsed = readEaf(readFileSync(fixture(AD5A), 'utf8'), 'inton-news-r--v1-AD5a.eaf');
    let t = addFiles(startTable({}), [parsed]);
    for (const [label, becomes] of [
      ['Utterance', B.SENTENCES],
      ['Word', B.WORDS],
    ])
      t = setRow(t, rowsOf(t).find((x) => x.label === label).key, { becomes });
    const s = tableSession(t);
    const onRow = (s.timesStray ?? []).filter((x) => x.label === 'Word');
    const doc = sessionBuild(s, { media }).documents[0];
    const built = countedOf(doc, ['notHeld'], 'Word');
    expect(onRow.reduce((n, x) => n + x.values, 0)).toBe(7);
    expect(built).toBe(7);
  });
});

// R13-H1: LSE, a row set On every word for a pair of files, in one of which
// (BL-FRE) no sign holds its tier: per document, the values imported and
// those counted add up to the file's, the uncounted rest was 204 (Transl_EN)
// and 154 (Rol). Counted in the document, not only among the tiers left out.
const LSE = 'realdata/raw/zenodo/10670864-lse-radis';
const LSE_PAIRS = [
  ['BL-FRE_z.eaf', 'HR-FRE_z.eaf', 'Transl_EN'],
  ['BL-FRE_z.eaf', 'HR-MJC_z.eaf', 'Rol'],
].filter(([a, b]) => haveFixture(fixture(`${LSE}/${a}`)) && haveFixture(fixture(`${LSE}/${b}`)));

describe.skipIf(!LSE_PAIRS.length)('a row On every word for two files', () => {
  it('counts in each document the values no sign of that file holds', () => {
    const gaps = [];
    for (const [a, b, label] of LSE_PAIRS) {
      const parsed = [a, b].map((n) => readEaf(readFileSync(fixture(`${LSE}/${n}`), 'utf8'), n));
      let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), parsed);
      const rows = (l) => rowsOf(t).filter((r) => r.label === l);
      for (const r of rows('Ref')) t = setRow(t, r.key, { becomes: B.SENTENCES });
      for (const r of rows('MD_Glosa')) t = setRow(t, r.key, { becomes: B.WORDS });
      for (const r of rows(label)) {
        expect(r.choices).toContain(B.ON_WORD);
        t = setRow(t, r.key, { becomes: B.ON_WORD, name: label });
      }
      t = leaveOutRest(t, 0);
      const s = tableSession(t);
      expect(sessionProblems(s)).toEqual([]);
      const build = sessionBuild(s, { media });
      for (const doc of build.documents) {
        const file = parsed.find((p) => p.fileName === doc.id);
        const inFile = file.tiers.filter((x) => x.id === label).reduce((n, x) => n + filled(x), 0);
        const got = entriesOf(doc).get(label) ?? 0;
        const own = countedOf(doc, ['notHeld', 'leftOut', 'underNotImported', 'tooLong'], label);
        const joined = countedOf(doc, ['severalJoined'], label);
        const ok = joined ? got + own + joined <= inFile : got + own === inFile;
        if (!ok || !inFile)
          gaps.push(`${doc.id} ${label}: ${inFile} in the file, ${got} imported, ${own} counted`);
      }
    }
    expect(gaps).toEqual([]);
  }, 60_000);
});
