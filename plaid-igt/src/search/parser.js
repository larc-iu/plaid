// Search pattern text to a tree. parse(src) reads the grammar and then holds
// the tree to the rules that need no project (check.js), so what it returns
// is a pattern that means something. compile.js reads the project's part.
//
// The tree. Every node has `at`, its {line, col}:
//
//   Search  { seq, where: Where[], output: null | { keys: Key[], at } }
//   Seq     { items: Item[], at }
//   Item    { kind: 'unit', unit: 's'|'w'|'m', cond: Cond|null, parts: Seq[]|null,
//             quant: Quant|null, name: string|null, nameAt, absent, loose, at,
//             start, headEnd, end }    where it stands in the pattern, its name
//                            left out, and where its brackets end
//           { kind: 'group', alts: Seq[], quant, absent, loose, at }
//           { kind: 'first' } | { kind: 'last' }              ^ and $
//           `absent` is a ! in front, `loose` a .. before it
//   Quant   { min, max, at }                                 max null: no end
//   Cond    { kind: 'and'|'or', args: Cond[] } | { kind: 'not', arg: Cond }
//           { kind: 'test', field, op: '='|'!=', value: Value }
//           { kind: 'filled', field }
//           { kind: 'origin', field, state }
//           { kind: 'id', field, op, id, idAt }   the entry itself, by its id
//   Field   { name, quoted, at }
//   Value   { text } | { regex, ignoreCase }
//   Where   { kind: 'doc', field: Field|null, op, value }
//           { kind: 'compare', op, left: Ref, right: Ref }
//   Ref     { name, field: Field, at }
//   Key     Ref | { doc: true, at }
//
// Definitions (`let`) are gone from the tree: a value named by one is that
// value where it is used.

import { PROV } from '../../../plaid-convert/src/client/provenance.js';
import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { regexError } from './values.js';
import { code, errorAt, oneOf } from './errors.js';
import { isEntryField, quote } from './literals.js';
import { TT, lex } from './lexer.js';
import { checkSearch } from './check.js';

/** The largest number a repetition takes, core's own bound. + and * have no
 * bound for a unit. A sequence in parentheses takes less (check.js). */
const REPEAT_MAX = 16;

const UNITS = new Set(['s', 'w', 'm']);
/** The states `.prov =` takes. */
export const PROV_WORDS = Object.freeze(['human', 'machine', 'contributed', 'verified', 'checked']);

