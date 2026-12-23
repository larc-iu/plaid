// The rules a parsed pattern keeps whatever the project is: which unit holds
// which, where ^ and $ and ! stand, and what a name may be given to. Each
// broken one is an error at its place, with the nearest thing that is allowed.

import { listOf, t } from '../../../plaid-ui/src/lib/i18n.js';
import { code, errorAt, oneOf } from './errors.js';

/** The units a body may hold, largest first. */
export const HOLDS = { s: ['w', 'm'], w: ['m'], m: [] };
const NAMELESS = new Set(['doc']);

/** The most a sequence in parentheses is repeated. It is written out once for
 * each number of times, and core takes ten seconds to plan sixteen. */
const SEQUENCE_REPEAT_MAX = 4;

const isUnit = (it) => it.kind === 'unit';
const isMatch = (it) => it.kind === 'unit' || it.kind === 'group';
const optional = (it) => it.quant?.min === 0;

/** The names given in a sequence, bodies included, in order. */
const namesIn = (seq) =>
  seq.items.flatMap((it) =>
    isUnit(it)
      ? [...(it.name ? [it.name] : []), ...(it.parts || []).flatMap(namesIn)]
      : it.kind === 'group'
        ? namesOfGroup(it)
        : [],
  );
const namesOfGroup = (g) => [...new Set(g.alts.flatMap(namesIn))];

const firstNamed = (seq, wanted) => {
  for (const it of seq.items) {
    if (isUnit(it)) {
      if (it.name === wanted) return it.nameAt;
      for (const p of it.parts || []) {
        const at = firstNamed(p, wanted);
        if (at) return at;
      }
    } else if (it.kind === 'group') {
      for (const a of it.alts) {
        const at = firstNamed(a, wanted);
        if (at) return at;
      }
    }
  }
  return null;
};

/** The units of a sequence's items, each once. */
export const unitsOf = (seq) => [
  ...new Set(
    seq.items.flatMap((it) =>
      isUnit(it) ? [it.unit] : it.kind === 'group' ? it.alts.flatMap(unitsOf) : [],
    ),
  ),
];

/**
 * Whether the whole search, or a whole part of a body, is one choice between
 * alternatives, which may then be of words and of morphemes: "every word or
 * morpheme linked to ...". What is found is one unit either way. Anywhere else
 * a sequence is of one unit.
 */
export const isChoice = (seq) =>
  seq.items.length === 1 && seq.items[0].kind === 'group' && !seq.items[0].quant;

/** The units an item may be, one at a time, or null when it is a sequence in
 * parentheses, of more than that. */
export const eachOf = (it) => {
  if (isUnit(it)) return [it];
  const each = it.alts.map((a) => (a.items.length === 1 ? a.items[0] : null));
  return each.every((x) => x && isUnit(x) && !x.quant) ? each : null;
};

/** A place `at` of the pattern as an index in its code points. */
const indexOf = (src, { line, col }) =>
  src
    .split('\n')
    .slice(0, line - 1)
    .reduce((n, text) => n + [...text].length + 1, col - 1);

/**
 * The pattern with a comma between the items of a part of a sentence that
 * cannot stand side by side: of two kinds of unit, or one of them absent. Null
 * where commas alone do not put it right.
 */
const withCommas = (src, { items }) => {
  const matches = items.filter(isMatch);
  const kinds = (...its) => unitsOf({ items: its }).length;
  const holds = (it) =>
    kinds(it) === 1 || (!it.quant && it.alts.every((a) => unitsOf(a).length === 1));
  const apart = matches.filter(
    (it, i) => i > 0 && (it.absent || matches[i - 1].absent || kinds(matches[i - 1], it) > 1),
  );
  if (!apart.length || !matches.every(holds) || apart.some((it) => it.loose)) return null;
  const chars = [...src];
  let out = '';
  let from = 0;
  for (const it of apart) {
    const to = indexOf(src, it.at);
    const before = chars.slice(from, to).join('');
    // A line before may end in a comment, which a comma would go into.
    const kept = /\n\s*$/.test(before) ? before : before.trimEnd();
    out += `${kept}, `;
    from = to;
  }
  return out + chars.slice(from).join('');
};

