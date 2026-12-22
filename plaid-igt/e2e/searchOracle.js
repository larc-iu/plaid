// A second reading of the search pattern language, to hold the compiled
// queries to: it matches a parsed pattern (src/search/parser.js) against a
// project held in memory, by trying everything. It shares the parser and
// nothing else with src/search/compile.js.
//
// The project is documents of sentences of words of morphemes:
//   document  { id, name, metadata, sentences }
//   sentence  { id, fields, words }
//   word      { id, surface, ignored, metadata, fields, links, morphemes }
//   morpheme  { id, form, metadata, fields, links }     form is its own, or null
//   fields    { [field name]: { value, metadata } }
//   links     [{ entry: { id, form }, metadata }]

import { translatePattern } from '../../plaid-ui/src/domain/javaRegex.js';

const matches = (value, v) => {
  if (v.text != null) return value.normalize('NFC') === v.text.normalize('NFC');
  const { source } = translatePattern(v.regex, { caseInsensitive: v.ignoreCase });
  return new RegExp(source, 'u').test(value);
};
const human = (m) => m?.prov == null;
const checked = (m) => human(m) || m.provConfirmed === true;
const PROV = {
  human,
  checked,
  verified: (m) => !human(m) && checked(m),
  contributed: (m) => !checked(m) && m.prov === 'contributed',
  machine: (m) => !checked(m) && m.prov !== 'contributed',
};

const fieldOf = (fields, name) =>
  fields[name] ?? fields[Object.keys(fields).find((k) => k.toLowerCase() === name.toLowerCase())];

/** What a field of a token holds: [{ value, metadata, id }], filled ones only. */
const held = (f, x) => {
  const bare = f.quoted ? null : f.name.toLowerCase();
  if (x.unit !== 's' && bare === 'entry')
    return x.links.map((l) => ({ value: l.entry.form, id: l.entry.id, metadata: l.metadata }));
  if (x.unit === 'w' && bare === 'form') return [{ value: x.surface, metadata: x.metadata }];
  if (x.unit === 'm' && bare === 'form') {
    const form = x.form ?? (x.alone ? x.surface : null);
    return form ? [{ value: form, metadata: x.metadata }] : [];
  }
  const field = fieldOf(x.fields, f.name);
  return field?.value ? [field] : [];
};

// The conditions joined by & in the order written, brackets among them undone.
const joined = (c) => (c.kind === 'and' ? c.args.flatMap(joined) : [c]);
// A spelling with the entry's id right after it is only there to be read.
const isLabel = (c, after) =>
  after?.kind === 'id' &&
  after.op === '=' &&
  c.kind === 'test' &&
  c.op === '=' &&
  c.value.text != null &&
  !c.field.quoted &&
  c.field.name.toLowerCase() === 'entry';

const holds = (c, x) => {
  if (!c) return true;
  if (c.kind === 'and')
    return joined(c).every((a, i, all) => isLabel(a, all[i + 1]) || holds(a, x));
  if (c.kind === 'or') return c.args.some((a) => holds(a, x));
  if (c.kind === 'not') return !holds(c.arg, x);
  const values = held(c.field, x);
  if (c.kind === 'filled') return values.length > 0;
  if (c.kind === 'origin') return values.some((v) => PROV[c.state](v.metadata));
  const hit = values.some((v) => (c.kind === 'id' ? v.id === c.id : matches(v.value, c.value)));
  return c.op === '=' ? hit : values.length > 0 && !hit;
};

const unitOf = (seq) => {
  for (const it of seq.items) {
    if (it.kind === 'unit') return it.unit;
    if (it.kind === 'group') return unitOf(it.alts[0]);
  }
  return null;
};

// How many result places an item takes, the most any alternative does.
const width = (it) =>
  it.kind === 'unit'
    ? 1
    : Math.max(
        ...it.alts.map((a) =>
          a.items.reduce((n, i) => n + (i.alts || i.unit ? width(i) * (i.quant?.min ?? 1) : 0), 0),
        ),
      );

