// One lexicon entry named by its id: `entry="ka" & entry.id="01a0..."`.
//
// Entries spelled alike are told apart on screen by a number, and the number
// moves when they are put in another order or one is deleted. The id does not,
// so a pattern that is kept names the entry by it. The spelling beside it is
// for the reader, and is held to be the entry's own.

import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { code } from './errors.js';
import { TT, lexPartial } from './lexer.js';
import { isEntryField, quote } from './literals.js';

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

const sameText = (a, b) => a.normalize('NFC') === b.normalize('NFC');

/**
 * Holds the entries a pattern names to the ones the project has: `entries`,
 * [{ id, form }], at least each of entryIdsIn that is still in its lexicons.
 * An entry that is not is an error, and so is one that is spelled otherwise
 * than each spelling given beside its id, as after a renaming. Either would
 * else find nothing and say so as if it were a result.
 *
 * Returns the spellings that say no more than the id beside them, which the
 * search has no need to look for.
 */
export function checkEntries(tree, { entries, resolveField, fail }) {
  const forms = new Map((entries ?? []).map((e) => [e.id, e.form]));
  const implied = new Set();

  // `cond` is one condition, or several that must all hold.
  const visit = (cond, unit) => {
    if (cond.kind === 'not') visit(cond.arg, unit);
    else if (cond.kind === 'or') cond.args.forEach((a) => visit(a, unit));
    else {
      const together = [];
      const gather = (c) => (c.kind === 'and' ? c.args.forEach(gather) : together.push(c));
      gather(cond);
      const spellings = together.filter(
        (c) => c.kind === 'test' && c.op === '=' && c.value.text != null && isEntryField(c.field),
      );
      for (const c of together) {
        if (c.kind !== 'id') {
          if (c.kind === 'not' || c.kind === 'or') visit(c, unit);
          continue;
        }
        if (resolveField(c.field, unit).kind !== 'entry')
          fail(c.at, t('Only {entry} has an {id}', { entry: code('entry'), id: code('id') }));
        const form = forms.get(c.id);
        if (form === undefined)
          fail(c.idAt, t('No entry in the lexicons of this project has this id'));
        if (c.op !== '=' || !spellings.length) continue;
        const own = spellings.filter((s) => sameText(s.value.text, form));
        own.forEach((s) => implied.add(s));
        if (!own.length)
          fail(
            c.idAt,
            t('The entry with this id is spelled {form}. Write {example} beside it', {
              form: code(quote(form)),
              example: code(`entry=${quote(form)}`),
            }),
          );
      }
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
  return implied;
}
