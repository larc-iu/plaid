// The messages the package's code writes (a warning, a problem, a note, a
// loss report's sentence, a label), as data: `{message, values}`, where
// `message` is the English text in ICU MessageFormat, as plaid-ui's I18N.md
// says, and `values` what fills it in. The English is the message's name:
// the apps' catalogs translate it under that same text. The package keeps no
// language and reads none. It renders English itself (formatMessage), and an
// app shows a message in its own language where it shows it (plaid-ui's
// tm()), as the converter's tool does with the French catalogs.
//
// A value may itself be a message (`{error: message(...)}`): it is shown in
// the same language before it fills its place. A plain string where a
// message is expected is text that is already final, from a file or a
// server, and is shown as it is.
//
// `msg` marks a message held in a module-level constant, a table of labels,
// and returns the English. The place that uses it makes the message:
// `message(LABEL, values)`.

import { IntlMessageFormat } from 'intl-messageformat';

// Under vitest, a message used as text (a join, a template, String(), a +,
// a React key) throws, where it would read "[object Object]". The property
// is not enumerable and its key is a symbol, so a message still has only
// its two own keys, and a copy or a JSON of it does not carry it. Outside
// the tests nothing is added: a screen that missed tm() shows the wrong
// text rather than breaking.
const STRICT = typeof process !== 'undefined' && Boolean(process.env?.VITEST);
const usedAsText = (text) => () => {
  throw new TypeError(`A message was used as text, not shown: ${text}`);
};

/**
 * A message: the English text in ICU MessageFormat, and its values. It
 * always has both, so an error-like `{message}` from elsewhere is not one.
 */
export const message = (text, values) => {
  const m = { message: text, values: values ?? {} };
  if (STRICT) Object.defineProperty(m, Symbol.toPrimitive, { value: usedAsText(text) });
  return m;
};

/**
 * Messages or text shown one after another, `separator` between them, as one
 * message: a line of sentences, a list of values. Its English is only the
 * places of its parts, so it reads the same in every language but for what
 * the parts say.
 */
export const joined = (parts, separator = '') => {
  const values = { s: separator };
  parts.forEach((p, i) => {
    values[`p${i}`] = isMessage(p) ? p : String(p);
  });
  return message(parts.map((_, i) => `{p${i}}`).join('{s}'), values);
};

/** Marks a message held in a module-level constant. */
export const msg = (text) => text;

/**
 * Whether `x` is a message: a plain object of `message` (a string) and
 * `values` (an object), and nothing else. Not text, and not an error or
 * another object that has a `message`.
 */
export const isMessage = (x) =>
  x !== null &&
  typeof x === 'object' &&
  Object.getPrototypeOf(x) === Object.prototype &&
  typeof x.message === 'string' &&
  x.values !== null &&
  typeof x.values === 'object' &&
  Object.keys(x).length === 2;

/**
 * `values` with each value that is a message shown by `show`: the same
 * object when none is.
 */
export const valuesShown = (values, show) => {
  if (!values) return values;
  let out = values;
  for (const k in values) {
    if (!isMessage(values[k])) continue;
    if (out === values) out = { ...values };
    out[k] = show(values[k]);
  }
  return out;
};

// Each message's compiled form, by its English, which alone decides it.
// Null is a message that does not parse.
const compiled = new Map();

/**
 * The message in English, its values filled in. Text is returned as it is.
 * A message that does not parse, or lacks a value, shows as written, as the
 * apps show it.
 */
export function formatMessage(m) {
  if (!isMessage(m)) return m;
  let format = compiled.get(m.message);
  if (format === undefined) {
    try {
      // Tags are text, as in the apps' t().
      format = new IntlMessageFormat(m.message, 'en', undefined, { ignoreTag: true });
    } catch {
      format = null;
    }
    compiled.set(m.message, format);
  }
  if (!format) return m.message;
  try {
    return format.format(valuesShown(m.values, formatMessage));
  } catch {
    return m.message;
  }
}

/**
 * An error the package throws for a person to read. Its `message` is the
 * English, and `messageId` and `values` are the message, for an app to show
 * in its own language (plaid-ui's tm() takes the error itself). Given text,
 * it is that text and has no `messageId`.
 */
export class FormatError extends Error {
  constructor(m, options) {
    super(formatMessage(m), options);
    if (isMessage(m)) {
      this.messageId = m.message;
      this.values = m.values;
    }
  }
}

/** What a thrown error says, as a message when it is one, else its text. */
export const messageOf = (error) =>
  error?.messageId !== undefined
    ? message(error.messageId, error.values)
    : String(error?.message ?? error);
