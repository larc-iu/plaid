// Narrowing a search to one row of its `count by` table: the pattern without
// its count, and each value counted by asked for where it was found.
//
//   m[gloss="-NMZ"]@a count by a.form     bə
//   m[gloss="-NMZ" & form="bə"]@a
//
//   m[]@a count by a.entry                one entry, spelled ka
//   m[entry="ka" & entry.id="01a0..."]@a

import { TT, lexPartial } from './lexer.js';
import { allOf, isSpelling } from './entries.js';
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

// The conditions an item asks for together.
const asked = (it) => (it.cond ? allOf(it.cond) : []);

// Whether an item asks for `value` in `field` as it is, so that the row's own
// test would only say it again.
const asks = (it, field, value) =>
  asked(it).some(
    (c) =>
      c.kind === 'test' &&
      c.op === '=' &&
      // name-ok: format grammar, two fields as the pattern writes them
      c.field.name === field.name &&
      c.field.quoted === field.quoted &&
      c.value.text === value,
  );
const isId = (c) => c?.kind === 'id' && c.op === '=';
// The spelling of an entry an item asks for with no id after it.
const spellingOf = (it, form) =>
  asked(it).find((c, i, all) => isSpelling(c) && c.value.text === form && !isId(all[i + 1]));

/**
 * `src`, a pattern with a `count by`, narrowed to the row with `values`, one
 * text for each key in order, or { form, id } for an entry. The row is of that
 * one entry, so it is named by its id even when no other is spelled like it: one
 * added later would else be found by a search that was saved. Null when it
 * cannot be narrowed: a pattern that does not parse or counts nothing by a
 * value, an empty value, which none can ask for, or a value of a repeated unit.
 * The name of one is its first copy, and a test in its brackets is of them all.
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
  const code = tokens.filter((tok) => tok.type !== TT.COMMENT);
  const chars = [...src];
  const count = tokens.find(
    (tok) => tok.line === tree.output.at.line && tok.col === tree.output.at.col,
  );

  // What goes in, by the place it goes in at, and in the order of the keys.
  const added = new Map();
  const inserts = [];
  // The items whose spelling of an entry an id goes after.
  const spelled = new Set();
  const documents = [];
  keys.forEach((key, i) => {
    if (key.doc) {
      documents.push(`doc = ${quote(values[i])}`);
      return;
    }
    const { name, quoted } = key.field;
    const field = quoted ? fieldName(name) : name;
    const value = values[i];
    for (const it of unitsNamed(tree.seq, key.name)) {
      const tests = added.get(it) ?? [];
      added.set(it, tests);
      if (!value.id) {
        if (!asks(it, key.field, value)) tests.push(`${field}=${quote(value)}`);
        continue;
      }
      if (asked(it).some((c) => isId(c) && c.id === value.id)) continue;
      const spelling = spellingOf(it, value.form);
      if (!spelling) tests.push(...entryTests(value, field));
      else {
        // The id goes directly after the spelling it is to be read with:
        // the field, the = and the text.
        const { line, col } = spelling.at;
        const at = code.findIndex((tok) => tok.line === line && tok.col === col);
        spelled.add(it);
        inserts.push([code[at + 2].end, ` & ${entryTests(value, field).at(-1)}`]);
      }
    }
  });

  const narrowed = [...added.keys()].filter((it) => added.get(it).length || spelled.has(it));
  if (narrowed.some((it) => it.quant && it.quant.max !== 1)) return null;
  for (const [it, tests] of added) {
    if (!tests.length) continue;
    const written = tests.join(' & ');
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
