// Bulk Edit's "Replace in a field" against a real core, with patterns and
// changes written at random on a made-up project (searchCorpus.js):
//
//   - the values previewed are the ones a reading of the pattern by hand finds
//     (searchOracle.js), changed as the change is worked out here by hand
//   - after Apply, the documents are the documents before with exactly the
//     ticked rows applied, and nothing else, in any layer
//   - each Apply is one operation in the audit log
//
// Then a document changed between Preview and Apply, a list closed between
// them, and a person who may only read.
//
// Run with: PLAID_CORE_URL=… node --import ./e2e/live/aliases.mjs e2e/live/bulk-pattern.mjs
import PlaidClient, { writerPolicy } from '@larc-iu/plaid-client';
import { planField, applyField } from '../../src/components/projects/bulk/bulkRunner.js';
import { buildChange } from '../../src/components/projects/bulk/bulkPlan.js';
import { searchDomains } from '../../src/components/projects/search/searchQueries.js';
import { getIgtLayerInfo } from '../../src/domain/layerInfo.js';
import { targetChoices } from '../../src/search/index.js';
import { parse } from '../../src/search/parser.js';
import { createSearchCorpus, seeded, FORMS, GLOSSES, POS } from '../searchCorpus.js';
import { randomPatterns } from '../searchPatterns.js';
import { readByHand } from '../searchOracle.js';
import { createSmallProject, EXAMPLE } from '../smallProject.js';
import { readToken, CORE, signInAdmin } from '../fixtures.js';

