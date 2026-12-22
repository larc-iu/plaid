// Which tokens of a sentence a pattern matched, and with which of its items.
//
// The server says which sentences hold a result (compile.js). A result names
// the top-level items that are always there and no others, so what was looked
// for inside a sentence, the later copies of a repeated item and the ones that
// may be absent are read here, off the document that is on the screen anyway.
// Asked of the server instead, each of them is a query as slow as the search.
//
// A sequence is read as a graph of its items: which one can follow which,
// directly or somewhere later. A token is matched by an item when one way
// through the graph leads to it from the start and one leads on from it to the
// end, so it is read once for each item however many ways there are.

import { PROV_STATES, provState } from '../../../plaid-convert/src/client/provenance.js';
import { translatePattern } from '../../../plaid-ui/src/domain/javaRegex.js';
import { isChoice, unitsOf } from './check.js';
import { sameExtent, tokensWithin } from './documentTokens.js';

const nfc = (value) => String(value).normalize('NFC');

/** Whether a text is the value of a pattern (parser.js Value). */
const tester = (v) => {
  if (v.text != null) return (value) => nfc(value) === nfc(v.text);
  const { source } = translatePattern(v.regex, { caseInsensitive: v.ignoreCase });
  const regex = new RegExp(source, 'u');
  return (value) => regex.test(value);
};

/** Whether what carries this metadata was made the way `.prov = state` says. */
const madeBy = (state, metadata) => {
  const own = provState(metadata);
  return state === 'checked'
    ? own === PROV_STATES.HUMAN || own === PROV_STATES.VERIFIED
    : own === state;
};

// ---- the graph of a sequence -----------------------------------------------
//
// A part of it: { first, last, empty }. `first` and `last` are the nodes it can
// begin and end with, as [node, loose], `loose` when something may stand
// between the node and what is outside. `empty` has an entry for each way the
// part can be nothing, loose or not.

const NOTHING = { first: [], last: [], empty: [false] };

const chain = (a, b) => {
  for (const [from, l] of a.last)
    for (const [to, f] of b.first) from.next.set(to, from.next.get(to) || l || f);
  const past = (ends, empty) => empty.flatMap((e) => ends.map(([node, l]) => [node, l || e]));
  return {
    first: [...a.first, ...past(b.first, a.empty)],
    last: [...b.last, ...past(a.last, b.empty)],
    empty: a.empty.flatMap((x) => b.empty.map((y) => x || y)),
  };
};
const either = (parts) => ({
  first: parts.flatMap((p) => p.first),
  last: parts.flatMap((p) => p.last),
  empty: parts.flatMap((p) => p.empty),
});
const maybe = (part) => either([NOTHING, part]);
const loosened = ({ first, last, empty }) => ({
  first: first.map(([node]) => [node, true]),
  last,
  empty: empty.map(() => true),
});

/** { nodes, first, last } of a sequence. A node is { it, named, next }: the
 * item, whether the item's name is this copy's, and what can follow it, a map
 * to whether something may stand between. */
const graphOf = (seq) => {
  const nodes = [];
  const partOf = (it, copy) => {
    if (it.kind === 'group') return either(it.alts.map(sequence));
    const node = { it, named: copy === 0, next: new Map() };
    nodes.push(node);
    return { first: [[node, false]], last: [[node, false]], empty: [] };
  };
  const item = (it) => {
    const { min, max } = it.quant ?? { min: 1, max: 1 };
    let rest = NOTHING;
    if (max === null) {
      rest = maybe(partOf(it, min));
      chain(rest, rest);
    } else for (let k = max - 1; k >= min; k -= 1) rest = maybe(chain(partOf(it, k), rest));
    let all = NOTHING;
    for (let k = 0; k < min; k += 1) all = chain(all, partOf(it, k));
    all = chain(all, rest);
    return it.loose ? loosened(all) : all;
  };
  const sequence = ({ items }) =>
    items
      .filter((it) => it.kind === 'unit' || it.kind === 'group')
      .map(item)
      .reduce(chain, NOTHING);
  const { first, last } = sequence(seq);
  const isFirst = seq.items[0].kind === 'first';
  const isLast = seq.items.at(-1).kind === 'last';
  // The nodes that can stand anywhere, and those that must stand at that end.
  const ends = (list, tied) => ({
    free: new Set(list.filter(([, loose]) => loose || !tied).map(([node]) => node)),
    tied: new Set(list.map(([node]) => node)),
  });
  return { nodes, first: ends(first, isFirst), last: ends(last, isLast) };
};

