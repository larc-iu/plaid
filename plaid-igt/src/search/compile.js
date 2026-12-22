// A parsed pattern (parser.js) and a project (target.js) to core queries.
//
// What is found is the distinct combination of the top-level items that are
// always there (an item's first `min` copies). Each is a variable ?r1, ?r2,
// ... in every query, and every count is a count of those variables by name,
// never core's plain count, which also counts whatever else a query binds.
//
// How the parts are written, and why:
//   - A body part is a condition on its container: "there is one", written
//     as a negation of its negation. So it binds nothing, multiplies
//     nothing, and core reads from the container down. Joined the other way,
//     from a morpheme up to its word, core reads half a document's words for
//     each. A part with a name that `where` or `count by` uses is joined,
//     since its match is needed.
//   - A condition is written the same way, except an exact value of a field
//     or an entry on a token alone, which is joined: its index is the way in.
//     Joined in a sequence, a common value is read again for every neighbour.
//   - The sentences of the results are counted as the sentences there is one
//     in, whatever finds the results.
//   - Alternatives in brackets, in a body and under ! need no `or`: with
//     negations an `or` is a conjunction. Alternatives and repetitions that
//     are joined are written out, one group of an `or` for each.
//   - Two or more joined tokens are held to their sentence, which both means
//     what the language says and gives core a near container to go by.
//   - A token the project ignores is no word, so words are the word tokens
//     with a surface that is not ignored, and those next to each other, first
//     or last are the ones with no other word between, before or after. Core's
//     `precedes`, `first-in` and `last-in` go by every token of the layer.
//   - Morphemes next to each other, or in one run, are of one word, whatever
//     holds them. `..` alone goes on to the next word.

import { listOf, t } from '../../../plaid-ui/src/lib/i18n.js';
import { PROV } from '../../../plaid-convert/src/client/provenance.js';
import { eachOf, isChoice, unitsOf } from './check.js';
import { code, errorAt } from './errors.js';
import { FILLED, formlessAlone, metadataSpec } from './formQueries.js';
import { BUILT_IN_FIELDS, fieldName } from './literals.js';
import { parse } from './parser.js';
import { fieldNamed } from './target.js';
import { valueSpec } from './values.js';

/** The most rows and groups core answers with. */
const ROW_CAP = 100000;
/** The most ways a pattern's alternatives and repetitions may combine, when the
 * server does not say (GET /info query-branches). */
const BRANCH_CAP = 128;

/** What one query may hold, each short of where the statement core writes is
 * more than SQLite takes: clauses in all (from about 4,000), tables in one
 * join (64), and conditions one after another, those they are nested in
 * counted too (from about 700). */
const CLAUSE_CAP = 3500;
const TABLE_CAP = 40;
const CHAIN_CAP = 400;

/** The unit items of a sequence that can match, in the order written: those in
 * bodies and in parentheses too, and none under !. */
const unitItemsOf = (seq) =>
  seq.items.flatMap((it) => {
    if (it.absent) return [];
    if (it.kind === 'unit') return [it, ...(it.parts || []).flatMap(unitItemsOf)];
    return it.kind === 'group' ? it.alts.flatMap(unitItemsOf) : [];
  });

/** The string offset of each character of `text`, and its length: the parser
 * goes by characters. */
const offsetsIn = (text) => {
  const out = [0];
  for (const c of text) out.push(out.at(-1) + c.length);
  return out;
};

/**
 * Compile `src` for a project. `limits` is the server's (client.server.limits()).
 * Throws a SearchPatternError. Returns a plan:
 *
 *   kind        'hits', 'count' or 'values'
 *   results     the result variables, in order
 *   shows       for each, {[unit]: {fields: [{id, name}], form, entry}}: what
 *               its brackets name
 *   units       the units the results are of
 *   byDoc()     rows [document id, results]
 *   sentences() one row [sentences], or null when a result is a sentence
 *   hits(ids)   rows [document id, ...result ids], of the documents given or all
 *   elements    the items that can match, bodies' items too and none under !,
 *               in the order they are written: [{ unit, start, end, container,
 *               fields, form, entry }]. `start` and `end` are where the item
 *               stands in the pattern (string offsets, its name left out),
 *               `container` says that it has a body and no brackets, and the
 *               rest is what its brackets name, as in `shows`
 *   placed      for each result, {[unit]: index in `elements`}, where that
 *               result is always the one element
 *   marks()     { elements, queries(ids) }: the elements whose matches the
 *               results do not tell, by index, and for each a query of rows
 *               [document id, matched id] in the documents given. An element
 *               can have several
 *   values()    for `count by`: { queries: [{query, columns}], keys }. A query
 *               answers rows [...key columns, results], or, when `distinct`
 *               is set, [...key columns, ...result ids], to count here.
 *
 * With `change` ({ name }, one of targetChoices(), targets.js), the plan is
 * for changing what that item matches:
 *
 *   targets()   one query: rows [document id, matched id], each once
 *   reads       { layers, document }: the fields' layer ids the pattern reads,
 *               and whether it reads the document's name or fields
 */
