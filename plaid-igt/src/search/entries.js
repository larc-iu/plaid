// One lexicon entry named by its id: `entry="ka" & entry.id="01a0..."`.
//
// Entries spelled alike are told apart on screen by a number, and the number
// moves when they are put in another order or one is deleted. The id does not,
// so a pattern that is kept names the entry by it. The spelling before it is
// for the reader.

import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { code } from './errors.js';
import { TT, lexPartial } from './lexer.js';
import { isEntryField } from './literals.js';

/** The ids of the entries a pattern names, each once and in order, whether or
 * not it can be read as a whole. */
export function entryIdsIn(src) {
  const tokens = lexPartial(src).filter((tok) => tok.type !== TT.COMMENT);
  const ids = tokens.flatMap((tok, i) => {
    const [dot, id, op, value] = tokens.slice(i + 1, i + 5);
    const named =
      tok.type === TT.IDENT &&
      isEntryField({ name: tok.value }) &&
      dot?.type === '.' &&
      id?.type === TT.IDENT &&
      id.value === 'id' &&
      ['=', '!='].includes(op?.type) &&
      value?.type === TT.STRING &&
      !value.open;
    return named && value.value ? [value.value] : [];
  });
  return [...new Set(ids)];
}

/**
 * Holds the entries a pattern names to the ones the project has: `entries`,
 * [{ id }], at least each of entryIdsIn that is still in its lexicons. One that
 * is not is an error, since it would else find nothing and say so as if it were
 * a result.
 *
 * Returns the spellings that are only for the reader: each `entry="..."`
 * directly before an `entry.id="..."` it is joined to by `&`. The id alone says
 * which entry is meant, so a pattern that is kept goes on finding it after its
 * spelling is corrected. Any other spelling is a test like the rest.
 */
export function checkEntries(tree, { entries, resolveField, fail }) {
  const known = new Set((entries ?? []).map((e) => e.id));
  const forReading = new Set();

  // `cond` is one condition, or several that must all hold.
  const visit = (cond, unit) => {
    if (cond.kind === 'not') visit(cond.arg, unit);
    else if (cond.kind === 'or') cond.args.forEach((a) => visit(a, unit));
    else {
      const together = allOf(cond);
      together.forEach((c, i) => {
        if (c.kind === 'not' || c.kind === 'or') visit(c, unit);
        if (c.kind !== 'id') return;
        if (resolveField(c.field, unit).kind !== 'entry')
          fail(c.at, t('Only {entry} has an {id}', { entry: code('entry'), id: code('id') }));
        if (!known.has(c.id))
          fail(c.idAt, t('No entry in the lexicons of this project has this id'));
        const before = together[i - 1];
        if (c.op === '=' && isSpelling(before)) forReading.add(before);
      });
    }
  };
  const visitSequence = (seq) => {
    for (const it of seq.items) {
      if (it.kind === 'group') it.alts.forEach(visitSequence);
      if (it.kind !== 'unit') continue;
      if (it.cond) visit(it.cond, it.unit);
      (it.parts ?? []).forEach(visitSequence);
    }
  };
  visitSequence(tree.seq);
  return forReading;
}

/** The conditions that must all hold for `cond` to, in the order written. */
export const allOf = (cond) => (cond.kind === 'and' ? cond.args.flatMap(allOf) : [cond]);

/** Whether a condition is an entry's spelling, `entry="ka"`. */
export const isSpelling = (c) =>
  c?.kind === 'test' && c.op === '=' && c.value.text != null && isEntryField(c.field);

/** Whether a parsed pattern asks about entries anywhere: in its brackets,
 * after `where` or after `count by`. */
export function asksEntries(tree) {
  const inCond = (c) =>
    c.args ? c.args.some(inCond) : c.arg ? inCond(c.arg) : isEntryField(c.field);
  const inSequence = (seq) =>
    seq.items.some(
      (it) => (it.alts ?? it.parts ?? []).some(inSequence) || (it.cond ? inCond(it.cond) : false),
    );
  const read = [
    ...tree.where.flatMap((w) => (w.kind === 'compare' ? [w.left, w.right] : [])),
    ...(tree.output?.keys ?? []).filter((k) => !k.doc),
  ];
  return inSequence(tree.seq) || read.some((r) => isEntryField(r.field));
}