// ---- the matches of a pattern ----------------------------------------------

/** The items that ask for nothing and are repeated or may be absent: `w[]*`
 * between two words says how far apart they are. They match nothing worth
 * showing, unless the pattern looks for nothing else. */
export const fillersOf = (seq) => {
  const fillers = new Set();
  let others = 0;
  const visit = (s, repeated) => {
    for (const it of s.items) {
      if (it.absent) continue;
      const again = repeated || Boolean(it.quant);
      if (it.kind === 'group') it.alts.forEach((a) => visit(a, again));
      else if (it.kind === 'unit') {
        if (again && !it.cond && !it.parts && !it.name) fillers.add(it);
        else if (it.unit !== 's') others += 1;
        (it.parts || []).forEach((p) => visit(p, again));
      }
    }
  };
  visit(seq, false);
  return others ? fillers : new Set();
};

/** Whether nothing stands between two tokens that are one after the other in
 * reading order: morphemes next to each other are of one word. */
const beside = (a, b) => a.unit !== 'm' || sameExtent(a, b);

/** The nodes of a graph that each token of `list` is matched by on some way
 * from the start to the end, a set for each, or null when there is no way.
 * `isAt(node, token)` says whether a token is what a node asks for. */
const matchedNodes = ({ nodes, first, last }, list, isAt) => {
  const later = new Set();
  let next = new Set();
  const reached = list.map((x, i) => {
    const here = nodes.filter(
      (node) =>
        (first.free.has(node) ||
          (i === 0 && first.tied.has(node)) ||
          later.has(node) ||
          (next.has(node) && beside(list[i - 1], x))) &&
        isAt(node, x),
    );
    next = new Set();
    for (const node of here) for (const [to, loose] of node.next) (loose ? later : next).add(to);
    return here;
  });
  const ahead = new Set();
  const out = [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const after = out[i + 1];
    const leads = ([to, loose]) =>
      loose ? ahead.has(to) : after?.has(to) && beside(list[i], list[i + 1]);
    out[i] = new Set(
      reached[i].filter(
        (node) =>
          last.free.has(node) ||
          (i === list.length - 1 && last.tied.has(node)) ||
          [...node.next].some(leads),
      ),
    );
    out[i].forEach((node) => ahead.add(node));
  }
  return ahead.size ? out : null;
};

/** `make(key)`, made once for each key. */
const kept = (make) => {
  const made = new Map();
  return (key) => {
    if (!made.has(key)) made.set(key, make(key));
    return made.get(key);
  };
};

/**
 * What a pattern matches in a document, one sentence at a time:
 * `(sentence) => Map`, from the id of each token matched to the places in
 * `items` of the items that matched it, a set. `tokens` is documentTokens()'s
 * and `sentence` one of its `s`. `items` are the pattern's items,
 * `fieldOf(field, unit)` what a field is: { kind: 'form' | 'entry' | 'span', id },
 * and `forReading` the conditions that are no tests (checkEntries).
 *
 * Only for a sentence with a result in it: conditions on the document are not
 * read again.
 */