export function compileSearch(src, target, { limits, change = null } = {}) {
  const tree = parse(src);
  const branchCap = limits?.queryBranches ?? BRANCH_CAP;
  const depthCap = limits?.queryClauseDepth ?? Infinity;
  const fail = (at, message) => {
    throw errorAt(src, at, message);
  };

  let counter = 0;
  const fresh = (letter) => {
    counter += 1;
    return `?${letter}${counter}`;
  };

  // ---- the project's part: units and fields ----

  const layerOf = (it) => {
    const id = target.layers[it.unit];
    if (id) return id;
    return fail(
      it.at,
      {
        s: () => t('This project has no sentences'),
        w: () => t('This project has no words'),
        m: () => t('This project has no morphemes'),
      }[it.unit](),
    );
  };

  // Whether the project ignores tokens of the item's layer, and the clause
  // that `v` is none of them.
  const ignores = (it) => it.unit === 'w' && Boolean(target.wordValue);
  const isWord = (v) => ['token', v, { value: target.wordValue }];

  // The unit's fields as a pattern writes them.
  const fieldList = (unit) => [
    ...(unit === 's' ? [] : ['form', ...(target.lexicon ? ['entry'] : [])]),
    ...target.fields[unit].map((f) => fieldName(f.name)),
  ];

  const UNIT_FIELDS = {
    s: (v) => t('A sentence has no field {name}. The fields of a sentence are {fields}', v),
    w: (v) => t('A word has no field {name}. The fields of a word are {fields}', v),
    m: (v) => t('A morpheme has no field {name}. The fields of a morpheme are {fields}', v),
  };

  // The layers of the fields the pattern reads.
  const fieldsRead = new Set();

  // { kind: 'form' } | { kind: 'entry' } | { kind: 'span', id, name }
  const resolveField = (f, unit) => {
    const bare = !f.quoted && f.name.toLowerCase();
    if (unit !== 's' && BUILT_IN_FIELDS.includes(bare)) {
      if (bare === 'entry' && !target.lexicon) fail(f.at, t('This project has no lexicon'));
      return { kind: bare };
    }
    const { field, many } = fieldNamed(target.fields[unit], f.name);
    if (field) {
      fieldsRead.add(field.id);
      return { kind: 'span', ...field };
    }
    const names = fieldList(unit);
    const v = { name: code(f.name), fields: listOf(names.map(code)) };
    if (many) fail(f.at, t('More than one field is named {name}. The fields here are {fields}', v));
    if (!names.length) fail(f.at, t('A sentence has no fields in this project'));
    return fail(f.at, UNIT_FIELDS[unit](v));
  };

  const documentField = (f) => {
    const list = target.documentFields.map((name) => ({ name }));
    const { field, many } = fieldNamed(list, f.name);
    if (field) return field.name;
    const v = { name: code(f.name), fields: listOf(list.map((x) => code(fieldName(x.name)))) };
    if (many) fail(f.at, t('More than one field is named {name}. The fields here are {fields}', v));
    if (!list.length) fail(f.at, t('Documents have no fields in this project'));
    return fail(f.at, t('Documents have no field {name}. The document fields are {fields}', v));
  };

  // ---- conditions ----

  const not = (...clauses) => ['not', ...clauses];
  // "There is one" of any of these alternatives, each a list of clauses.
  const some = (...alts) => not(...alts.map((c) => not(...c)));

  const spanOn = (v, layer, extra) => {
    const s = fresh('s');
    return {
      s,
      clauses: [
        ['span', s, { layer, ...extra }],
        ['covers', s, v],
      ],
    };
  };
  const formless = (v, spec) =>
    formlessAlone(target.layers.m, spec, { var: fresh('d') }, { token: v, prefix: fresh('f') });
  const hasForm = (v, spec) => ['token', v, { metadata: { form: metadataSpec(spec) } }];

  // The provenance of what `base` finds, `has(metadata)` a clause on the
  // entity that carries it, as the clients' provState reads it.
  const provClauses = (state, base, has) => {
    const marked = has({ [PROV.key]: FILLED });
    const confirmed = has({ [PROV.confirmedKey]: true });
    const contributed = has({ [PROV.key]: { literal: PROV.CONTRIBUTED } });
    return [
      ...base,
      ...{
        human: [not(marked)],
        verified: [marked, confirmed],
        contributed: [contributed, not(confirmed)],
        // Any other `prov` reads as a machine's.
        machine: [marked, not(contributed), not(confirmed)],
        checked: [not(marked, not(confirmed))],
      }[state],
    ];
  };

  /** The alternatives, each a list of clauses, that make a test true of `v`. */
  const testAlternatives = (c, v, unit) => {
    const f = resolveField(c.field, unit);
    const spec = c.kind === 'test' ? valueSpec(c.value) : FILLED;
    const differs = c.kind === 'test' && c.op === '!=';
    if (f.kind === 'span') {
      const { s, clauses } = spanOn(v, f.id, { value: differs ? FILLED : spec });
      if (c.kind === 'origin')
        return [provClauses(c.state, clauses, (metadata) => ['span', s, { metadata }])];
      return [differs ? [...clauses, not(['span', s, { value: spec }])] : clauses];
    }
    if (f.kind === 'entry') {
      if (c.kind === 'origin') {
        const l = fresh('l');
        const e = fresh('e');
        const base = [
          ['vocab', e, {}],
          ['link', l, {}],
          ['link-item', l, e],
          ['link-token', l, v],
        ];
        return [provClauses(c.state, base, (metadata) => ['link', l, { metadata }])];
      }
      const linked = (constraint) => {
        const e = fresh('e');
        return [
          ['vocab', e, constraint],
          ['vocab-link', v, e],
        ];
      };
      if (differs) return [[...linked({}), not(...linked({ form: spec }))]];
      return [linked(c.kind === 'filled' ? {} : { form: spec })];
    }
    const onToken = (metadata) => ['token', v, { metadata }];
    if (unit === 'w') {
      if (c.kind === 'origin') return [provClauses(c.state, [], onToken)];
      const matches = ['token', v, { value: spec }];
      return [[differs ? not(matches) : matches]];
    }
    if (c.kind === 'origin')
      return [
        provClauses(c.state, [hasForm(v, FILLED)], onToken),
        provClauses(c.state, formless(v, FILLED), onToken),
      ];
    if (differs)
      return [
        [hasForm(v, FILLED), not(hasForm(v, spec))],
        [...formless(v, FILLED), not(['token', v, { value: spec }])],
      ];
    return [[hasForm(v, spec)], formless(v, spec)];
  };

  const isExact = (c, unit) =>
    c.kind === 'test' &&
    c.op === '=' &&
    c.value.text != null &&
    resolveField(c.field, unit).kind !== 'form';
  const onWord = (c, unit) => unit === 'w' && resolveField(c.field, unit).kind === 'form';

  // Clauses that hold when a condition does.
  const holds = (c, v, unit, join = true) => {
    if (!c) return [];
    if (c.kind === 'and') return c.args.flatMap((a) => holds(a, v, unit, join));
    if (c.kind === 'or') return [not(...c.args.flatMap((a) => fails(a, v, unit)))];
    if (c.kind === 'not') return fails(c.arg, v, unit);
    const alts = testAlternatives(c, v, unit);
    // Joined: an exact value, and a word's own form, which binds nothing.
    if (alts.length === 1 && ((join && isExact(c, unit)) || onWord(c, unit))) return alts[0];
    return [some(...alts)];
  };
  // Clauses that hold when it does not.
  const fails = (c, v, unit) => {
    if (c.kind === 'not') return holds(c.arg, v, unit);
    if (c.kind === 'or') return c.args.flatMap((a) => fails(a, v, unit));
    if (c.kind === 'and') return [not(...c.args.flatMap((a) => holds(a, v, unit)))];
    return testAlternatives(c, v, unit).map((alt) => not(...alt));
  };

  // ---- sequences written out ----

  const tooMany = (at) =>
    fail(
      at,
      t(
        'The alternatives and repetitions here combine in too many ways. Use fewer, or a smaller repetition such as {example}',
        { example: code('{1,3}') },
      ),
    );
  // Every combination of one fragment from each list, joined end to end.
  const combine = (lists, at) =>
    lists.reduce(
      (acc, list) => {
        if (acc.length * list.length > branchCap) tooMany(at);
        return acc.flatMap((a) => list.map((f) => append(a, f)));
      },
      [NOTHING],
    );
  // How one item stands to the one before it: directly after it (null),
  // somewhere after it (LOOSE), or after a run of items like `run` (a list of
  // the units each may be, or ANY). A link is loose when either part of it is.
  const LOOSE = 'loose';
  const ANY = 'any';
  const isRun = (link) => Boolean(link) && link !== LOOSE && link !== ANY;
  const NOTHING = { nodes: [], slots: [], trail: null };
  const join = (a, b) => (a === LOOSE || b === LOOSE ? LOOSE : (a ?? b));
  const after = (link, f) => {
    if (!link) return f;
    if (!f.nodes.length) return { ...f, trail: join(link, f.trail) };
    const [head, ...rest] = f.nodes;
    return { ...f, nodes: [{ ...head, link: join(link, head.link) }, ...rest] };
  };
  const append = (a, f) => {
    if (!f.nodes.length) return { ...a, trail: join(a.trail, f.trail) };
    return {
      nodes: [...a.nodes, ...after(a.trail, f).nodes],
      slots: [...a.slots, ...f.slots.map((i) => i + a.nodes.length)],
      trail: f.trail,
    };
  };

  // An item repeated without end (one that may each time be one of eachOf's
  // units, as check.js holds it to) is a run: no token between the two ends
  // that is not one of these.
  const runOf = (each) => (each.some((x) => !x.cond && !x.parts) ? ANY : each);

  // The ways an item can be matched. A fragment has `nodes` ({it, copy,
  // link}, and `run` on the last one before a run: the units it may be of),
  // `slots` (the indexes of the nodes always there, one list as long
  // in every way), and `trail`, a link left over at its end.
  const waysOf = (it, { min, max }) => {
    let one;
    if (it.kind === 'unit')
      one = [{ nodes: [{ it, copy: 0, link: null }], slots: [0], trail: null }];
    else {
      const ways = it.alts.flatMap((a) => waysOfSeq(a));
      const width = Math.max(...ways.map((w) => w.slots.length));
      // An alternative of fewer items stands in the missing ones with its last.
      one = ways.map((w) => ({
        ...w,
        slots: [...w.slots, ...Array(width - w.slots.length).fill(w.slots.at(-1))],
      }));
    }
    const copies = (n) =>
      combine(
        Array.from({ length: n }, (_, k) =>
          one.map((f) => ({
            ...f,
            nodes: f.nodes.map((node) => ({ ...node, copy: node.copy || k })),
            slots: k < min ? f.slots : [],
          })),
        ),
        it.at,
      );
    const each = max === null ? eachOf(it) : null;
    const out = [];
    if (each) {
      // None at all, or the least number and a run after the last of them.
      if (!min) out.push(NOTHING);
      out.push(
        ...copies(min || 1).map((f) => ({
          ...f,
          nodes: f.nodes.map((node, i) =>
            i === f.nodes.length - 1 ? { ...node, run: each } : node,
          ),
          trail: runOf(each),
        })),
      );
    } else {
      for (let n = min; n <= max; n += 1) {
        out.push(...copies(n));
        if (out.length > branchCap) tooMany(it.at);
      }
    }
    return out.map((f) => after(it.loose ? LOOSE : null, f));
  };

  // `whole` when nothing stands around this sequence. A repetition at its end
  // is then held to its least, and an item that may be absent at either end
  // says nothing, unless ^ or $ ties it down. In a condition, where only its
  // being there counts, so is a repetition at its start. For the marks nothing
  // is left out, since what the rest matched is marked too, but for an item
  // that stands alone: each of its copies is a match of its own.
  let marking = false;
  const waysOfSeq = (seq, { whole = false, condition = false } = {}) => {
    const items = seq.items.filter((it) => it.kind === 'unit' || it.kind === 'group');
    const first = seq.items[0].kind === 'first';
    const last = seq.items.at(-1).kind === 'last';
    const quant = items.map((it) => it.quant ?? { min: 1, max: 1 });
    const trim = (order, all) => {
      for (const i of order) {
        if (all || !quant[i].min) quant[i] = { min: quant[i].min, max: quant[i].min };
        if (quant[i].min) break;
      }
    };
    const order = items.map((_, i) => i);
    const trims = whole && !(marking && (items.length > 1 || first || last));
    if (trims && !first) trim(order, condition);
    if (trims && !last) trim([...order].reverse(), true);
    return combine(
      items.map((it, i) => waysOf(it, quant[i])),
      seq.at,
    ).map((f) => ({ ...f, first, last }));
  };

  // A lone group holds its alternatives' own ^ and $.
  const waysOfPart = (seq, condition = false) =>
    isChoice(seq)
      ? seq.items[0].alts.flatMap((a) => waysOfPart(a, condition))
      : waysOfSeq(seq, { whole: true, condition });

  // ---- names that are used ----

  const used = [
    ...new Set(
      [
        ...tree.where.flatMap((w) => (w.kind === 'compare' ? [w.left, w.right] : [])),
        ...(tree.output?.keys || []).filter((k) => !k.doc),
        ...(change?.name ? [change] : []),
      ].map((r) => r.name),
    ),
  ];
  const usesName = (seq) =>
    seq.items.some((it) =>
      it.kind === 'unit'
        ? used.includes(it.name) || (it.parts || []).some(usesName)
        : it.kind === 'group' && it.alts.some(usesName),
    );

  // ---- clauses of a sequence ----

  // No unit like `it` that is not one of `each`, held between by the clauses
  // `where(y)`.
  const noneBut = (it, each, where) => {
    const y = fresh('y');
    return not(
      ['token', y, { layer: layerOf(it) }],
      ...where(y),
      ...each.map((x) => not(...holds(x.cond, y, x.unit, false), ...bodyConditions(x, y))),
      ...(ignores(it) ? [some([isWord(y)])] : []),
    );
  };

  // That tokens are of one word, which all of a word's morphemes extend over.
  const inOneWord = (list) => {
    const [begin, end] = [fresh('b'), fresh('e')].map((name) => ({ var: name }));
    return list.map((v) => ['token', v, { begin, end }]);
  };
  // That the morphemes of a way are, but for those with `..` between, and with
  // them a run that goes on to the end of the container.
  const heldInWords = (way, vars, container) => {
    const held = [];
    way.nodes.forEach(({ it, link }, i) => {
      if (it.unit !== 'm') return;
      if (!i || link === LOOSE) held.push([]);
      held.at(-1).push(vars[i]);
    });
    const out = held.filter((run) => run.length > 1).flatMap(inOneWord);
    const { trail } = way;
    if (container && way.last && held.length && trail && trail !== LOOSE) {
      const y = fresh('y');
      out.push(
        not(
          ['token', y, { layer: target.layers.m }],
          ['within', y, container],
          ['precedes*', vars.at(-1), y],
          not(...inOneWord([vars.at(-1), y])),
        ),
      );
    }
    return out;
  };

  // How a way's nodes sit in their container and in order, and that its words
  // are words. That is read last, and as "there is one", since it takes the
  // surface of each token that is still in question. `of` is the container's
  // unit.
  const placed = (way, vars, container, of) => {
    const out = [];
    const around = container ?? (target.layers.s && '?S');
    way.nodes.forEach(({ it, link }, i) => {
      if (container) {
        const isFirst = way.first && i === 0 && !link;
        const isLast = way.last && i === way.nodes.length - 1 && !way.trail;
        if ((!isFirst && !isLast) || ignores(it)) out.push(['within', vars[i], container]);
        const end = (at, order) =>
          ignores(it)
            ? noneBut(it, [], (y) => [['within', y, container], order(y)])
            : [at, vars[i], container];
        if (isFirst) out.push(end('first-in', (y) => ['precedes*', y, vars[i]]));
        if (isLast) out.push(end('last-in', (y) => ['precedes*', vars[i], y]));
      }
      if (!i) return;
      const direct = !link && !ignores(it);
      out.push([direct ? 'precedes' : 'precedes*', vars[i - 1], vars[i]]);
      if (!direct && link !== LOOSE && link !== ANY)
        out.push(
          noneBut(it, link ?? [], (y) => [
            ...(ignores(it) && around ? [['within', y, around]] : []),
            ['precedes*', vars[i - 1], y],
            ['precedes*', y, vars[i]],
          ]),
        );
    });
    if (of !== 'w') out.push(...heldInWords(way, vars, container));
    if (container && way.last && isRun(way.trail))
      out.push(
        noneBut(way.trail[0], way.trail, (y) => [
          ['precedes*', vars.at(-1), y],
          ['within', y, container],
        ]),
      );
    way.nodes.forEach(({ it }, i) => {
      if (ignores(it)) out.push(some([isWord(vars[i])]));
    });
    return out;
  };

  // A part as conditions: one list of clauses for each way it can be there.
  const conditionWays = (seq, container, of) =>
    waysOfPart(seq, true).map((way) => {
      const vars = way.nodes.map(() => fresh('x'));
      return [
        ...way.nodes.flatMap(({ it }, i) => [
          ['token', vars[i], { layer: layerOf(it) }],
          ...holds(it.cond, vars[i], it.unit, way.nodes.length === 1),
          ...bodyConditions(it, vars[i]),
        ]),
        ...placed(way, vars, container, of),
      ];
    });
  const partCondition = (part, container, of) => {
    if (part.items[0].absent) {
      const present = { ...part, items: [{ ...part.items[0], absent: false }] };
      return conditionWays(present, container, of).map((c) => not(...c));
    }
    return [some(...conditionWays(part, container, of))];
  };
  const bodyConditions = (it, v, parts = it.parts) =>
    (parts || []).flatMap((p) => partCondition(p, v, it.unit));

  // A sequence joined: one alternative for each way, { clauses, names,
  // tokens, joined, slots }, `joined` each run of nodes joined with its
  // container. `varOf(i, way)` names a node's variable.
  const joinedWays = (ways, container, varOf, of = null) =>
    ways.flatMap((way) => {
      const vars = way.nodes.map((node, i) => varOf(i, way, node));
      let alts = [
        {
          clauses: [],
          names: {},
          tokens: way.nodes.map(({ it }, i) => ({ v: vars[i], unit: it.unit })),
          joined: [{ way, vars, container, of }],
          vars,
          way,
        },
      ];
      way.nodes.forEach(({ it, copy }, i) => {
        const v = vars[i];
        const parts = it.parts || [];
        const own = [
          ['token', v, { layer: layerOf(it) }],
          ...holds(it.cond, v, it.unit, !container && way.nodes.length === 1),
          ...bodyConditions(
            it,
            v,
            parts.filter((p) => !usesName(p)),
          ),
        ];
        const name = it.name && copy === 0 ? { [it.name]: { v, unit: it.unit } } : {};
        alts = alts.map((a) => ({
          ...a,
          clauses: [...a.clauses, ...own],
          names: { ...a.names, ...name },
        }));
        for (const p of parts.filter(usesName)) {
          const inner = joinedWays(
            waysOfPart(p),
            v,
            (_i, _w, node) =>
              node.copy === 0 && used.includes(node.it.name)
                ? `?n${used.indexOf(node.it.name) + 1}`
                : fresh('x'),
            it.unit,
          );
          if (alts.length * inner.length > branchCap) tooMany(p.at);
          alts = alts.flatMap((a) =>
            inner.map((b) => ({
              ...a,
              clauses: [...a.clauses, ...b.clauses],
              names: { ...a.names, ...b.names },
              tokens: [...a.tokens, ...b.tokens],
              joined: [...a.joined, ...b.joined],
            })),
          );
        }
      });
      const place = placed(way, vars, container, of);
      return alts.map((a) => ({ ...a, clauses: [...a.clauses, ...place] }));
    });

  // ---- the top level ----

  const ways = waysOfPart(tree.seq);
  if (ways.length > branchCap) tooMany(tree.seq.at);
  const width = Math.max(...ways.map((w) => w.slots.length));
  const padded = (list) => {
    for (const w of list) while (w.slots.length < width) w.slots.push(w.slots.at(-1));
    return list;
  };
  padded(ways);
  const results = Array.from({ length: width }, (_, i) => `?r${i + 1}`);
  const units = unitsOf(tree.seq);
  const ofSentences = units[0] === 's';

  const joinedTop = (topWays) =>
    joinedWays(topWays, null, (i, way) => {
      const slot = way.slots.indexOf(i);
      return slot >= 0 ? results[slot] : fresh('x');
    }).map((a) => {
      // A result variable with no item of its own is the item it stands in with.
      const standIns = a.way.slots.flatMap((node, k) =>
        a.vars[node] === results[k]
          ? []
          : [
              ['token', results[k], { layer: layerOf(a.way.nodes[node].it) }],
              ['=', results[k], a.vars[node]],
            ],
      );
      const clauses = [...a.clauses, ...standIns];
      const sentence = ofSentences ? results[0] : '?S';
      const inSentence = !ofSentences && a.tokens.length > 1 && target.layers.s;
      if (inSentence) clauses.push(['token', sentence, { layer: target.layers.s }]);
      if (inSentence || ofSentences) {
        const direct = new Set(
          clauses.filter((c) => c[2] === sentence && c[0] !== 'token').map((c) => c[1]),
        );
        for (const { v } of a.tokens)
          if (v !== sentence && !direct.has(v)) clauses.push(['within', v, sentence]);
      }
      return { ...a, clauses, standIns };
    });

  // The ways a field of a named item can be read: { clauses, path, entity }.
  const readings = (r, names, label) => {
    const { v, unit } = names[r.name];
    const f = resolveField(r.field, unit);
    if (f.kind === 'span') {
      const s = label ?? fresh('s');
      return [
        {
          clauses: [
            ['span', s, { layer: f.id, value: FILLED }],
            ['covers', s, v],
          ],
          path: `${s}.value`,
        },
      ];
    }
    if (f.kind === 'entry') {
      const e = label ?? fresh('e');
      return [
        {
          clauses: [
            ['vocab', e, {}],
            ['vocab-link', v, e],
          ],
          path: `${e}.form`,
          entity: e,
        },
      ];
    }
    if (unit === 'w') return [{ clauses: [], path: `${v}.value` }];
    return [
      { clauses: [hasForm(v, FILLED)], path: `${v}.metadata.form` },
      { clauses: formless(v, FILLED), path: `${v}.value` },
    ];
  };
  const widen = (alts, choicesOf, at) => {
    const out = alts.flatMap((a) =>
      choicesOf(a).map((c) => ({
        ...a,
        clauses: [...a.clauses, ...c.clauses],
        paths: [...(a.paths || []), ...(c.paths || [])],
      })),
    );
    if (out.length > branchCap) tooMany(at);
    return out;
  };

  const documentOf = (v) => [
    ['document', '?D', {}],
    ['=', `${v}.doc`, '?D'],
  ];
  const byDocument = documentOf(results[0]);
  const compared = (alts, w) =>
    widen(
      alts,
      ({ names }) =>
        readings(w.left, names).flatMap((l) =>
          readings(w.right, names).map((r) => ({
            clauses: [...l.clauses, ...r.clauses, [w.op, l.path, r.path]],
          })),
        ),
      w.at,
    );
  let alternatives = joinedTop(ways);
  const everywhere = [];
  for (const w of tree.where) {
    if (w.kind === 'compare') {
      alternatives = compared(alternatives, w);
      continue;
    }
    const spec = valueSpec(w.value);
    const name = w.field && documentField(w.field);
    const constraint = (value) =>
      name ? { metadata: { [name]: metadataSpec(value) } } : { name: value };
    if (w.op === '=') everywhere.push(['document', '?D', constraint(spec)]);
    else
      everywhere.push(
        ['document', '?D', constraint(FILLED)],
        not(['document', '?D', constraint(spec)]),
      );
  }

  // ---- queries ----

  const scope = { projectIds: [target.projectId] };
  const either = (lists) => (lists.length === 1 ? lists[0] : [['or', ...lists]]);
  // What a list of clauses comes to: `depth`, how deep it nests, and the
  // three CAPs. A `not` or an `or` holds lists of its own.
  const BINDS = new Set(['token', 'span', 'vocab', 'link', 'document']);
  const measure = (clauses) => {
    const held = clauses.flatMap((c) =>
      c[0] === 'not' ? [measure(c.slice(1))] : c[0] === 'or' ? c.slice(1).map(measure) : [],
    );
    const most = (key) => Math.max(0, ...held.map((m) => m[key]));
    // A test of a token's surface takes its text as well.
    const bound = new Set(
      clauses
        .filter((c) => BINDS.has(c[0]))
        .flatMap(([kind, v, test]) => (kind === 'token' && test.value ? [v, `${v} text`] : [v])),
    );
    const across = { covers: 1, 'vocab-link': 2 };
    const tables = clauses.reduce((n, c) => n + (across[c[0]] ?? 0), bound.size);
    return {
      depth: held.length ? 1 + most('depth') : 0,
      clauses: held.reduce((n, m) => n + m.clauses, clauses.length),
      tables: Math.max(tables, most('tables')),
      chain: clauses.reduce(
        (n, c) => n + (BINDS.has(c[0]) ? 3 : 2),
        held.length && 10 + most('chain'),
      ),
    };
  };
  const tooLarge = (m) => m.chain > CHAIN_CAP || m.clauses > CLAUSE_CAP || m.tables > TABLE_CAP;
  const checkSize = (clauses, at) => {
    const m = measure(clauses);
    if (tooLarge(m))
      fail(at, t('This pattern is too large to run. Use fewer units, conditions and repetitions'));
    if (m.depth > depthCap) fail(at, t('The conditions here are nested too deep'));
  };
  // The documents a result, or its sentence, is kept to.
  const kept = (v) => (everywhere.length ? [...documentOf(v), ...everywhere] : []);
  const where = [...either(alternatives.map((a) => a.clauses)), ...kept(results[0])];
  const withDocument = (clauses) => (everywhere.length ? clauses : [...clauses, ...byDocument]);
  const count = ['count', ...results];
  // What makes `?S` a sentence with a result in it. Written as "there is one",
  // core reads each sentence once and stops at its first result. Core takes no
  // comparison of two fields in there, so a pattern with one is joined.
  const inSentence = alternatives.map(({ clauses, standIns }) => {
    const own = clauses.filter((c) => !standIns.includes(c));
    return own.some((c) => c[0] === 'within' && c[1] === results[0] && c[2] === '?S')
      ? own
      : [...own, ['within', results[0], '?S']];
  });
  const compares = tree.where.some((w) => w.kind === 'compare');
  const sentencesWhere = [
    ['token', '?S', { layer: target.layers.s }],
    ...(compares ? either(inSentence) : [some(...inSentence)]),
    ...kept('?S'),
  ];
  checkSize(where, tree.seq.at);
  if (!ofSentences) checkSize(sentencesWhere, tree.seq.at);

  // The fields a result's brackets name, for each unit a result may be.
  const showsOf = (items) => {
    const byUnit = {};
    for (const it of new Set(items)) {
      const shown = (byUnit[it.unit] ??= { fields: [], form: false, entry: false });
      const visit = (c) => {
        if (c.args) c.args.forEach(visit);
        else if (c.kind === 'not') visit(c.arg);
        else {
          const f = resolveField(c.field, it.unit);
          if (f.kind !== 'span') shown[f.kind] = true;
          else if (!shown.fields.some((x) => x.id === f.id))
            shown.fields.push({ id: f.id, name: f.name });
        }
      };
      if (it.cond) visit(it.cond);
    }
    return byUnit;
  };
  const itemsAt = results.map((_, k) => [
    ...new Set(ways.map((way) => way.nodes[way.slots[k]].it)),
  ]);
  const shows = itemsAt.map(showsOf);

  const unitItems = unitItemsOf(tree.seq);
  const offsets = offsetsIn(src);
  const elements = unitItems.map((it) => ({
    unit: it.unit,
    start: offsets[it.start],
    end: offsets[it.end],
    container: Boolean(it.parts) && !it.cond,
    ...showsOf([it])[it.unit],
  }));
  const elementAt = (k, unit) => {
    const own = itemsAt[k].filter((it) => it.unit === unit);
    return own.length === 1 ? unitItems.indexOf(own[0]) : null;
  };
  const placedElements = itemsAt.map((items, k) =>
    Object.fromEntries(
      [...new Set(items.map((it) => it.unit))]
        .map((unit) => [unit, elementAt(k, unit)])
        .filter(([, element]) => element !== null),
    ),
  );

  // ---- what else the pattern matched ----

  // The tokens of the run after node `i` of a way: each comes before the next
  // node, and has nothing but others of the run between it and the node.
  // { it, y, own, place }: what `y` is, and where it stands.
  const runMatches = (way, vars, i, container, of) => {
    const each = way.nodes[i].run ?? [];
    const around = container ?? (target.layers.s && '?S');
    return each.map((it) => {
      const y = fresh('x');
      return {
        it,
        y,
        own: [
          ['token', y, { layer: layerOf(it) }],
          ...(around ? [['within', y, around]] : []),
          ...holds(it.cond, y, it.unit, false),
          ...bodyConditions(it, y),
          ...(ignores(it) ? [some([isWord(y)])] : []),
        ],
        place: [
          ['precedes*', vars[i], y],
          ...(vars[i + 1] ? [['precedes*', y, vars[i + 1]]] : []),
          ...(it.unit === 'm' && of !== 'w' ? inOneWord([vars[i], y]) : []),
          ...(runOf(each) === ANY
            ? []
            : [
                noneBut(it, each, (z) => [
                  ['precedes*', vars[i], z],
                  ['precedes*', z, y],
                ]),
              ]),
        ],
      };
    });
  };

  // Every way each item is matched that `placedElements` does not tell: a map
  // from the item to [{ v, clauses }], `v` the variable that is it. In a part that the results
  // are not joined to, the rest of the part is asked for as "there is one", so
  // that a sequence is not read again for each way it stands in its container.
  const matchesOfItems = (alts) => {
    const found = new Map();
    const add = (it, v, clauses) => {
      found.set(it, [...(found.get(it) ?? []), { v, clauses }]);
      inParts(it, v, clauses);
    };
    const inParts = (it, v, clauses) => {
      for (const part of it.parts || []) {
        // The parts with a name that is used are joined to the results.
        if (part.items[0].absent || usesName(part)) continue;
        for (const way of waysOfPart(part, true)) {
          const vars = way.nodes.map(() => fresh('x'));
          const alone = way.nodes.length === 1;
          const own = way.nodes.map(({ it: node }, i) => [
            ['token', vars[i], { layer: layerOf(node) }],
            ...holds(node.cond, vars[i], node.unit, alone),
            ...bodyConditions(node, vars[i]),
          ]);
          const place = placed(way, vars, v, it.unit);
          way.nodes.forEach(({ it: node }, i) => {
            const rest = alone
              ? place
              : [['within', vars[i], v], some([...own.filter((_, k) => k !== i).flat(), ...place])];
            add(node, vars[i], [...clauses, ...own[i], ...rest]);
            for (const m of runMatches(way, vars, i, v, it.unit))
              add(m.it, m.y, [...clauses, ...m.own, some([...own.flat(), ...place, ...m.place])]);
          });
        }
      }
    };
    for (const a of alts)
      for (const { way, vars, container, of } of a.joined)
        way.nodes.forEach(({ it }, i) => {
          const result = results.indexOf(vars[i]);
          if (result >= 0 && it.unit in placedElements[result]) inParts(it, vars[i], a.clauses);
          else add(it, vars[i], a.clauses);
          for (const m of runMatches(way, vars, i, container, of))
            add(m.it, m.y, [...a.clauses, ...m.own, ...m.place]);
        });
    return found;
  };

  const marksOf = () => {
    const alts = tree.where
      .filter((w) => w.kind === 'compare')
      .reduce(compared, joinedTop(padded(waysOfPart(tree.seq))));
    const fits = (clauses) => {
      const m = measure(clauses);
      return !tooLarge(m) && m.depth <= depthCap;
    };
    const together = (it, matches) => {
      if (matches.length === 1) return matches[0];
      const layer = layerOf(it);
      return {
        v: '?M',
        clauses: either(
          matches.map((m) => [...m.clauses, ['token', '?M', { layer }], ['=', '?M', m.v]]),
        ),
      };
    };
    // One query for an item, or several where one would be more than core takes.
    // A way that is more than that by itself is left unmarked.
    const places = [...matchesOfItems(alts)].flatMap(([it, matches]) =>
      matches
        .filter((m) => fits(m.clauses))
        .reduce((groups, m) => {
          const last = [...(groups.at(-1) ?? []), m];
          return last.length <= branchCap && fits(together(it, last).clauses)
            ? [...groups.slice(0, -1), last]
            : [...groups, [m]];
        }, [])
        .map((group) => ({ it, ...together(it, group) })),
    );
    return {
      elements: places.map(({ it }) => unitItems.indexOf(it)),
      queries: (documentIds) =>
        places.map(({ v, clauses }) => ({
          scope,
          find: ['?D', v],
          where: [
            ...clauses,
            ...documentOf(results[0]),
            ...everywhere,
            ['token', results[0], { doc: documentIds }],
          ],
          limit: ROW_CAP,
        })),
    };
  };
  // Written out in full, a pattern can combine in more ways than the search
  // itself does. Its marks are then those of what the search reads.
  const marks = () => {
    try {
      marking = true;
      return marksOf();
    } catch (err) {
      if (err.name !== 'SearchPatternError') throw err;
      marking = false;
      return marksOf();
    } finally {
      marking = false;
    }
  };

  const values = () => {
    const { keys } = tree.output;
    let alts = alternatives;
    keys.forEach((k, i) => {
      alts = widen(
        alts,
        ({ names }) =>
          k.doc
            ? [{ clauses: [], paths: [['?D', '?D.name']] }]
            : readings(k, names, `?k${i + 1}`).map((r) => ({
                clauses: r.clauses,
                paths: [r.entity ? [r.entity] : [r.path]],
              })),
        k.at,
      );
    });
    const bySignature = new Map();
    for (const a of alts) {
      const signature = JSON.stringify(a.paths);
      if (!bySignature.has(signature)) bySignature.set(signature, []);
      bySignature.get(signature).push(a);
    }
    // One result can have one value by two readings (a morpheme's own form and
    // another's surface) unless each key's item is one of the results.
    const fixed = keys.every(
      (k) =>
        k.doc ||
        (new Set(alternatives.map((a) => a.names[k.name].v)).size === 1 &&
          results.includes(alternatives[0].names[k.name].v)),
    );
    const distinct = bySignature.size > 1 && !fixed;
    const needsDocument = keys.some((k) => k.doc);
    const sized = (clauses) => {
      checkSize(clauses, keys[0].at);
      return clauses;
    };
    return {
      keys: keys.map((k) => ({
        kind: k.doc ? 'doc' : resolveKind(k),
        label: k.doc ? 'doc' : `${k.name}.${fieldText(k.field)}`,
      })),
      distinct,
      queries: [...bySignature.values()].map((group) => ({
        scope,
        where: sized([
          ...either(group.map((a) => a.clauses)),
          ...(needsDocument ? withDocument(kept(results[0])) : kept(results[0])),
        ]),
        return: {
          group: [...group[0].paths.flat(), ...(distinct ? results : [])],
          aggregates: [count],
        },
        limit: ROW_CAP,
      })),
    };
  };
  const fieldText = (f) => (f.quoted ? `\`${f.name}\`` : f.name);
  const resolveKind = (k) => resolveField(k.field, alternatives[0].names[k.name].unit).kind;

  // What the item to change matches: one variable where every alternative has
  // it under the same one, else one of its own set equal to each.
  const targets = () => {
    const at = (a) => (change.name ? a.names[change.name].v : results[0]);
    const one = new Set(alternatives.map(at)).size === 1;
    const v = one ? at(alternatives[0]) : '?T';
    const layer = (a) => target.layers[change.name ? a.names[change.name].unit : units[0]];
    const clauses = one
      ? where
      : [
          ...either(
            alternatives.map((a) => [
              ...a.clauses,
              ['token', v, { layer: layer(a) }],
              ['=', v, at(a)],
            ]),
          ),
          ...kept(results[0]),
        ];
    return { scope, find: ['?D', v], where: withDocument(clauses), limit: ROW_CAP };
  };

  const plan = {
    kind: !tree.output ? 'hits' : tree.output.keys.length ? 'values' : 'count',
    results,
    shows,
    units,
    where,
    byDoc: () => ({
      scope,
      where,
      return: { group: [`${results[0]}.doc`], aggregates: [count] },
      limit: ROW_CAP,
    }),
    sentences: () =>
      ofSentences || !target.layers.s
        ? null
        : {
            scope,
            where: sentencesWhere,
            return: { group: [], aggregates: [['count', '?S']] },
          },
    hits: (documentIds = null) => ({
      scope,
      find: ['?D', ...results],
      where: [
        ...withDocument(where),
        ...(documentIds ? [['token', results[0], { doc: documentIds }]] : []),
      ],
      limit: ROW_CAP,
    }),
    elements,
    placed: placedElements,
    marks,
    values: tree.output?.keys.length ? values : null,
    ...(change && {
      targets,
      reads: { layers: fieldsRead, document: tree.where.some((w) => w.kind === 'doc') },
    }),
  };
  // The errors of `count by` belong to reading the pattern, not to asking.
  if (plan.values) {
    const built = values();
    plan.values = () => built;
  }
  return plan;
}
