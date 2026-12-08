// The rules core enforces on the rows an import writes, as plaid-core's
// `plaid.sql.constraints.token` (a token layer's overlap mode and a nested
// layer's containment) and `plaid.sql.constraints.layer` (the seven declared
// rule types) enforce them. Each check here reads the stand-in's rows the
// way the core's reads its tables. Where core exempts a value an import set
// (value-set, max-in-degree, acyclic), the row's `byImport` mark says so.

import { refusal } from '../../../plaid-client-js/src/testing.js';

export const bad = (message, extra = {}) => refusal(400, { error: message, ...extra });
export const conflict = (message, extra = {}) => refusal(409, { error: message, ...extra });
export const notFound = (message) => refusal(404, { error: message });

// ---------------------------------------------------------------------------
// Token layers: overlap modes and nesting

const overlaps = (a, b) => a.begin < b.end && a.end > b.begin;

/** The first of `existing` (sorted by begin) that overlaps `t`, or null. */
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
 * Check a bulk create of `records` ({begin, end}) on `layer` in a text of
 * `textLength` code points, `existing` the layer's tokens in the document.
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

const isBlank = (s) => typeof s === 'string' && s.trim() === '' && s.length >= 0;

/** A declared list checked as `validate-list` checks it, in the stored shape. */
export function validateList(kind, layer, constraints) {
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
    if (unknown.length)
      throw bad(`${where} (${t}) has unknown keys: ${unknown.sort().join(', ')}.`);
    if (t === 'max-in-degree' && !(Number.isInteger(c.max) && c.max >= 1)) {
      throw bad(`${where} (max-in-degree) needs max, an integer of at least 1.`);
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
    if (t === 'acyclic' || t === 'same-ancestor') {
      // Their parameters are checked by core against the stored layers too
      // (a token layer of the project for same-ancestor). The stand-in
      // takes them as sent.
    }
    return c;
  });
}

// What JavaScript's String.prototype.trim trims, as core's js-trim.
const jsTrim = (s) => s.trim();

const splitParts = (v, delimiters) => {
  if (!delimiters) return [v];
  const ds = new Set([...delimiters]);
  const out = [];
  let cur = '';
  for (const ch of v) {
    if (ds.has(ch)) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
};

/** A function from a stored value to null (allowed) or `{parts}` refused. */
function valueChecker(c) {
  const delimiters = c.delimiters ?? '';
  const first = (c.parts ?? 'all') === 'first';
  const allowed = new Set(
    first ? c.values.map((v) => jsTrim(splitParts(v, delimiters)[0])) : c.values,
  );
  return (v) => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string') return { parts: [] };
    if (jsTrim(v) === '') return null;
    if (first) {
      const p = jsTrim(splitParts(v, delimiters)[0]);
      return allowed.has(p) ? null : { parts: [p] };
    }
    const badParts = splitParts(v, delimiters)
      .map(jsTrim)
      .filter((p) => !(p && allowed.has(p)));
    return badParts.length ? { parts: badParts } : null;
  };
}

const machineUnverified = (m) =>
  m?.prov != null && m.prov !== 'contributed' && m.provConfirmed !== true;

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const violation = (rule, document, at, ids, extra = {}) => ({
  type: rule.type,
  ns: rule.ns,
  layer: rule.layer,
  params: rule,
  document,
  at,
  ids: [...new Set(ids)].sort(byString),
  ...extra,
});

/**
 * Every violation of `rule` (a constraint with `ns` and `layer` beside it) in
 * the rows of documents `docs` (all of the layer's project when null).
 */
export function checkRule(S, rule, docs) {
  const layer = rule.layer;
  const docIds =
    docs ?? [...S.documents.values()].filter((d) => d.project === layer.project).map((d) => d.id);
  const out = [];
  for (const docId of docIds) {
    const ix = S.docIndex.get(docId);
    if (!ix) continue;
    out.push(...CHECKS[rule.type](S, rule, ix, docId));
  }
  return out;
}

const tokensOf = (S, ix, layerId) => (ix.tokens.get(layerId) || []).map((id) => S.tokens.get(id));