/**
 * Every way `seq` matches in a container's tokens: [{ found, names, all }],
 * `found` the tokens always there and `all` every token an item matched, those
 * in bodies too, as "<token id> <where the item starts>".
 */
const sequences = (seq, container) => {
  const list = container[unitOf(seq)];
  // `at` is the place of the last token matched, `any` when nothing holds the
  // next one to the place after it.
  let states = [{ at: -1, any: true, found: [], names: {}, all: [] }];
  const once = (it, s) => {
    if (it.kind === 'group')
      return it.alts.flatMap((a) =>
        run(a.items, { ...s, found: [] }).map((r) => {
          const found = [...r.found];
          while (found.length < width(it)) found.push(found.at(-1));
          return { ...r, found: [...s.found, ...found] };
        }),
      );
    return list.flatMap((x, i) => {
      if (s.any ? i <= s.at : i !== s.at + 1) return [];
      // A morpheme next to another is in its word.
      if (!s.any && s.at >= 0 && x.word !== list[s.at].word) return [];
      if (!holds(it.cond, x)) return [];
      return bodies(it.parts || [], x).map(({ names, all }) => ({
        at: i,
        any: false,
        found: [...s.found, x],
        names: { ...s.names, ...names, ...(it.name ? { [it.name]: x } : {}) },
        all: [...s.all, `${x.id} ${it.start}`, ...all],
      }));
    });
  };
  const repeat = (it, s) => {
    const { min, max } = it.quant ?? { min: 1, max: 1 };
    const out = [];
    let now = [{ ...s, any: s.any || it.loose }];
    for (let n = 0; n <= (max ?? 16) && now.length; n += 1) {
      if (n >= min) out.push(...now);
      now = now.flatMap((x) =>
        once(it, x).map((r) => ({
          ...r,
          found: n < min ? r.found : x.found,
          names: n > 0 ? x.names : r.names,
        })),
      );
    }
    return out;
  };
  const run = (items, s) =>
    items.reduce(
      (acc, it) =>
        it.kind === 'first'
          ? acc.map((x) => ({ ...x, any: false }))
          : it.kind === 'last'
            ? acc.filter((x) => x.any || x.at === list.length - 1)
            : acc.flatMap((x) => repeat(it, x)),
      [s],
    );
  states = run(seq.items, states[0]);
  return states;
};

// The names each way of finding every part of a body gives, with `all` that
// is matched by the ways that give them.
const bodies = (parts, x) =>
  parts.reduce(
    (acc, p) => {
      const lone = p.items[0];
      const there = everyWay(lone.absent ? { ...p, items: [{ ...lone, absent: false }] } : p, x);
      if (lone.absent) return there.length ? [] : acc;
      const ways = new Map();
      for (const w of there) {
        const key = JSON.stringify(idsOf(w.names));
        if (!ways.has(key)) ways.set(key, { names: w.names, all: new Set() });
        for (const id of w.all) ways.get(key).all.add(id);
      }
      return acc.flatMap((a) =>
        [...ways.values()].map(({ names, all }) => ({
          names: { ...a.names, ...names },
          all: [...a.all, ...all],
        })),
      );
    },
    [{ names: {}, all: [] }],
  );
const idsOf = (names) => Object.entries(names).map(([k, v]) => [k, v.id]);

// A lone group's alternatives may each be of their own unit.
const everyWay = (seq, container) => {
  const [only] = seq.items;
  if (seq.items.length === 1 && only.kind === 'group' && !only.quant)
    return only.alts.flatMap((a) => everyWay(a, container));
  return sequences(seq, container);
};

