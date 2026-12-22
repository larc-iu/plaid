// Narrowing a search to one row of its `count by` table: the pattern without
// its count, and each value counted by asked for where it was found.
//
//   m[gloss="-NMZ"]@a count by a.form     bə
//   m[gloss="-NMZ" & form="bə"]@a
//
//   m[]@a count by a.entry                ka, the second of three
//   m[entry="ka" & entry.id="01a0..."]@a

import { TT, lexPartial } from './lexer.js';
import { entryTests, fieldName, quote } from './literals.js';
import { parse } from './parser.js';

const unitsNamed = (seq, name) =>
  seq.items.flatMap((it) =>
    it.kind === 'unit'
      ? [...(it.name === name ? [it] : []), ...(it.parts || []).flatMap((p) => unitsNamed(p, name))]
      : it.kind === 'group'
        ? it.alts.flatMap((a) => unitsNamed(a, name))
        : [],
  );

// Whether an item asks for `value` in `field` as it is, so that the row's own
// test would only say it again.
const asks = (it, field, value) => {
  const said = (c) =>
    c?.kind === 'and'
      ? c.args.some(said)
      : c?.kind === (value.id ? 'id' : 'test') &&
        c.op === '=' &&
        // Two fields as the pattern writes them, no guess from what a name says.
        c.field.name === field.name &&
        c.field.quoted === field.quoted &&
        (value.id ? c.id === value.id : c.value.text === value);
  return said(it.cond);
};

/**
 * `src`, a pattern with a `count by`, narrowed to the row with `values`, one
 * text for each key in order, or { form, id } for one entry of several spelled
 * alike. Null when it cannot be: a pattern that does not
 * parse or counts nothing by a value, or an empty value, which none can ask
 * for.
 */
export function refinePattern(src, values) {
  let tree;
  try {
    tree = parse(src);
  } catch {
    return null;
  }
  const keys = tree.output?.keys ?? [];
  if (!keys.length || values.length !== keys.length || values.some((v) => !v)) return null;

  const tokens = lexPartial(src);
  const chars = [...src];
  const count = tokens.find(
    (tok) => tok.line === tree.output.at.line && tok.col === tree.output.at.col,
  );

  // What goes in, by the place it goes in at, and in the order of the keys.
  const added = new Map();
  const documents = [];
  keys.forEach((key, i) => {
    if (key.doc) {
      documents.push(`doc = ${quote(values[i])}`);
      return;
    }
    const { name, quoted } = key.field;
    const field = quoted ? fieldName(name) : name;
    const value = values[i];
    const [spelled, byId] = value.id
      ? entryTests(value, field)
      : [`${field}=${quote(value)}`, null];
    for (const it of unitsNamed(tree.seq, key.name)) {
      const tests = added.get(it) ?? [];
      if (!asks(it, key.field, value.id ? value.form : value)) tests.push(spelled);
      if (byId && !asks(it, key.field, value)) tests.push(byId);
      added.set(it, tests);
    }
  });

  const inserts = [];
  for (const [it, tests] of added) {
    if (!tests.length) continue;
    const written = tests.join(' & ');
    const code = tokens.filter((tok) => tok.type !== TT.COMMENT);
    const at = code.findIndex((tok) => tok.start === it.start);
    const open = code[at + 1];
    if (open.type !== '[') inserts.push([code[at].end, `[${written}]`]);
    else {
      const shut = code.slice(at).find((tok) => tok.type === ']');
      if (it.cond?.kind === 'or') inserts.push([open.end, '('], [shut.start, `) & ${written}`]);
      else inserts.push([shut.start, it.cond ? ` & ${written}` : written]);
    }
  }
  inserts.sort((a, b) => a[0] - b[0]);

  let out = '';
  let from = 0;
  for (const [at, text] of inserts) {
    out += chars.slice(from, at).join('') + text;
    from = at;
  }
  out = (out + chars.slice(from, count.start).join('')).trimEnd();
  if (!documents.length) return out;
  // After a comment the line has to end first.
  const gap = lexPartial(out).at(-2)?.type === TT.COMMENT ? '\n' : ' ';
  return `${out}${gap}${tree.where.length ? 'and' : 'where'} ${documents.join(' and ')}`;
}
