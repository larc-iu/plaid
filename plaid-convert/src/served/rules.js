// The rules core enforces on the rows an import writes, over a plan's rows,
// as plaid-core's `plaid.sql.constraints.token` (a token layer's overlap
// mode and a nested layer's containment) and `plaid.sql.constraints.layer`
// (the seven declared rule types) enforce them. Where core exempts a value
// an import set (value-set, max-in-degree, acyclic), every row here is one
// an import set, since a plan is one import.
//
// A port by hand: core's checks are Clojure and run in SQL, so they cannot be
// shared. What holds the port to core is test/planScenarios.js, which the
// parity run (e2e/parity.mjs) checks against a private core every night: the
// overlap modes, a partitioning layer tiled whole, nesting, the rules a
// layer holds from the start (single-span, coextensive, single-link,
// same-ancestor), the closed list's exemption, max-in-degree's and
// acyclic's, and IGT's rules put in force with no repair.
//
// A document's rows, as the plan reader (../planReads.js) holds them:
//
//   {id, tokens: Map layerId -> [token], spans: Map layerId -> [span],
//    relations: Map layerId -> [relation], links: [{id, item, tokens}],
//    tokenById: Map, spanById: Map}
//
// and a layer as `{id, kind: 'token'|'span'|'relation', name, parent}`,
// `parent` a token layer's parent token layer.

import { byString, refused } from './server.js';

const bad = (error) => refused(400, { error });
const conflict = (error) => refused(409, { error });

// ---------------------------------------------------------------------------
// Token layers: overlap modes and nesting

const overlaps = (a, b) => a.begin < b.end && a.end > b.begin;

/** The first of `sorted` (tokens sorted by begin) that overlaps `t`, or null. */
function overlapIn(sorted, t) {
  // The last token beginning before t ends, then back while one may reach t.
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].begin < t.end) lo = mid + 1;
    else hi = mid;
  }
  let maxEnd = -Infinity;
  for (let i = lo - 1; i >= 0; i--) {
    const s = sorted[i];
    if (overlaps(s, t)) return s;
    maxEnd = Math.max(maxEnd, s.end);
    // Tokens of a non-overlapping layer do not overlap each other, so the
    // first one ending at or before t.begin settles it.
    if (s.end <= t.begin && maxEnd <= t.begin) break;
  }
  return null;
}

/**
 * Check a bulk create of `records` ({begin, end, precedence}) on `layer`
 * ({overlapMode}) in a text of `textLength` code points, `existing` the
 * layer's tokens in the document, as core checks one request's tokens.
 */
export function checkBulkTokens(layer, records, existing, textLength) {
  for (const r of records) {
    if (!Number.isInteger(r.begin) || !Number.isInteger(r.end)) {
      throw bad('Token end and begin must be numeric');
    }
    if (r.end - r.begin < 0) throw bad('Token has non-positive extent');
    if (r.begin < 0) throw bad('Token has a negative start index');
    if (r.end > textLength) throw bad('Token ends beyond the end of its associated text');
    if (r.precedence != null && !Number.isInteger(r.precedence)) {
      throw bad('Precedence must either be not supplied or an integer.');
    }
  }
  if (layer.overlapMode === 'non-overlapping') {
    const sorted = [...records].sort((a, b) => a.begin - b.begin || a.end - b.end);
    for (let i = 0; i + 1 < sorted.length; i++) {
      if (overlaps(sorted[i], sorted[i + 1])) throw bad('Tokens in batch overlap each other');
    }
    const old = [...existing].sort((a, b) => a.begin - b.begin);
    for (const r of records) {
      if (overlapIn(old, r)) throw conflict('Bulk-created token overlaps with existing token(s)');
    }
  } else if (layer.overlapMode === 'partitioning') {
    if (existing.length) {
      throw conflict(
        'Partitioning layer already has tokens for this document. Cannot bulk-create.',
      );
    }
    validatePartition(records, 0, textLength);
  }
}

function validatePartition(tokens, lo, hi) {
  if (!tokens.length) {
    if (hi > lo) throw bad('Partitioning requires tokens covering the entire extent');
    return;
  }
  const sorted = [...tokens].sort((a, b) => a.begin - b.begin);
  if (sorted[0].begin !== lo) throw bad("Partition must start at the extent's begin");
  if (sorted.at(-1).end !== hi) throw bad("Partition must end at the extent's end");
  for (let i = 0; i + 1 < sorted.length; i++) {
    if (sorted[i].end !== sorted[i + 1].begin) {
      throw bad('Partition requires contiguous tokens (no gaps or overlaps)');
    }
  }
  for (const t of sorted) {
    if (t.begin === t.end) throw bad('Zero-width tokens are not allowed in partitioning mode');
  }
}