// Where the items start that only fill a gap: `w[]*` between two words. They
// are not marked, unless the pattern looks for no other word or morpheme.
const gapsIn = (seq) => {
  const items = [];
  const walk = (s, repeated) => {
    for (const it of s.items) {
      if (it.absent || !(it.unit || it.alts)) continue;
      const again = repeated || it.quant != null;
      for (const inner of [...(it.alts ?? []), ...(it.parts ?? [])]) walk(inner, again);
      if (it.unit && it.unit !== 's')
        items.push({ start: it.start, gap: again && !it.cond && !it.parts && !it.name });
    }
  };
  walk(seq, false);
  const gaps = items.filter((it) => it.gap);
  return new Set(gaps.length < items.length ? gaps.map((it) => String(it.start)) : []);
};

const keyValues = (key, way, doc) =>
  key.doc ? [{ id: doc.id, value: doc.name }] : held(key.field, way.names[key.name]);

/**
 * { total, sentences, byDoc: Map(document id, n), results: Set, rows, named,
 *   matched }
 * for a parsed pattern. `rows` is `count by`: [[key values], count]. `named`
 * is what each name matched, and under '' the pattern's first item: a map from
 * name to a set of token ids. `matched` is
 * every token marked, with the item, as "<token id> <where the item starts>".
 */
export const readByHand = (tree, documents) => {
  const results = new Set();
  const byDoc = new Map();
  const sentences = new Set();
  const perKey = new Map();
  const named = new Map();
  const matched = new Set();
  const note = (name, id) => {
    if (!named.has(name)) named.set(name, new Set());
    named.get(name).add(id);
  };
  const gaps = gapsIn(tree.seq);
  const longest = width({ alts: [tree.seq] });
  for (const doc of documents) {
    for (const s of doc.sentences) {
      const sentence = { ...s, unit: 's' };
      // An ignored token is no word.
      sentence.w = s.words.filter((w) => !w.ignored).map((w) => ({ ...w, unit: 'w' }));
      for (const w of sentence.w)
        w.m = w.morphemes.map((m) => ({
          ...m,
          unit: 'm',
          word: w.id,
          surface: w.surface,
          alone: w.morphemes.length === 1,
        }));
      sentence.m = sentence.w.flatMap((w) => w.m);
      const tops = everyWay(tree.seq, { ...sentence, s: [sentence] });
      for (const way of tops) {
        while (way.found.length < longest) way.found.push(way.found.at(-1));
        const kept = tree.where.every((w) => {
          if (w.kind === 'compare') {
            const [l, r] = [w.left, w.right].map((x) => held(x.field, way.names[x.name]));
            return l.some((a) =>
              r.some(
                (b) => (a.value.normalize('NFC') === b.value.normalize('NFC')) === (w.op === '='),
              ),
            );
          }
          const value = w.field
            ? doc.metadata[
                Object.keys(doc.metadata).find(
                  (k) => k.toLowerCase() === w.field.name.toLowerCase(),
                )
              ]
            : doc.name;
          return Boolean(value) && matches(value, w.value) === (w.op === '=');
        });
        if (!kept) continue;
        const id = way.found.map((x) => x.id).join(' ');
        if (!results.has(id)) byDoc.set(doc.id, (byDoc.get(doc.id) ?? 0) + 1);
        results.add(id);
        sentences.add(s.id);
        for (const x of way.all) if (!gaps.has(x.split(' ')[1])) matched.add(x);
        note('', way.found[0].id);
        for (const [name, x] of Object.entries(way.names)) note(name, x.id);
        const combos = (tree.output?.keys || []).reduce(
          (acc, k) => acc.flatMap((a) => keyValues(k, way, doc).map((v) => [...a, v])),
          [[]],
        );
        for (const c of combos) {
          const row = JSON.stringify(c.map((v) => v.id ?? v.value));
          if (!perKey.has(row)) perKey.set(row, new Set());
          perKey.get(row).add(id);
        }
      }
    }
  }
  return {
    total: results.size,
    sentences: sentences.size,
    byDoc,
    results,
    rows: [...perKey].map(([k, v]) => [JSON.parse(k), v.size]),
    named,
    matched,
  };
};