const CHECKS = {
  coextensive(S, rule, ix, doc) {
    const extents = new Set(tokensOf(S, ix, rule.layer.parent).map((t) => `${t.begin}:${t.end}`));
    return tokensOf(S, ix, rule.layer.id)
      .filter((t) => !extents.has(`${t.begin}:${t.end}`))
      .map((t) => violation(rule, doc, t.id, [t.id]));
  },
  'single-link'(S, rule, ix, doc) {
    const byToken = new Map();
    for (const linkId of ix.links) {
      const l = S.links.get(linkId);
      if (l.tokens.length !== 1) continue;
      const t = S.tokens.get(l.tokens[0]);
      if (t.layer !== rule.layer.id) continue;
      if (!byToken.has(t.id)) byToken.set(t.id, []);
      byToken.get(t.id).push(l.id);
    }
    return [...byToken]
      .filter(([, ls]) => ls.length > 1)
      .map(([t, ls]) => violation(rule, doc, t, ls));
  },
  'single-span'(S, rule, ix, doc) {
    const byToken = new Map();
    for (const spanId of ix.spans.get(rule.layer.id) || []) {
      for (const t of S.spans.get(spanId).tokens) {
        if (!byToken.has(t)) byToken.set(t, []);
        byToken.get(t).push(spanId);
      }
    }
    return [...byToken]
      .filter(([, ss]) => new Set(ss).size > 1)
      .map(([t, ss]) => violation(rule, doc, t, ss));
  },
  'value-set'(S, rule, ix, doc) {
    const kind = rule.layer.kind;
    const table = kind === 'span' ? S.spans : S.relations;
    const ids = (kind === 'span' ? ix.spans : ix.relations).get(rule.layer.id) || [];
    const problem = valueChecker(rule);
    const out = [];
    for (const id of ids) {
      const row = table.get(id);
      const p = problem(row.value);
      if (!p || row.byImport || machineUnverified(row.metadata)) continue;
      out.push(violation(rule, doc, id, [id], { value: row.value, parts: p.parts }));
    }
    return out;
  },
  'max-in-degree'(S, rule, ix, doc) {
    const heads = new Map();
    for (const id of ix.relations.get(rule.layer.id) || []) {
      const r = S.relations.get(id);
      if (r.byImport) continue;
      if (!heads.has(r.target)) heads.set(r.target, []);
      heads.get(r.target).push(id);
    }
    return [...heads]
      .filter(([, rs]) => rs.length > rule.max)
      .map(([t, rs]) => violation(rule, doc, t, rs, { count: rs.length }));
  },
  acyclic(S, rule, ix, doc) {
    const except = new Set(rule['except-values'] || []);
    const counted = (r) => !(typeof r.value === 'string' && except.has(r.value));
    const out = [];
    const edges = [];
    for (const id of ix.relations.get(rule.layer.id) || []) {
      const r = S.relations.get(id);
      if (r.byImport || !counted(r)) continue;
      if (r.source === r.target) {
        if (rule['self-loops'] !== true) out.push(violation(rule, doc, null, [id]));
      } else edges.push(r);
    }
    // A cycle: an edge whose target reaches its source.
    const next = new Map();
    for (const e of edges) {
      if (!next.has(e.source)) next.set(e.source, []);
      next.get(e.source).push(e);
    }
    const reaches = (from, to) => {
      const seen = new Set([from]);
      const stack = [from];
      while (stack.length) {
        const n = stack.pop();
        if (n === to) return true;
        for (const e of next.get(n) || []) {
          if (!seen.has(e.target)) {
            seen.add(e.target);
            stack.push(e.target);
          }
        }
      }
      return false;
    };
    const onCycle = edges.filter((e) => reaches(e.target, e.source)).map((e) => e.id);
    if (onCycle.length) out.push(violation(rule, doc, null, onCycle));
    return out;
  },
  'same-ancestor'(S, rule, ix, doc) {
    const anc = tokensOf(S, ix, rule['token-layer']).sort((a, b) => a.begin - b.begin);
    const ancestor = (place) => {
      let best = null;
      for (const t of anc) {
        if (t.begin <= place && t.end > t.begin) best = t;
        if (t.begin > place) break;
      }
      return best && place < best.end ? best.begin : null;
    };
    const place = (spanId) =>
      Math.min(...S.spans.get(spanId).tokens.map((t) => S.tokens.get(t).begin));
    const out = [];
    for (const id of ix.relations.get(rule.layer.id) || []) {
      const r = S.relations.get(id);
      const a = ancestor(place(r.source));
      const b = ancestor(place(r.target));
      if (a !== null && b !== null && a !== b) out.push(violation(rule, doc, null, [id]));
    }
    return out;
  },
};

const PHRASES = {
  'single-span': (v, ln) => `A token has ${v.ids.length} values in ${ln} (at most 1 is allowed).`,
  'single-link': (v, ln) =>
    `A token of ${ln} has ${v.ids.length} vocabulary links (at most 1 is allowed).`,
  coextensive: (v, ln, S) =>
    `A token of ${ln} does not have the extent of any token of "${S.tokenLayers.get(v.layer.parent)?.name}".`,
  'value-set': (v, ln) => {
    if (typeof v.value !== 'string') {
      return `A value in ${ln} is not text, and only listed values are allowed.`;
    }
    if (!v.parts.length || (v.parts.length === 1 && v.parts[0] === v.value)) {
      return `"${v.value}" is not in the list of values for ${ln}.`;
    }
    return `"${v.value}" is not allowed in ${ln}: ${v.parts.map((p) => `"${p}"`).join(', ')} ${
      v.parts.length === 1 ? 'is' : 'are'
    } not in its list of values.`;
  },
  'max-in-degree': (v, ln) =>
    `A span is the target of ${v.count} relations in ${ln} (at most ${v.params.max} ${
      v.params.max === 1 ? 'is' : 'are'
    } allowed).`,
};

/** A violation as core's answer lists it, in core's own (kebab) keys. */
export const wire = (v) => ({
  constraint: v.type,
  namespace: v.ns,
  layer: v.layer.id,
  'layer-name': v.layer.name,
  document: v.document ?? null,
  at: v.at ?? null,
  ids: v.ids,
  ...(v.type === 'value-set' ? { value: v.value, parts: v.parts } : {}),
});

const dedupe = (vs) => {
  const seen = new Map();
  for (const v of vs) {
    const k = JSON.stringify([v.type, v.ns, v.layer.id, v.ids]);
    if (!seen.has(k)) seen.set(k, v);
  }
  return [...seen.values()];
};

/** `{error, violations, violation-count}` for `vs`, the first `limit` listed, as core sends it. */
export function violationBody(S, vs, limit = 100) {
  const all = dedupe(vs);
  const first = all[0];
  const ln = `"${first.layer.name}"`;
  const phrase = PHRASES[first.type];
  return {
    error: phrase ? phrase(first, ln, S) : `A rule of ${ln} is broken.`,
    violations: all.slice(0, limit).map(wire),
    'violation-count': all.length,
  };
}

/** The 422 a write the rules refuse gets. */
export function constraintRefusal(S, vs) {
  const body = violationBody(S, vs);
  return refusal(422, body);
}