export function checkSearch(src, { seq, where, output }) {
  const fail = (at, message) => {
    throw errorAt(src, at, message);
  };

  // `within`: the unit whose body this is, or null at the top level. `start`
  // and `end`: whether ^ and $ may stand at this sequence's own ends.
  // `nameless`: a message for a name in here, where it could match nothing.
  // `inGroup`: whether this is an alternative of a group in parentheses.
  function checkSequence(s, { within, start, end, nameless, inGroup = false }) {
    const matches = s.items.filter(isMatch);
    const n = s.items.length;

    s.items.forEach((it, i) => {
      if (it.kind === 'first' && !(start && i === 0)) {
        fail(
          it.at,
          within
            ? t('{mark} stands at the start of a part of a body', { mark: code('^') })
            : t('{mark} needs a word or sentence around it, such as {example}', {
                mark: code('^'),
                example: code('w{ ^ m[...] }'),
              }),
        );
      }
      if (it.kind === 'last' && !(end && i === n - 1)) {
        fail(
          it.at,
          within
            ? t('{mark} stands at the end of a part of a body', { mark: code('$') })
            : t('{mark} needs a word or sentence around it, such as {example}', {
                mark: code('$'),
                example: code('w{ m[...] $ }'),
              }),
        );
      }
    });
    if (!matches.length)
      fail(
        s.at,
        t('Expected a unit beside {mark}', { mark: code(s.items[0].kind === 'last' ? '$' : '^') }),
      );

    // One unit, small enough for the body.
    const first = matches[0];
    let unit = null;
    const oneUnit = (inner, at) => {
      if (!unit) unit = inner;
      else if (unit !== inner && within === 's')
        fail(
          at,
          t(
            'Parts of a sentence are separated by commas, and {a} and {b} are two kinds of unit. Write {example}',
            {
              a: code(unit),
              b: code(inner),
              example: code(withCommas(src, s) ?? `s{ ${unit}[...], ${inner}[...] }`),
            },
          ),
        );
      else if (unit !== inner)
        fail(
          at,
          t(
            'A sequence holds one kind of unit, and {a} and {b} are two kinds. For one inside the other write {example}',
            {
              a: code(unit),
              b: code(inner),
              example: code(
                HOLDS[inner].includes(unit)
                  ? `${inner}{ ${unit}[...] }`
                  : `${unit}{ ${inner}[...] }`,
              ),
            },
          ),
        );
    };
    const mixed = isChoice(s);
    const eachUnit = (seqIn) => {
      for (const it of seqIn.items) {
        if (isUnit(it)) oneUnit(it.unit, it.at);
        else if (it.kind === 'group')
          it.alts.forEach((a) => {
            if (mixed && seqIn === s) unit = null;
            eachUnit(a);
          });
      }
    };
    eachUnit(s);
    const units = unitsOf(s);
    if (within && !units.every((u) => HOLDS[within].includes(u))) {
      fail(
        first.at,
        t('{outer} holds only smaller units: {units}', {
          outer: code(within),
          units: listOf(HOLDS[within].map(code)),
        }),
      );
    }
    if (!within && units.includes('s')) {
      if (units.length > 1)
        fail(
          first.at,
          t('Alternatives are of words and morphemes, not of sentences and another unit'),
        );
      const several = (seqIn) =>
        seqIn.items.length > 1 ||
        seqIn.items.some((it) => it.quant || (it.kind === 'group' && it.alts.some(several)));
      if (several(s))
        fail(s.at, t('A search stays inside one sentence, so one sentence cannot follow another'));
    }

    for (const it of matches) {
      if (it.absent) {
        if (!within)
          fail(
            it.at,
            t('{mark} needs a place where the unit is absent, such as {example}', {
              mark: code('!'),
              example: code(unit === 'm' ? 's{ !m[...] }' : 's{ !w[...] }'),
            }),
          );
        if (inGroup)
          fail(
            it.at,
            t('{mark} stands directly in the braces, not in parentheses, such as {example}', {
              mark: code('!'),
              example: code(`${within}{ !${unit}[...] }`),
            }),
          );
        if (n > 1)
          fail(
            it.at,
            t(
              '{mark} stands alone in its part. Set it off with a comma, or negate the condition, such as {example}',
              {
                mark: code('!'),
                example: code(`${unit}[!pos]`),
              },
            ),
          );
      }
    }
    if (matches.every(optional))
      fail(
        first.at,
        t('This may match nothing at all. At least one unit must be there, without {marks}', {
          marks: oneOf(['?', '*']),
        }),
      );

    // Names, bodies and alternatives.
    s.items.forEach((it) => {
      if (!isMatch(it)) return;
      const no = it.absent
        ? t('An absent unit has no name')
        : optional(it)
          ? t('A unit with {marks} may match nothing, so it has no name', {
              marks: oneOf(['?', '*']),
            })
          : nameless;
      if (isUnit(it)) {
        if (it.name && no) fail(it.nameAt, no);
        if (it.name && NAMELESS.has(it.name))
          fail(
            it.nameAt,
            t('{name} means the document. Choose another name', { name: code(it.name) }),
          );
        if (it.parts && !HOLDS[it.unit].length)
          fail(
            it.partsAt,
            t(
              'A morpheme holds nothing smaller. Conditions on it go in brackets, such as {example}',
              {
                example: code('m[gloss="..."]'),
              },
            ),
          );
        (it.parts || []).forEach((p) =>
          checkSequence(p, {
            within: it.unit,
            start: true,
            end: true,
            nameless: no || (it.quant && it.quant.max !== 1 ? repeatedName() : null),
          }),
        );
        return;
      }
      if (it.quant && (it.quant.max ?? Infinity) > SEQUENCE_REPEAT_MAX && !eachOf(it))
        fail(
          it.quant.at,
          t('A sequence in parentheses is repeated at most {max} times. Write {example}', {
            max: SEQUENCE_REPEAT_MAX,
            example: code(`{${Math.min(it.quant.min, 1)},${SEQUENCE_REPEAT_MAX}}`),
          }),
        );
      it.alts.forEach((a) =>
        checkSequence(a, {
          within,
          start: start && isChoice(s),
          end: end && isChoice(s),
          nameless: no || (it.quant && it.quant.max !== 1 ? repeatedName() : null),
          inGroup: true,
        }),
      );
      if (it.alts.length > 1) {
        for (const name of namesOfGroup(it)) {
          if (!it.alts.every((a) => namesIn(a).includes(name)))
            fail(
              it.alts.map((a) => firstNamed(a, name)).find(Boolean),
              t(
                '{name} is not in every alternative, so it may match nothing. Give each alternative the name',
                {
                  name: code(name),
                },
              ),
            );
        }
      }
    });
  }
  const repeatedName = () => t('Something inside a repeated unit has no name');

  checkSequence(seq, { within: null, start: false, end: false, nameless: null });

  // Each name once along any one way through the pattern.
  const seen = new Set();
  const once = (seqIn, taken) => {
    for (const it of seqIn.items) {
      if (isUnit(it)) {
        if (it.name) {
          if (taken.has(it.name))
            fail(it.nameAt, t('{name} is given twice', { name: code(it.name) }));
          taken.add(it.name);
        }
        (it.parts || []).forEach((p) => once(p, taken));
      } else if (it.kind === 'group') {
        const each = it.alts.map((a) => {
          const own = new Set(taken);
          once(a, own);
          return own;
        });
        each.forEach((own) => own.forEach((x) => taken.add(x)));
      }
    }
  };
  once(seq, seen);

  const named = (r) => {
    if (!r.doc && !seen.has(r.name))
      fail(
        r.at,
        seen.size
          ? t('No unit is named {name}. The names here are {names}', {
              name: code(r.name),
              names: listOf([...seen].map(code)),
            })
          : t('No unit is named {name}. A name is given after the unit, such as {example}', {
              name: code(r.name),
              example: code(`m[...]@${r.name}`),
            }),
      );
  };
  for (const w of where) {
    if (w.kind === 'compare') {
      named(w.left);
      named(w.right);
    }
  }
  (output?.keys || []).forEach(named);
}