export function parse(src) {
  const tokens = lex(src);
  const lets = new Map();
  let pos = 0;

  const peek = (k = 0) => tokens[Math.min(pos + k, tokens.length - 1)];
  const at = (type, k = 0) => peek(k).type === type;
  const word = (w, k = 0) => at(TT.IDENT, k) && peek(k).value === w;
  const next = () => {
    const tok = peek();
    if (tok.type !== TT.EOF) pos += 1;
    return tok;
  };
  const place = (tok = peek()) => ({ line: tok.line, col: tok.col });
  const fail = (message, tok = peek()) => {
    throw errorAt(src, tok, message);
  };
  const found = (tok = peek()) =>
    tok.type === TT.EOF ? t('the end of the pattern') : code(tok.text);
  const expect = (type, message = (f) => t('Expected {token} but found {found}', f)) => {
    if (!at(type)) fail(message({ token: code(type), found: found() }));
    return next();
  };

  // ---- the whole ----

  function search() {
    while (word('let')) definition();
    if (at(TT.EOF))
      fail(
        t('Expected a sentence, word or morpheme, such as {examples}, but found {found}', {
          examples: code('w[form="..."]'),
          found: found(),
        }),
      );
    const stray = () => {
      if (at(')') || at('}') || at(']')) fail(t('This {found} closes nothing', { found: found() }));
    };
    stray();
    const seq = sequence(() => at(TT.EOF) || word('where') || word('count'));
    stray();
    if (at(','))
      fail(
        t(
          'A comma stands only inside braces. For parts in any order in one sentence write {code}',
          {
            code: code('s{ ..., ... }'),
          },
        ),
      );
    const where = [];
    if (word('where')) {
      do {
        next();
        where.push(whereTest());
      } while (word('and'));
    }
    if (word('or'))
      fail(
        t(
          'Conditions after {where} are joined with {and}. For either of two values write {example}',
          { where: code('where'), and: code('and'), example: code('doc = /^(A|B)$/') },
        ),
      );
    const output = word('count') ? count() : null;
    if (output && word('where'))
      fail(t('{where} comes before {counted}', { where: code('where'), counted: code('count') }));
    if (!at(TT.EOF))
      fail(
        where.length || output
          ? t('Expected the end of the pattern but found {found}', { found: found() })
          : unexpectedItem(),
      );
    return { seq, where, output };
  }

  function definition() {
    next();
    const name = expect(TT.IDENT, (f) => t('Expected a name to define but found {found}', f));
    if (lets.has(name.value)) fail(t('“{name}” is defined twice', { name: name.value }), name);
    expect('=');
    lets.set(name.value, value());
  }

  function count() {
    const from = place(next());
    const keys = [];
    if (word('by')) {
      do {
        next();
        keys.push(key());
      } while (at(','));
    }
    return { keys, at: from };
  }

  function key() {
    if (word('doc')) {
      const tok = next();
      if (at('.'))
        fail(
          t('Counting goes by document or by a field of a named unit. Write {examples}', {
            examples: oneOf(['doc', 'a.form']),
          }),
        );
      return { doc: true, at: place(tok) };
    }
    return ref();
  }

  function ref() {
    const name = expect(TT.IDENT, (f) =>
      t('Expected a name given with {mark}, such as {example}, but found {found}', {
        ...f,
        mark: code('@'),
        example: code('a.form'),
      }),
    );
    expect('.', (f) =>
      t('Expected {token} and a field of “{name}” but found {found}', { ...f, name: name.value }),
    );
    return { name: name.value, field: field(), at: place(name) };
  }

  function whereTest() {
    if (word('doc')) {
      const from = place(next());
      let docField = null;
      if (at('.')) {
        next();
        docField = field();
      }
      return { kind: 'doc', field: docField, op: operator(), value: value(), at: from };
    }
    const left = ref();
    const op = operator();
    if (at(TT.STRING) || at(TT.REGEX))
      fail(
        t(
          'Expected a field of another named unit but found {found}. A text or a regular expression is tested inside brackets',
          {
            found: found(),
          },
        ),
      );
    return { kind: 'compare', op, left, right: ref(), at: left.at };
  }

  // ---- sequences ----

  const startsItem = () =>
    (at(TT.IDENT) && UNITS.has(peek().value)) || at('(') || at('!') || at('^') || at('$');

  function unexpectedItem() {
    const f = { found: found() };
    if (at(TT.IDENT) && UNITS.has(peek().value.toLowerCase()))
      return t('Expected {unit}, a small letter, but found {found}', {
        ...f,
        unit: code(peek().value.toLowerCase()),
      });
    if (at(TT.IDENT) || at(TT.NAME) || at(TT.STRING) || at(TT.REGEX))
      return t(
        'Expected {s} for a sentence, {w} for a word or {m} for a morpheme but found {found}',
        {
          ...f,
          s: code('s'),
          w: code('w'),
          m: code('m'),
        },
      );
    if (at('['))
      return t('Expected {units} before the brackets but found {found}', {
        ...f,
        units: oneOf(['s', 'w', 'm']),
      });
    if (at('{') || at('?') || at('*') || at('+') || at('@'))
      return t(
        'Expected a unit before {found}. The order is brackets, braces, repetition, name, as in {example}',
        {
          ...f,
          example: code('w[...]{ ... }+ @a'),
        },
      );
    return t('Expected a unit, such as {examples}, but found {found}', {
      ...f,
      examples: oneOf(['w[]', 'm[]']),
    });
  }

  // Items until `ends()`. `..` stands between two of them.
  function sequence(ends) {
    const from = place();
    const items = [];
    let loose = false;
    while (!ends()) {
      if (at('..')) {
        if (!items.length || loose || items[items.length - 1].kind === 'first')
          fail(t('Expected a unit before {token}', { token: code('..') }));
        next();
        loose = true;
        continue;
      }
      if (!startsItem()) {
        if (items.length && !loose && (at(',') || at('|') || at('}') || at(')') || at(TT.EOF)))
          break;
        fail(unexpectedItem());
      }
      if (loose && at('$')) fail(t('Expected a unit after {token}', { token: code('..') }));
      items.push({ ...item(), loose });
      loose = false;
    }
    if (loose)
      fail(
        t('Expected a unit after {token} but found {found}', {
          token: code('..'),
          found: found(),
        }),
      );
    if (!items.length) fail(unexpectedItem());
    return { items, at: from };
  }

  function item() {
    const from = place();
    if (at('^')) {
      next();
      return { kind: 'first', at: from };
    }
    if (at('$')) {
      next();
      return { kind: 'last', at: from };
    }
    const absent = at('!');
    if (absent) {
      next();
      if (!((at(TT.IDENT) && UNITS.has(peek().value)) || at('(')))
        fail(
          t('Expected a unit or a sequence in parentheses after {token} but found {found}', {
            token: code('!'),
            found: found(),
          }),
        );
    }
    if (at('(')) {
      const open = next();
      const alts = [];
      do {
        if (alts.length) next();
        alts.push(sequence(() => at('|') || at(')')));
      } while (at('|'));
      if (!at(')'))
        fail(
          t(
            'Expected {token} to close the parenthesis of line {line}, column {col}, but found {found}',
            {
              token: code(')'),
              line: open.line,
              col: open.col,
              found: found(),
            },
          ),
        );
      next();
      const quant = quantifier();
      if (at('@')) fail(t('A name goes on a unit inside the parentheses, not on the parentheses'));
      return { kind: 'group', alts, quant, absent, at: from };
    }
    const { value: unit, start } = next();
    let cond = null;
    if (at('[')) {
      const open = next();
      if (!at(']')) cond = disjunction();
      if (!at(']'))
        fail(
          t(
            'Expected {token} to close the bracket of line {line}, column {col}, but found {found}',
            {
              token: code(']'),
              line: open.line,
              col: open.col,
              found: found(),
            },
          ),
        );
      next();
    }
    const { end: headEnd } = tokens[pos - 1];
    let parts = null;
    let partsAt = null;
    if (at('{') && !at(TT.NUMBER, 1)) {
      const open = next();
      partsAt = place(open);
      parts = [];
      do {
        if (parts.length) next();
        parts.push(sequence(() => at(',') || at('}')));
      } while (at(','));
      if (!at('}'))
        fail(
          t('Expected {token} to close the brace of line {line}, column {col}, but found {found}', {
            token: code('}'),
            line: open.line,
            col: open.col,
            found: found(),
          }),
        );
      next();
    }
    const quant = quantifier();
    const { end } = tokens[pos - 1];
    let name = null;
    let nameAt = null;
    if (at('@')) {
      next();
      const tok = expect(TT.IDENT, (f) =>
        t('Expected a name after {mark} but found {found}', { ...f, mark: code('@') }),
      );
      name = tok.value;
      nameAt = place(tok);
    }
    return {
      kind: 'unit',
      unit,
      cond,
      parts,
      partsAt,
      quant,
      name,
      nameAt,
      absent,
      at: from,
      start,
      headEnd,
      end,
    };
  }

  function quantifier() {
    const from = place();
    const simple = { '?': [0, 1], '*': [0, null], '+': [1, null] }[peek().type];
    if (simple) {
      next();
      return { min: simple[0], max: simple[1], at: from };
    }
    if (!at('{') || !at(TT.NUMBER, 1)) return null;
    next();
    const min = next().value;
    let max = min;
    if (at(',')) {
      next();
      max = at(TT.NUMBER) ? next().value : null;
    }
    expect('}');
    if ((max ?? 0) > REPEAT_MAX || min > REPEAT_MAX)
      fail(t('The largest number a repetition takes is {max}', { max: REPEAT_MAX }), from);
    if (max !== null && (min > max || max === 0))
      fail(
        t('Expected a smaller number, then a larger one, such as {example}, but found {found}', {
          example: code('{2,4}'),
          found: code(`{${min === max ? min : `${min},${max}`}}`),
        }),
        from,
      );
    return { min, max, at: from };
  }

  // ---- conditions ----

  const joined = (kind, args) => (args.length === 1 ? args[0] : { kind, args });

  function disjunction() {
    const args = [conjunction()];
    while (at('|')) {
      next();
      args.push(conjunction());
    }
    return joined('or', args);
  }

  function conjunction() {
    const args = [condition()];
    while (at('&')) {
      next();
      args.push(condition());
    }
    if (at(',') || word('and') || word('or'))
      fail(
        t('Expected {and}, {or} or {close} but found {found}', {
          and: code('&'),
          or: code('|'),
          close: code(']'),
          found: found(),
        }),
      );
    return joined('and', args);
  }

  function condition() {
    if (at('!')) {
      next();
      return { kind: 'not', arg: condition() };
    }
    if (at('(')) {
      next();
      const inner = disjunction();
      expect(')');
      return inner;
    }
    return test();
  }

  function field() {
    if (!at(TT.IDENT) && !at(TT.NAME))
      fail(t('Expected a field name but found {found}', { found: found() }));
    const tok = next();
    return { name: tok.value, quoted: tok.type === TT.NAME, at: place(tok) };
  }

  function test() {
    const f = field();
    if (at('.')) {
      next();
      if (word('id')) return entryId(f);
      if (!word(PROV.key))
        fail(
          isEntryField(f)
            ? t('Expected {tokens} but found {found}', {
                tokens: oneOf([PROV.key, 'id']),
                found: found(),
              })
            : t('Expected {token} but found {found}', { token: code(PROV.key), found: found() }),
        );
      next();
      if (!at('='))
        fail(
          t('Expected {token} but found {found}. For the opposite write {example}', {
            token: code('='),
            found: found(),
            example: code('!gloss.prov = human'),
          }),
        );
      next();
      if (!at(TT.IDENT) || !PROV_WORDS.includes(peek().value))
        fail(
          t('Expected {words} but found {found}', {
            words: oneOf(PROV_WORDS),
            found: found(),
          }),
        );
      return { kind: 'origin', field: f, state: next().value, at: f.at };
    }
    if (at('=') || at('!='))
      return { kind: 'test', field: f, op: next().type, value: value(), at: f.at };
    const ends = ['&', '|', ')', ']', ',', TT.EOF].includes(peek().type);
    if (!ends && !word('and') && !word('or'))
      fail(
        t(
          'Expected {tokens} after the field name but found {found}. A field name that is not one plain word goes in backticks, such as {example}',
          { tokens: oneOf(['=', '!=']), found: found(), example: code('`Part of Speech`') },
        ),
      );
    return { kind: 'filled', field: f, at: f.at };
  }

  // The entry linked to, by the id that stays its own whatever is spelled like
  // it. Written out in place, so that entryIdsIn (entries.js) finds it.
  function entryId(f) {
    if (!isEntryField(f))
      fail(t('Only {entry} has an {id}', { entry: code('entry'), id: code('id') }));
    next();
    const op = operator();
    if (!at(TT.STRING))
      fail(t('Expected the id of an entry in quotes but found {found}', { found: found() }));
    const tok = next();
    return { kind: 'id', field: f, op, id: tok.value, idAt: place(tok), at: f.at };
  }

  function operator() {
    if (!at('=') && !at('!='))
      fail(
        t('Expected {tokens} but found {found}', { tokens: oneOf(['=', '!=']), found: found() }),
      );
    return next().type;
  }

  function value() {
    const tok = peek();
    if (tok.type === TT.STRING) return { text: next().value };
    if (tok.type === TT.REGEX) {
      const { pattern, ignoreCase } = next().value;
      const v = { regex: pattern, ignoreCase };
      const error = regexError(v);
      if (error && ignoreCase && !regexError({ regex: pattern }))
        fail(t('Check your regex: {error} Take the “i” off its end', { error }), tok);
      if (error) fail(t('Check your regex: {error}', { error }), tok);
      return v;
    }
    if (tok.type === TT.IDENT) {
      if (!lets.has(tok.value))
        fail(
          t(
            'Expected a text, a regular expression or a name defined with {let} but found {found}. A text goes in quotes, such as {example}',
            {
              let: code('let'),
              found: found(),
              example: code(quote(tok.text)),
            },
          ),
        );
      return lets.get(next().value);
    }
    return fail(
      t('Expected a text in quotes or a regular expression between slashes but found {found}', {
        found: found(),
      }),
    );
  }

  const tree = search();
  checkSearch(src, tree);
  return tree;
}