/** Every record of a nested layer inside some token of `parents`. */
export function checkNesting(records, parents) {
  const sorted = [...parents].sort((a, b) => a.begin - b.begin);
  const begins = sorted.map((p) => p.begin);
  const maxEnds = [];
  let m = -Infinity;
  for (const p of sorted) maxEnds.push((m = Math.max(m, p.end)));
  for (const r of records) {
    if (r.begin === r.end) throw bad('Zero-width tokens are not allowed on nested token layers');
    let lo = 0;
    let hi = begins.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (begins[mid] <= r.begin) lo = mid + 1;
      else hi = mid;
    }
    if (!(lo > 0 && maxEnds[lo - 1] >= r.end)) {
      throw bad('Token is not contained within any parent-layer token');
    }
  }
}

// ---------------------------------------------------------------------------
// Declared rules

const KINDS = {
  'max-in-degree': { kinds: ['relation'], params: ['max'] },
  acyclic: { kinds: ['relation'], params: ['self-loops', 'except-values'] },
  'same-ancestor': { kinds: ['relation'], params: ['token-layer'] },
  'single-span': { kinds: ['span'], params: ['join-with'] },
  'value-set': { kinds: ['span', 'relation'], params: ['values', 'delimiters', 'parts'] },
  coextensive: { kinds: ['token'], params: [] },
  'single-link': { kinds: ['token'], params: [] },
};

const isBlank = (s) => typeof s === 'string' && s.trim() === '';

/**
 * A declared list checked as core's `validate-list` checks it, in the stored
 * shape. `layers` is every layer by id, which a same-ancestor rule's token
 * layer is looked up in.
 */
export function validateList(kind, layer, constraints, layers) {
  if (!(layers instanceof Map)) throw new Error('validateList needs the layers by id');
  if (!Array.isArray(constraints)) throw bad('constraints must be a list.');
  const types = constraints.map((c) => c?.type);
  const dup = types.find((t, i) => types.indexOf(t) !== i);
  if (dup !== undefined) throw bad(`The list names ${dup} twice.`);
  return constraints.map((c, i) => {
    const where = `Constraint ${i + 1}`;
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      throw bad('Each constraint must be an object.');
    }
    const t = c.type;
    if (typeof t !== 'string') throw bad(`${where} has no type.`);
    const spec = KINDS[t];
    if (!spec?.kinds.includes(kind)) {
      throw bad(
        `${where}: a ${kind} layer cannot carry a ${t} constraint${spec ? '' : ' (unknown type)'}.`,
      );
    }
    const unknown = Object.keys(c).filter((k) => k !== 'type' && !spec.params.includes(k));
    if (unknown.length) {
      throw bad(`${where} (${t}) has unknown keys: ${unknown.sort().join(', ')}.`);
    }
    if (t === 'max-in-degree' && !(Number.isInteger(c.max) && c.max >= 1)) {
      throw bad(`${where} (max-in-degree) needs max, an integer of at least 1.`);
    }
    if (t === 'same-ancestor') {
      const ancestor = layers.get(c['token-layer']);
      if (ancestor?.kind !== 'token' || ancestor.textLayer !== layer.textLayer) {
        throw bad(
          `${where} (same-ancestor) needs token-layer, the id of a token layer on the text layer this relation layer's spans are on.`,
        );
      }
      if (!['partitioning', 'non-overlapping'].includes(ancestor.overlapMode)) {
        throw bad(
          `${where} (same-ancestor): token layer ${c['token-layer']} must be partitioning or non-overlapping.`,
        );
      }
    }
    if (t === 'coextensive' && !layer.parent) {
      throw bad(`${where} (coextensive): the layer has no parent token layer.`);
    }
    if (t === 'single-span' && 'join-with' in c && typeof c['join-with'] !== 'string') {
      throw bad(`${where} (single-span): join-with must be a string.`);
    }
    if (t === 'value-set') {
      const values = c.values;
      if (!Array.isArray(values) || values.some((v) => typeof v !== 'string' || isBlank(v))) {
        throw bad(`${where} (value-set) needs values, a list of non-empty strings.`);
      }
      const delimiters = c.delimiters ?? '';
      if (typeof delimiters !== 'string' || /\s/.test(delimiters)) {
        throw bad(`${where} (value-set): delimiters must be a string with no whitespace.`);
      }
      if (!['all', 'first'].includes(c.parts ?? 'all')) {
        throw bad(`${where} (value-set): parts must be "all" or "first".`);
      }
      return { ...c, values: [...new Set(values)] };
    }
    return c;
  });
}

const violation = (rule, document, at, ids) => ({
  type: rule.type,
  ns: rule.ns ?? null,
  layer: rule.layer,
  params: rule,
  document,
  at,
  ids: [...new Set(ids)].sort(byString),
});