export function matcherOf({ seq, where }, tokens, { items, fieldOf, forReading }) {
  const indexOf = new Map(items.map((it, i) => [it, i]));
  const fillers = fillersOf(seq);
  const compares = where.filter((w) => w.kind === 'compare');
  const unitsNamed = kept(
    (name) => new Set(items.filter((it) => it.name === name).map((it) => it.unit)),
  );

  // The sequences a part is a choice between, each { unit, graph }.
  const waysOf = kept((part) =>
    isChoice(part)
      ? part.items[0].alts.flatMap(waysOf)
      : [{ unit: unitsOf(part)[0], graph: graphOf(part) }],
  );
  const presentOf = kept((part) => ({ ...part, items: [{ ...part.items[0], absent: false }] }));
  const testOf = kept(tester);

  // What a field of a token holds, each { value, metadata }.
  const valuesOf = (x, { kind, id }) => {
    if (kind === 'span') return x.spans.get(id) ?? [];
    if (kind === 'entry')
      return x.links.map((l) => ({ value: l.vocabItem.form, metadata: l.metadata }));
    const forms = x.unit === 'w' ? [x.surface] : [...new Set([x.metadata.form, x.form])];
    return forms.filter((f) => f != null).map((value) => ({ value, metadata: x.metadata }));
  };
  const testHolds = (c, x) => {
    if (c.kind === 'id') {
      const has = x.links.some((l) => l.vocabItem.id === c.id);
      return c.op === '=' ? has : x.links.length > 0 && !has;
    }
    const field = fieldOf(c.field, x.unit);
    const values = valuesOf(x, field);
    const fits = (v) => testOf(c.value)(v.value);
    // An empty value is one that `=` can ask for, and none to the rest, save
    // that a word and an entry always have their form.
    if (c.kind === 'test' && c.op === '=') return values.some(fits);
    const filled = values.filter(({ value }) => value !== '');
    if (c.kind === 'filled') return filled.length > 0;
    const there = field.kind === 'entry' || (field.kind !== 'span' && x.unit === 'w');
    const read = there ? values : filled;
    if (c.kind === 'origin') return read.some((v) => madeBy(c.state, v.metadata));
    if (c.kind !== 'test') throw new Error(`A condition with no reading: ${c.kind}`);
    // Of several entries none may fit, and of several values of a field one may.
    return field.kind === 'span' ? !read.every(fits) : read.length > 0 && !read.some(fits);
  };
  const holds = (c, x) => {
    if (forReading.has(c)) return true;
    if (c.kind === 'and') return c.args.every((a) => holds(a, x));
    if (c.kind === 'or') return c.args.some((a) => holds(a, x));
    if (c.kind === 'not') return !holds(c.arg, x);
    return testHolds(c, x);
  };

  return (sentence) => {
    const own = {
      s: [sentence],
      w: tokensWithin(tokens.w, sentence),
      m: tokensWithin(tokens.m, sentence),
    };
    const inside = kept((x) =>
      x === null || x === sentence ? own : { m: tokensWithin(own.m, x) },
    );
    const condition = kept((it) => kept((x) => !it.cond || holds(it.cond, x)));

    // The matches with some of the names held to some tokens. `named` is a list
    // of { name, fits(token) }.
    const reading = (named) => {
      const fits = ({ it, named: isNamed }, x) =>
        // name-ok: the pattern's own names of its items.
        !isNamed || named.every((n) => n.name !== it.name || n.fits(x));
      const item = kept((it) =>
        kept(
          (x) =>
            condition(it)(x) &&
            (it.parts || []).every((p) =>
              p.items[0].absent ? !isIn(presentOf(p), x) : isIn(p, x),
            ),
        ),
      );
      const read = (part, container) =>
        waysOf(part).map(({ unit, graph }) => {
          const list = inside(container)[unit];
          return { list, nodes: matchedNodes(graph, list, (n, x) => fits(n, x) && item(n.it)(x)) };
        });
      const isIn = (part, container) => read(part, container).some(({ nodes }) => nodes);
      return { read, isIn };
    };

    const matched = new Map();
    const collect = ({ read }) => {
      const seen = kept(() => new Set());
      const collectPart = (part, container) => {
        for (const { list, nodes } of read(part, container))
          nodes?.forEach((at, i) => at.forEach(({ it }) => add(it, list[i])));
      };
      const add = (it, x) => {
        if (seen(it).has(x)) return;
        seen(it).add(x);
        if (!fillers.has(it))
          matched.set(x.id, (matched.get(x.id) ?? new Set()).add(indexOf.get(it)));
        for (const p of it.parts || []) if (!p.items[0].absent) collectPart(p, x);
      };
      collectPart(seq, null);
    };

    // A comparison of two names is read for each value the first can have.
    const heldBy = (x, ref) =>
      valuesOf(x, fieldOf(ref.field, x.unit))
        .filter(({ value }) => value !== '')
        .map(({ value }) => nfc(value));
    const tokensNamed = ({ name }) => [...unitsNamed(name)].flatMap((unit) => own[unit]);
    const solve = (left, named) => {
      const matches = reading(named);
      if (!matches.isIn(seq, null)) return;
      if (!left.length) {
        collect(matches);
        return;
      }
      const [{ op, left: a, right: b }, ...rest] = left;
      for (const value of new Set(tokensNamed(a).flatMap((x) => heldBy(x, a)))) {
        const right = (x) => heldBy(x, b).some((v) => (v === value) === (op === '='));
        if (tokensNamed(b).some(right))
          solve(rest, [
            ...named,
            { name: a.name, fits: (x) => heldBy(x, a).includes(value) },
            { name: b.name, fits: right },
          ]);
      }
    };
    solve(compares, []);
    return matched;
  };
}
