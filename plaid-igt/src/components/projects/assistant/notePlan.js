// Additions to a grammar note the assistant planned, written when the person
// approves the plan.
//
// The note's one writer is the book the Grammar notes tab shows it from
// (notes/noteBook.js), so a note open there takes the additions beside what is
// being typed. The approval sent after it only reads them back (plaid-agent
// igt/notes.py `verify_notes`), by the ids of the operations, which the note
// keeps in `applied`. That also makes a second approval, after a lost answer,
// add nothing twice.
//
// Op shape, as the record carries it (keys recased on the wire), beside
// `{id, note, claim}`:
//   note_claim     {text, searches}
//   note_search    {searches}
//   note_example   {example: {doc, sentence, role}}
//   note_argument  {argument, was}
// A search is {id, handle, role, label?, pattern, counter?, found}, `counter`
// the id of the counterexample search an evidence search comes with.

import { serviceSource, stampInferred } from '@larc-iu/plaid-client';
import { t } from '@ui/lib/i18n.js';
import { noteBookFor } from '../notes/noteBook.js';
import { renameHandles } from '../notes/noteHandles.js';
import { holds } from '../notes/noteModel.js';

const KINDS = ['note_claim', 'note_search', 'note_example', 'note_argument'];

/** Whether a plan is one of additions to a note, which this module writes. */
export const isNotePlan = (plan) => {
  const ops = plan?.ops || [];
  return ops.length > 0 && ops.every((op) => KINDS.includes(op?.kind));
};

const refuse = (reason) => {
  throw new Error(t('{reason} Nothing was written.', { reason }));
};

const paired = ({ searches = [] }) =>
  searches.every(
    (s) =>
      s.role !== 'evidence' || searches.some((c) => c.id === s.counter && c.role === 'counter'),
  );

/** The mark of what an assistant adds: machine-made until the person checks the
 * claim, whoever approved the plan and how. */
export const markOf = (serviceId) => stampInferred(serviceSource(serviceId));

/** A note with a plan's operations in it, each part under `stamp`. Throws,
 * for the whole plan, where one no longer fits the note. */
export const withPlan = (note, ops, stamp) => {
  const applied = new Set(note.applied);
  const left = ops.filter((op) => !applied.has(op.id));
  if (!left.length) return note;
  // A search takes the note's next handle, which may no longer be the one an
  // argument of the plan, before or after it, names it by.
  const added = left.flatMap((op) => op.searches ?? []);
  const handles = new Map(added.map(({ handle }, i) => [handle, `q${note.nextHandle + i}`]));
  const next = { ...note, claims: [...note.claims] };
  for (const op of left) {
    if (!paired(op)) refuse(t('An evidence search has no counterexample search.'));
    if (op.kind === 'note_claim') {
      next.claims.push({
        id: op.claim,
        claim: op.text,
        searches: [],
        examples: [],
        argument: '',
        ...stamp,
      });
    }
    const at = next.claims.findIndex((c) => c.id === op.claim);
    if (at < 0) refuse(t('The claim no longer exists.'));
    const claim = { ...next.claims[at] };
    for (const { id, role, label, pattern } of op.searches ?? []) {
      const handle = `q${next.nextHandle}`;
      next.nextHandle += 1;
      claim.searches = [
        ...claim.searches,
        { id, handle, role, ...(label ? { label } : {}), pattern, ...stamp },
      ];
    }
    if (op.example && !holds(claim, op.example.sentence)) {
      claim.examples = [...claim.examples, { ...op.example, ...stamp }];
    }
    if (op.kind === 'note_argument') {
      if (claim.argument !== (op.was ?? '')) {
        refuse(t('The argument was edited since this plan was made.'));
      }
      claim.argument = renameHandles(op.argument, handles);
      claim.argumentProv = stamp;
    }
    next.claims[at] = claim;
    applied.add(op.id);
  }
  return { ...next, applied: [...applied] };
};

/** Write a plan with the person's own `client`, the one the tab reads its notes
 * with. Resolves once the note is stored, and throws with nothing written. */
export const writeNotePlan = async ({ client, userId, projectId, plan, serviceId }) => {
  const { ops } = plan;
  const book = noteBookFor(client, userId, projectId);
  await book.writeNow(ops[0].note, (note) => withPlan(note, ops, markOf(serviceId)));
  return true;
};