const CHECKS = {
  coextensive(rule, d) {
    const extents = new Set(
      (d.tokens.get(rule.layer.parent) || []).map((t) => `${t.begin}:${t.end}`),
    );
    return (d.tokens.get(rule.layer.id) || [])
      .filter((t) => !extents.has(`${t.begin}:${t.end}`))
      .map((t) => violation(rule, d.id, t.id, [t.id]));
  },
  'single-link'(rule, d) {
    const own = new Set((d.tokens.get(rule.layer.id) || []).map((t) => t.id));
    const byToken = new Map();
    for (const l of d.links) {
      if (l.tokens.length !== 1 || !own.has(l.tokens[0])) continue;
      if (!byToken.has(l.tokens[0])) byToken.set(l.tokens[0], []);
      byToken.get(l.tokens[0]).push(l.id);
    }
    return [...byToken]
      .filter(([, ls]) => ls.length > 1)
      .map(([t, ls]) => violation(rule, d.id, t, ls));
  },
  'single-span'(rule, d) {
    const byToken = new Map();
    for (const s of d.spans.get(rule.layer.id) || []) {
      for (const t of s.tokens) {
        if (!byToken.has(t)) byToken.set(t, []);
        byToken.get(t).push(s.id);
      }
    }
    return [...byToken]
      .filter(([, ss]) => new Set(ss).size > 1)
      .map(([t, ss]) => violation(rule, d.id, t, ss));
  },
  // Every row of a plan is one an import set: exempt.
  'value-set': () => [],
  'max-in-degree': () => [],
  acyclic: () => [],
  'same-ancestor'(rule, d) {
    const anc = [...(d.tokens.get(rule['token-layer']) || [])].sort((a, b) => a.begin - b.begin);
    const ancestor = (place) => {
      let best = null;
      for (const t of anc) {
        if (t.begin <= place && t.end > t.begin) best = t;
        if (t.begin > place) break;
      }
      return best && place < best.end ? best.begin : null;
    };
    const place = (spanId) =>
      Math.min(...d.spanById.get(spanId).tokens.map((t) => d.tokenById.get(t).begin));
    const out = [];
    for (const r of d.relations.get(rule.layer.id) || []) {
      const a = ancestor(place(r.source));
      const b = ancestor(place(r.target));
      if (a !== null && b !== null && a !== b) out.push(violation(rule, d.id, null, [r.id]));
    }
    return out;
  },
};

/**
 * Every violation of `rule` (a constraint with `layer`, and `ns` where it is
 * declared, beside it) in the rows of `docs`.
 */
export const checkRule = (docs, rule) => docs.flatMap((d) => CHECKS[rule.type](rule, d));

/**
 * The value-set rule `rule` (`{values, delimiters, parts}`) over layer
 * `layer`'s values, as core's refused-values answers it: `{count,
 * valueCount, values}`, `layers` every layer by id (validateList). Every
 * value of a plan is one an import set, which the rule exempts: none is
 * refused.
 */
export function refusedValues(layer, rule, layers) {
  validateList(layer.kind, layer, [{ ...rule, type: 'value-set' }], layers);
  return { count: 0, valueCount: 0, values: [] };
}

const PHRASES = {
  'single-span': (v, ln) => `A token has ${v.ids.length} values in ${ln} (at most 1 is allowed).`,
  'single-link': (v, ln) =>
    `A token of ${ln} has ${v.ids.length} vocabulary links (at most 1 is allowed).`,
  coextensive: (v, ln, nameOf) =>
    `A token of ${ln} does not have the extent of any token of "${nameOf(v.layer.parent)}".`,
};

/** A violation as core's refusal lists it, in core's own (kebab) keys. */
const wire = (v) => ({
  constraint: v.type,
  namespace: v.ns,
  layer: v.layer.id,
  'layer-name': v.layer.name,
  document: v.document ?? null,
  at: v.at ?? null,
  ids: v.ids,
});

/** A violation as a check's answer lists it, camel-cased as the client reads it. */
const asListed = ({ 'layer-name': layerName, ...v }) => {
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] = x;
    if (k === 'layer') out.layerName = layerName;
  }
  return out;
};

const dedupe = (vs) => {
  const seen = new Map();
  for (const v of vs) {
    const k = JSON.stringify([v.type, v.ns, v.layer.id, v.ids]);
    if (!seen.has(k)) seen.set(k, v);
  }
  return [...seen.values()];
};

/**
 * What core's check of `rules` on `layer` answers over `docs`:
 * `{violations, violationCount}`, the first `limit` violations listed.
 */
export function checkAnswer(docs, layer, rules, limit = 100) {
  const all = dedupe(rules.flatMap((c) => checkRule(docs, { ...c, ns: null, layer })));
  return {
    violations: all.slice(0, limit).map((v) => asListed(wire(v))),
    violationCount: all.length,
  };
}

/**
 * The 422 core refuses a write with when `vs` (violations) are what it
 * leaves, `nameOf(id)` naming a token layer.
 */
export function constraintRefusal(vs, nameOf) {
  const all = dedupe(vs);
  const first = all[0];
  const ln = `"${first.layer.name}"`;
  const phrase = PHRASES[first.type];
  return refused(422, {
    error: phrase ? phrase(first, ln, nameOf) : `A rule of ${ln} is broken.`,
    violations: all.slice(0, 100).map(wire),
    'violation-count': all.length,
  });
}
