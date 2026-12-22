// Writing a person's text into a search pattern, safely. The one place that
// knows the pattern language's quoting: the simple form, the examples and
// anything else that writes a pattern come here. lexer.js reads back exactly
// what is written here.

/** `text` as a quoted text. */
export const quote = (text) =>
  `"${String(text)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')}"`;

/**
 * A regex as a regex literal, `/.../`, with `i` to ignore case. It goes in as
 * it is but for the slash, which would end it, and a line break. An escape
 * pair stays a pair. A lone backslash at the end leaves the literal open, and
 * the pattern then says so, as the regex itself is wrong.
 */
export const regexLiteral = (regex, ignoreCase = false) => {
  let out = '';
  const s = String(regex);
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      out += s[i + 1] === '\n' ? '\\n' : c + s[i + 1];
      i += 1;
    } else if (c === '/') out += '\\/';
    else if (c === '\n') out += '\\n';
    else out += c;
  }
  return `/${out}/${ignoreCase ? 'i' : ''}`;
};

const PLAIN_NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

/** The names a pattern keeps for itself inside brackets. */
export const BUILT_IN_FIELDS = Object.freeze(['form', 'entry']);

/** Whether a field in a pattern ({ name, quoted }) is the pattern's own
 * `entry`. */
export const isEntryField = ({ name, quoted }) => !quoted && name.toLowerCase() === 'entry';

/** The tests that name one entry among those spelled alike: its spelling, to
 * read, and its id. `field` is `entry` as the pattern has it. */
export const entryTests = ({ form, id }, field = 'entry') => [
  `${field}=${quote(form)}`,
  `${field}.id=${quote(id)}`,
];

/**
 * A project's field name as it stands in a pattern: bare when it is a plain
 * word, else in backticks. A field the project itself named "form" or
 * "entry" takes them too, since the bare word is the pattern's own.
 */
export const fieldName = (name) =>
  PLAIN_NAME.test(name) && !BUILT_IN_FIELDS.includes(name.toLowerCase())
    ? name
    : `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\n/g, '\\n')}\``;