const client = new PlaidClient(CORE, readToken().token);
const writer = writerPolicy(null);
let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) return;
  failures += 1;
  console.log(`FAIL ${label}${detail ? `\n     ${detail}` : ''}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const VALUES = {
  Gloss: GLOSSES,
  'Part of Speech': POS,
  Translation: ['a dog', 'no dog', 'Go'],
  form: FORMS,
};
const SCOPE = { s: 'sentence', w: 'word', m: 'morpheme' };
const PLAIN = ['prov', 'provSource', 'provConfirmed', 'provProb', 'provDetail'];

// The change worked out by hand, over a value or '' for none.
const byHand = (c, old) => {
  if (c.action === 'set') return c.value;
  if (c.action === 'clear' || old === '') return '';
  if (c.matchType === 'exact') return old === c.find ? c.repl : old;
  const capitals = (x) => /\p{Lu}/u.test(x);
  return old.replace(new RegExp(c.find.replace(/[?/.]/g, '\\$&'), 'giu'), (m) => {
    // Typed in small letters on both sides, a match keeps its capitals.
    if (capitals(c.find) || capitals(c.repl)) return c.repl;
    const letters = m.match(/\p{L}/gu) ?? [];
    if (letters.length > 1 && letters.every(capitals)) return c.repl.toUpperCase();
    if (!letters.length || !capitals(letters[0])) return c.repl;
    return c.repl.replace(/\p{Ll}/u, (x) => x.toUpperCase());
  });
};

// A document as { key: value }, one key per token, value and link, so two
// readings can be compared and one worked out from the other. A value's key is
// its token and layer, since a new one's id is not known beforehand.
const flat = (raw) => {
  const out = {};
  const put = (k, v) => {
    while (k in out) k += '+';
    out[k] = JSON.stringify(v);
  };
  const sorted = (o) => Object.entries(o || {}).sort(([a], [b]) => (a < b ? -1 : 1));
  put('document', [raw.name, sorted(raw.metadata)]);
  for (const tl of raw.textLayers) {
    put(`text ${tl.id}`, tl.text?.body);
    for (const kl of tl.tokenLayers) {
      for (const x of kl.tokens)
        put(`token ${x.id}`, [x.begin, x.end, x.precedence ?? null, sorted(x.metadata)]);
      for (const sl of kl.spanLayers)
        for (const x of sl.spans) put(`value ${sl.id} ${x.tokens}`, [x.value, sorted(x.metadata)]);
      for (const v of kl.vocabs || [])
        for (const l of v.vocabLinks)
          put(`link ${l.id}`, [l.tokens, l.vocabItem, sorted(l.metadata)]);
    }
  }
  return out;
};
const readAll = async (corpus) => {
  const out = {};
  for (const d of corpus.documents)
    for (const [k, v] of Object.entries(flat(await client.documents.get(d.id, true))))
      out[`${d.id} ${k}`] = v;
  return out;
};

// What an unticked or refused row must leave alone, and a ticked one makes.
const applied = (before, rows, target) => {
  const after = { ...before };
  for (const r of rows) {
    if (target.kind === 'morpheme') {
      const key = `${r.docId} token ${r.id}`;
      const [begin, end, precedence, metadata] = JSON.parse(before[key]);
      const kept = metadata.filter(([k]) => k !== 'form' && !PLAIN.includes(k));
      const next = [...kept, ['form', r.new]].sort(([a], [b]) => (a < b ? -1 : 1));
      after[key] = JSON.stringify([begin, end, precedence, next]);
      continue;
    }
    const key = `${r.docId} value ${target.layerId} ${r.tokenId}`;
    if (r.new === '') delete after[key];
    else {
      const metadata = key in before ? JSON.parse(before[key])[1] : [];
      after[key] = JSON.stringify([r.new, metadata.filter(([k]) => !PLAIN.includes(k))]);
    }
  }
  return after;
};

const tokensOf = (corpus) =>
  new Map(
    corpus.documents.flatMap((d) =>
      d.sentences.flatMap((s) =>
        [[s, null], ...s.words.flatMap((w) => [[w, null], ...w.morphemes.map((m) => [m, w])])].map(
          ([x, word]) => [x.id, { x, word, doc: d }],
        ),
      ),
    ),
  );

const project = async (name, options) => {
  const corpus = await createSearchCorpus(client, { name: `${name} ${Date.now()}`, ...options });
  const layerInfo = getIgtLayerInfo(corpus.project);
  const domains = searchDomains(layerInfo, []);
  const field = (label) => domains.find((d) => d.field === label);
  const plan = (pattern, name, target, change, by = client) =>
    planField(by, corpus.project, layerInfo, {
      pattern,
      name,
      target,
      change: buildChange(change),
    });
  return { corpus, layerInfo, domains, field, plan };
};

// ---- random patterns and changes ----------------------------------------------

{
  const { corpus, domains, plan } = await project('bulk property', { documents: 4 });
  const tokens = tokensOf(corpus);
  const rnd = seeded(29);
  const began = new Date(Date.now() - 1000).toISOString();
  const tally = {
    patterns: 0,
    rows: 0,
    written: 0,
    replace: 0,
    set: 0,
    clear: 0,
    form: 0,
    none: 0,
  };
  const operations = [];
  let before = await readAll(corpus);
  // One with its item in two places, kept to some documents, is not among those
  // written at random.
  const patterns = [
    '( m[gloss]@n1 m[] | m[] m[!gloss]@n1 ) where doc = "Doc A"',
    '( w{ m[]@n1 } | w{ m[] m[]@n1 } ) where doc.genre != "story"',
    ...randomPatterns(rnd, 260),
  ];
  for (const pattern of patterns) {
    const { targets } = targetChoices(pattern);
    if (!targets.length) continue;
    const { name, unit } = rnd.pick(targets);
    const target = rnd.pick(
      domains.filter((d) => (d.kind === 'morpheme' ? unit === 'm' : d.scope === SCOPE[unit])),
    );
    const isForm = target.kind === 'morpheme';
    const values = VALUES[isForm ? 'form' : target.field];
    const action = rnd.pick(
      isForm ? ['replace', 'set'] : ['replace', 'replace', 'set', 'set', 'clear'],
    );
    const change = {
      action,
      matchType: rnd.pick(['exact', 'contains']),
      find: rnd.pick([...values, 'a', 'o', '-']),
      repl: rnd.pick([...values, '']),
      value: rnd.pick(values),
    };
    const said = `${pattern}  [${target.label}] ${JSON.stringify(change)}`;
    let planned;
    try {
      planned = await plan(pattern, name, target, change);
    } catch (err) {
      if (err.name === 'SearchPatternError' && /too many ways|too large to run/.test(err.message))
        continue;
      throw new Error(said, { cause: err });
    }

    // The preview, against the pattern and the change read by hand.
    const matched = readByHand(parse(pattern), corpus.documents).named.get(name ?? '') ?? new Set();
    const expected = [];
    let hidden = 0;
    let unchanged = 0;
    for (const id of matched) {
      const { x, word, doc } = tokens.get(id);
      if (x.ignored) {
        hidden += 1;
        continue;
      }
      const alone = isForm && !x.form && word.morphemes.length === 1;
      const old = isForm
        ? (x.form ?? (alone ? word.surface : ''))
        : (x.fields[target.field]?.value ?? '');
      const next = byHand(change, old);
      if (next === old) unchanged += 1;
      else expected.push([doc.id, id, old, next]);
    }
    const rows = [];
    for (const r of planned.rows) {
      // A row of a value held carries the value's id, so its token is found in
      // the document it is read from.
      const tokenId = r.kind === 'span' ? await tokenOfSpan(r) : r.id;
      rows.push({ ...r, tokenId });
    }
    const shown = rows.map((r) => [r.docId, r.tokenId, r.old, r.new]);
    check(
      same(shown.sort(), expected.sort()),
      `the preview of ${said}`,
      `${JSON.stringify(shown).slice(0, 400)}\n     ${JSON.stringify(expected).slice(0, 400)}`,
    );
    check(planned.hidden === hidden && planned.unchanged === unchanged, `the counts of ${said}`);

    // A form left empty, or a replace in a form that is its word's, is refused.
    for (const r of rows) {
      const barred = isForm && (r.new === '' || (action === 'replace' && !tokens.get(r.id).x.form));
      check(!!r.invalid === barred, `the refused rows of ${said}`, JSON.stringify(r));
    }

    // Applied with about a fifth of the rows unticked.
    const ticked = rows.filter((r) => !r.invalid && rnd.chance(0.8));
    const label = `Property ${operations.length + 1}`;
    const res = await applyField(client, { ...planned, rows: ticked }, { writer, action, label });
    check(
      res.changed === ticked.length && !res.skipped,
      `the count written of ${said}`,
      JSON.stringify(res),
    );
    const wanted = applied(before, ticked, target);
    const after = await readAll(corpus);
    const keys = new Set([...Object.keys(wanted), ...Object.keys(after)]);
    const wrong = [...keys].filter((k) => wanted[k] !== after[k]);
    check(
      !wrong.length,
      `the documents after ${said}`,
      wrong
        .slice(0, 3)
        .map((k) => `${k}: ${wanted[k]} / ${after[k]}`)
        .join('\n     '),
    );
    before = after;
    if (ticked.length) operations.push(label);

    // The made-up project follows what was written.
    for (const r of ticked) {
      const { x } = tokens.get(r.tokenId);
      if (isForm) Object.assign(x, { form: r.new, metadata: undefined });
      else if (r.new === '') delete x.fields[target.field];
      else x.fields[target.field] = { value: r.new, metadata: undefined };
    }
    tally.patterns += 1;
    tally.rows += rows.length;
    tally.written += ticked.length;
    tally[action] += 1;
    if (isForm) tally.form += 1;
    if (!rows.length) tally.none += 1;
  }
  console.log(JSON.stringify(tally));
  check(tally.patterns > 100 && tally.written > 500, 'enough was tried', JSON.stringify(tally));

  const log = await client.projects.audit(corpus.projectId, began, undefined, undefined, [
    'bulk-edit',
  ]);
  check(
    same(log.map((e) => e.message).sort(), [...operations].sort()),
    'one entry in the log for each Apply',
    `${log.length} for ${operations.length}`,
  );
  await client.projects.delete(corpus.projectId);
}

async function tokenOfSpan(row) {
  tokenOfSpan.memo ??= new Map();
  if (!tokenOfSpan.memo.has(row.id)) {
    const raw = await client.documents.get(row.docId, true);
    for (const tl of raw.textLayers)
      for (const kl of tl.tokenLayers)
        for (const sl of kl.spanLayers)
          for (const x of sl.spans) tokenOfSpan.memo.set(x.id, x.tokens[0]);
  }
  return tokenOfSpan.memo.get(row.id);
}

// ---- the design's own examples ----------------------------------------------

const smallProject = async (name, sentences) => {
  const p = await createSmallProject(client, name, sentences);
  const layerInfo = getIgtLayerInfo(p.project);
  const domains = searchDomains(layerInfo, []);
  return {
    ...p,
    plan: (by, pattern, field, change) =>
      planField(by, p.project, layerInfo, {
        pattern,
        name: targetChoices(pattern).targets[0].name,
        target: domains.find((d) => d.layerId === p.fields[field]),
        change: buildChange(change),
      }),
  };
};

const GLOSS = 'walk.PERF PERF dog -ADV go -ADV dog _ PERF dog and go _'.split(' ');
const glossWith = (changes) => GLOSS.map((g, i) => changes[i] ?? (g === '_' ? '' : g));
const PERF = { action: 'replace', find: 'PERF', matchType: 'contains', repl: 'PFV' };

for (const [pattern, field, change, after] of [
  ['m[gloss=/PERF/]', 'gloss', PERF, glossWith({ 0: 'walk.PFV', 1: 'PFV', 8: 'PFV' })],
  // Two matches in one word are two rows.
  ['w[pos="v"]{ m[gloss=/PERF/]@a }', 'gloss', PERF, glossWith({ 0: 'walk.PFV', 1: 'PFV' })],
  [
    'w{ m[pos="v"] m[form="bə" & gloss="-ADV"]@a }',
    'gloss',
    { action: 'set', value: '-NMZ' },
    glossWith({ 5: '-NMZ' }),
  ],
  [
    'w[pos="n"]{ m[form="nə" & !gloss]@a }',
    'gloss',
    { action: 'set', value: 'SR:AGT' },
    glossWith({ 7: 'SR:AGT' }),
  ],
  ['w[form=/^(ne|ko)$/ & pos="v"]', 'wpos', { action: 'clear' }, 'v n v n n _ n v'.split(' ')],
]) {
  const p = await smallProject('bulk example', EXAMPLE);
  const before = await p.read(field);
  const wanted = after.map((v) => (v === '_' ? '' : v));
  const planned = await p.plan(client, pattern, field, change);
  const rows = wanted.filter((v, i) => v !== before[i]).length;
  check(planned.rows.length === rows, `the rows of ${pattern}`, `${planned.rows.length}`);
  const out = await applyField(client, planned, {
    writer,
    action: change.action,
    label: 'Example',
  });
  check(out.changed === rows, `the values written for ${pattern}`, JSON.stringify(out));
  const got = await p.read(field);
  check(same(got, wanted), `the values after ${pattern}`, got.join(' | '));
  await client.projects.delete(p.projectId);
}

// ---- a document changed between Preview and Apply -----------------------------
{
  const p = await smallProject('bulk concurrent', [
    [
      ['walked', 'v', [['wal', 'PERF', '']]],
      ['ka', 'v', [['ka', 'PERF', '']]],
    ],
    [['ta', 'v', [['ta', 'PERF', '']]]],
    [['na', 'v', [['na', 'PERF', '']]]],
    [['ma', 'n', [['ma', 'PERF', '']]]],
    [['ba', 'v', [['ba', 'PERF', '']]]],
  ]);
  const planned = await p.plan(client, 'w[pos="v"]{ m[gloss="PERF"]@a }', 'gloss', PERF);
  check(planned.rows.length === 5, 'five verbs are previewed', `${planned.rows.length}`);
  const other = new PlaidClient(CORE, readToken().token);
  // The second sentence's word is no verb any more, the third's gloss was
  // retyped, and the fourth's word became a verb.
  await other.spans.update(await p.spanOn('wpos', p.words[2]), 'n');
  await other.spans.update(await p.spanOn('gloss', p.morphemes[3]), 'PRF');
  await other.spans.update(await p.spanOn('wpos', p.words[4]), 'v');
  const out = await applyField(client, planned, { writer, label: 'Concurrent' });
  check(out.changed === 3 && out.skipped === 2, 'three written, two skipped', JSON.stringify(out));
  const got = (await p.read('gloss')).join(' ');
  check(got === 'PFV PFV PERF PRF PERF PFV', 'only the matches still as previewed changed', got);
  await client.projects.delete(p.projectId);
}

// ---- what the server refuses, whatever the screen shows ------------------------
{
  const p = await smallProject('bulk refused', EXAMPLE);
  const before = await p.read('gloss');
  const change = { action: 'set', value: 'nope' };
  const planned = await p.plan(client, 'm[]', 'gloss', change);
  // The field gets a closed list after the preview.
  const list = [...new Set(before.filter(Boolean))];
  await client.spanLayers.setConstraints(p.fields.gloss, 'igt', [
    { type: 'value-set', delimiters: '', parts: 'all', values: list },
  ]);
  const refused = await applyField(client, planned, {
    writer,
    action: 'set',
    label: 'Refused',
  }).then(
    () => null,
    (err) => err,
  );
  check(
    refused?.status >= 400 && refused.status < 500,
    'a closed list refuses the write',
    String(refused),
  );
  check(same(await p.read('gloss'), before), 'and nothing of it is written');
  await client.spanLayers.setConstraints(p.fields.gloss, 'igt', []);

  const email = `bulk-reader-${Date.now()}@x.com`;
  await (await signInAdmin(CORE)).users.create(email, 'reader-pass-1', false);
  await client.projects.addReader(p.projectId, email);
  const reader = await PlaidClient.login(CORE, email, 'reader-pass-1');
  const theirs = await p.plan(reader, 'm[]', 'gloss', change);
  const denied = await applyField(reader, theirs, { writer, action: 'set', label: 'Denied' }).then(
    () => null,
    (err) => err,
  );
  check(denied?.status === 403, 'a reader is refused', String(denied));
  check(same(await p.read('gloss'), before), 'and nothing of theirs is written');
  await client.projects.delete(p.projectId);
}

console.log(failures ? `${failures} failed` : 'all ok');
process.exit(failures ? 1 : 0);
