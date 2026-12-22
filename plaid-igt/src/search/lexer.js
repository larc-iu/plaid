// The tokens of a search pattern.
//
// Each token carries its 1-based {line, col} and its {start, end} offsets in
// the pattern, all counted in code points, and `text`, itself as written.
//
//   "text"      \" and \\ are the quote and the backslash, \n and \t a line
//               break and a tab, and a backslash before anything else is
//               dropped
//   /regex/i    raw: every backslash stays as written, but \/ is a slash
//   `name`      a field name that is not a plain word, \` and \\ as above
//   # ...       a comment, to the end of the line

import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { code, errorAt } from './errors.js';

export const TT = Object.freeze({
  IDENT: 'IDENT',
  NAME: 'NAME', // `a name in backticks`
  STRING: 'STRING',
  REGEX: 'REGEX', // value { pattern, ignoreCase }
  NUMBER: 'NUMBER',
  // The next two only from lexPartial.
  COMMENT: 'COMMENT',
  UNKNOWN: 'UNKNOWN', // a character no pattern has
  EOF: 'EOF',
});

// The punctuation, longest first. A token's type is the text itself.
const PUNCTUATION = [
  '..',
  '!=',
  '{',
  '}',
  '[',
  ']',
  '(',
  ')',
  ',',
  '=',
  '&',
  '|',
  '!',
  '.',
  '^',
  '$',
  '@',
  '?',
  '*',
  '+',
];
const CURLY_QUOTES = new Set(['“', '”', '„', '«', '»', '‘', '’']);
const NAME_START = /[\p{L}_]/u;
const NAME_PART = /[\p{L}\p{M}\p{N}_]/u;
const DIGIT = /[0-9]/;

/** The tokens of `src`, an EOF token last. Throws a SearchPatternError. */
export const lex = (src) => read(src, false);

/**
 * The tokens of a pattern being typed: what lex() gives, but nothing is an
 * error. A text, regex or backticked name with no end runs to the end of its
 * line and has `open` true, an empty one is kept, and comments are tokens too.
 */
export const lexPartial = (src) => read(src, true);

function read(src, partial) {
  const chars = [...src];
  const tokens = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (n = 1) => {
    for (let k = 0; k < n; k += 1) {
      if (chars[i] === '\n') {
        line += 1;
        col = 1;
      } else col += 1;
      i += 1;
    }
  };
  const here = () => ({ line, col });
  const fail = (message, at = here()) => {
    if (!partial) throw errorAt(src, at, message);
  };
  // Whether the delimiter opened last has no end.
  let open = false;
  const push = (type, value, from, start) => {
    tokens.push({
      type,
      value,
      text: chars.slice(start, i).join(''),
      line: from.line,
      col: from.col,
      start,
      end: i,
      ...(open && { open }),
    });
    open = false;
  };

  // What stands between the delimiter here and the next one, the escapes read
  // by `escape(c)`. The error of an open one is at its start.
  const delimited = (close, escape) => {
    const from = here();
    advance();
    let value = '';
    let escaped = false;
    while (chars[i] !== close) {
      if (i >= chars.length || chars[i] === '\n') {
        fail(
          escaped
            ? t(
                'Expected a closing {quote} on this line but found none. {notClosing} does not close it, and {backslash} is a backslash',
                { quote: close, notClosing: code(`\\${close}`), backslash: code('\\\\') },
              )
            : t('Expected a closing {quote} on this line but found none', { quote: close }),
          from,
        );
        open = true;
        return value;
      }
      if (chars[i] === '\\' && i + 1 < chars.length && chars[i + 1] !== '\n') {
        value += escape(chars[i + 1]);
        escaped ||= chars[i + 1] === close;
        advance(2);
      } else {
        value += chars[i];
        advance();
      }
    }
    advance();
    return value;
  };
  const textEscape = (c) => ({ n: '\n', t: '\t' })[c] ?? c;

  while (i < chars.length) {
    const c = chars[i];
    if (/\s/.test(c)) {
      advance();
      continue;
    }
    const from = here();
    const start = i;
    if (c === '#') {
      while (i < chars.length && chars[i] !== '\n') advance();
      if (partial) push(TT.COMMENT, null, from, start);
      continue;
    }
    if (c === '"') {
      const value = delimited('"', textEscape);
      if (!value)
        fail(
          t('Expected text between the quotes but found none. For an empty field write {example}', {
            example: code('m[!gloss]'),
          }),
          from,
        );
      push(TT.STRING, value, from, start);
    } else if (c === '`') {
      const value = delimited('`', textEscape);
      if (!value) fail(t('Expected a field name between the backticks but found none'), from);
      push(TT.NAME, value, from, start);
    } else if (c === '/') {
      const pattern = delimited('/', (e) => (e === '/' ? e : `\\${e}`));
      if (!pattern)
        fail(t('Expected a regular expression between the slashes but found none'), from);
      const flagsAt = here();
      let flags = '';
      while (i < chars.length && NAME_PART.test(chars[i])) {
        flags += chars[i];
        advance();
      }
      if (flags && flags !== 'i')
        fail(
          t(
            'Expected {flag}, to ignore case, or nothing after the regular expression but found {found}',
            {
              flag: '“i”',
              found: `“${flags}”`,
            },
          ),
          flagsAt,
        );
      push(TT.REGEX, { pattern, ignoreCase: flags === 'i' }, from, start);
    } else if (NAME_START.test(c)) {
      while (i < chars.length && NAME_PART.test(chars[i])) advance();
      push(TT.IDENT, chars.slice(start, i).join(''), from, start);
    } else if (DIGIT.test(c)) {
      while (i < chars.length && DIGIT.test(chars[i])) advance();
      push(TT.NUMBER, Number(chars.slice(start, i).join('')), from, start);
    } else {
      const mark = PUNCTUATION.find((p) => p === chars.slice(i, i + p.length).join(''));
      if (!mark) {
        fail(
          c === "'"
            ? t('Expected a double quote, {quote}, but found {found}', { quote: '"', found: c })
            : CURLY_QUOTES.has(c)
              ? t('Expected a straight quote, {quote}, but found {found}', { quote: '"', found: c })
              : t('Expected a part of a pattern but found the character “{c}”', { c }),
        );
        advance();
        push(TT.UNKNOWN, c, from, start);
        continue;
      }
      advance(mark.length);
      push(mark, mark, from, start);
    }
  }
  push(TT.EOF, null, here(), i);
  return tokens;
}
