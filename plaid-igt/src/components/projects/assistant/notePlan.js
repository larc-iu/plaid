// A grammar note the assistant planned, or its changes to one, written when the
// person approves the plan.
//
// The note's one writer is the book the Grammar notes tab shows it from
// (notes/noteBook.js), so a note open there takes the changes beside what is
// being typed. The approval sent after it only reads them back (plaid-agent
// igt/notes.py `verify_notes`), by the ids of the operations, which the note
// keeps in `applied`. That also makes a second approval, after a lost answer,
// write nothing twice.
//
// Op shape, as the record carries it (keys recased on the wire), beside
// `{id, note}` and, for all but the first two, `claim`:
//   note_create          {text}
//   note_change_title    {text, was}
//   note_claim           {text, searches}
//   note_search          {searches}
//   note_example         {example: {doc, sentence, role}}
//   note_argument        {argument, was}
//   note_change_claim    {text, was}
//   note_change_search   {search, handle, pattern, searchLabel, was}
//   note_change_example  {example: {doc, sentence, role}, was}
//   note_remove          {part, search?, handle?, was}
// A search is {id, handle, role, label?, pattern, counter?, found}, `counter`
// the id of the counterexample search an evidence search comes with.
//
// `was` is the part as the assistant read it (WAS below). One edited since is
// not changed and not removed, and nothing of the plan is written.

import { serviceSource, stampInferred } from '@larc-iu/plaid-client';
import { t } from '@ui/lib/i18n.js';
import { noteBookFor } from '../notes/noteBook.js';
import { renameHandles } from '../notes/noteHandles.js';
import { asOwn } from '../notes/noteMarks.js';
import { exampleRole, holds, removeSearch } from '../notes/noteModel.js';
import { removedSince } from '../notes/noteReview.js';
import { written } from '../ownEntries.js';

const refuse = (reason) => {
  throw new Error(t('{reason} Nothing was written.', { reason }));
};

const without = (object, key) =>
  Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));

// ---- what a change is compared by, as notes.py's `_was` reads it -------------

const searchWas = ({ role, label, pattern }) => ({ role, label: label ?? '', pattern });
const exampleWas = (claim, e) => ({
  sentence: e.sentence,
  role: exampleRole(claim, e) ?? '',
});
const claimWas = (claim) => ({
  claim: claim.claim,
  argument: claim.argument,
  searches: claim.searches.map((s) => ({ id: s.id, ...searchWas(s) })),
  examples: claim.examples.map((e) => exampleWas(claim, e)),
});
const same = (now, was) => written(now) === written(was);

// ---- evidence and its counterexample ------------------------------------------

const paired = ({ searches = [] }) =>
  searches.every(
    (s) =>
      s.role !== 'evidence' || searches.some((c) => c.id === s.counter && c.role === 'counter'),
  );
const unpaired = () => refuse(t('An evidence search has no counterexample search.'));

// Whether an operation could leave a claim's evidence with no counterexample
// search: it gives evidence another pattern, or takes a counterexample away.
const mayOrphan = ({ kind, part, was, pattern }) =>
  (kind === 'note_change_search' && was.role === 'evidence' && pattern !== was.pattern) ||
  (kind === 'note_remove' && part === 'search' && was.role === 'counter');
const orphaned = ({ searches }) =>
  searches.some((s) => s.role === 'evidence') && !searches.some((s) => s.role === 'counter');

// ---- the operations -------------------------------------------------------------

const searchOf = (claim, { search, handle, was }) => {
  const now = claim.searches.find((s) => s.id === search);
  if (!now) refuse(t('Search {handle} no longer exists.', { handle }));
  if (!same(searchWas(now), was)) {
    refuse(t('Search {handle} was edited since this plan was made.', { handle }));
  }
  return now;
};
const exampleOf = (claim, { was }) => {
  const now = claim.examples.find((e) => e.sentence === was.sentence);
  if (!now) refuse(t('The example is no longer pinned.'));
  if (!same(exampleWas(claim, now), was)) {
    refuse(t('The example was edited since this plan was made.'));
  }
  return now;
};
const checkArgument = (claim, was) => {
  if (claim.argument !== was) refuse(t('The argument was edited since this plan was made.'));
};
const swap = (list, now, next) => list.map((x) => (x === now ? next : x));

const REMOVE = {
  claim: (claim, { was }) => {
    if (!same(claimWas(claim), was)) refuse(t('The claim was edited since this plan was made.'));
    return null;
  },
  // The examples pinned from it stay, with its role.
  search: (claim, op) => {
    searchOf(claim, op);
    return removeSearch({ claims: [claim] }, claim.id, op.search).claims[0];
  },
  example: (claim, op) => {
    const now = exampleOf(claim, op);
    return removedSince({ ...claim, examples: claim.examples.filter((e) => e !== now) }, 'example');
  },
  argument: (claim, { was }) => {
    checkArgument(claim, was);
    return removedSince({ ...without(claim, 'argumentProv'), argument: '' }, 'argument');
  },
};

// Kind to what it makes of its claim: the claim after it, or null for none.
const ON_CLAIM = {
  note_claim: (claim) => claim,
  note_search: (claim) => claim,
  note_example: (claim, { example }, { stamp }) =>
    holds(claim, example.sentence)
      ? claim
      : { ...claim, examples: [...claim.examples, { ...example, ...stamp }] },
  note_argument: (claim, { argument, was = '' }, { stamp, handles }) => {
    checkArgument(claim, was);
    return { ...claim, argument: renameHandles(argument, handles), argumentProv: stamp };
  },
  note_change_claim: (claim, { text, was }, { stamp }) => {
    if (claim.claim !== was) refuse(t('The claim was edited since this plan was made.'));
    return { ...asOwn(claim), claim: text, ...stamp };
  },
  note_change_search: (claim, op, { stamp }) => {
    const now = searchOf(claim, op);
    const { pattern, searchLabel: label } = op;
    const next = { ...without(asOwn(now), 'label'), ...(label ? { label } : {}), pattern };
    return { ...claim, searches: swap(claim.searches, now, { ...next, ...stamp }) };
  },
  note_change_example: (claim, op, { stamp }) => {
    const now = exampleOf(claim, op);
    if (holds(claim, op.example.sentence)) refuse(t('The sentence is pinned already.'));
    return { ...claim, examples: swap(claim.examples, now, { ...op.example, ...stamp }) };
  },
  note_remove: (claim, op) => REMOVE[op.part](claim, op),
};
const ON_NOTE = {
  note_create: (note, { text }, { stamp }) => ({ ...note, title: text, titleProv: stamp }),
  note_change_title: (note, { text, was }, { stamp }) => {
    if (note.title !== was) refuse(t('The title was edited since this plan was made.'));
    return { ...note, title: text, titleProv: stamp };
  },
};
const newClaim = ({ claim, text }, { stamp }) => ({
  id: claim,
  claim: text,
  searches: [],
  examples: [],
  argument: '',
  ...stamp,
});

/** Whether a plan is of a grammar note, which this module writes. */
export const isNotePlan = (plan) => {
  const ops = plan?.ops || [];
  return ops.length > 0 && ops.every((op) => op?.kind in ON_CLAIM || op?.kind in ON_NOTE);
};

/** The mark of what an assistant writes: machine-made until the person checks the
 * claim, whoever approved the plan and how. */
export const markOf = (serviceId) => stampInferred(serviceSource(serviceId));

/** A note with a plan's operations made on it, each part they write under
 * `stamp`. Throws, for the whole plan, where one no longer fits the note. */
export const withPlan = (note, ops, stamp) => {
  const applied = new Set(note.applied);
  const left = ops.filter((op) => !applied.has(op.id));
  if (!left.length) return note;
  // A search takes the note's next handle, which may no longer be the one an
  // argument of the plan, before or after it, names it by.
  const added = left.flatMap((op) => op.searches ?? []);
  const handles = new Map(added.map(({ handle }, i) => [handle, `q${note.nextHandle + i}`]));
  const by = { stamp, handles };
  let next = { ...note, claims: [...note.claims] };
  for (const op of left) {
    if (!paired(op)) unpaired();
    applied.add(op.id);
    if (op.kind in ON_NOTE) {
      next = ON_NOTE[op.kind](next, op, by);
      continue;
    }
    if (op.kind === 'note_claim') next.claims.push(newClaim(op, by));
    const at = next.claims.findIndex((c) => c.id === op.claim);
    if (at < 0) refuse(t('The claim no longer exists.'));
    let claim = ON_CLAIM[op.kind](next.claims[at], op, by);
    for (const { id, role, label, pattern } of op.searches ?? []) {
      const handle = `q${next.nextHandle}`;
      next.nextHandle += 1;
      const search = { id, handle, role, ...(label ? { label } : {}), pattern, ...stamp };
      claim = { ...claim, searches: [...claim.searches, search] };
    }
    if (claim) next.claims[at] = claim;
    else next.claims.splice(at, 1);
  }
  for (const { claim: id } of left.filter(mayOrphan)) {
    if (next.claims.some((c) => c.id === id && orphaned(c))) unpaired();
  }
  return { ...next, applied: [...applied] };
};

/** Write a plan with the person's own `client`, the one the tab reads its notes
 * with. Resolves once the note is stored, and throws with nothing written. */
export const writeNotePlan = async ({ client, userId, projectId, plan, serviceId }) => {
  const { ops } = plan;
  const book = noteBookFor(client, userId, projectId);
  await book.writeNow(ops[0].note, (note) => withPlan(note, ops, markOf(serviceId)), {
    create: ops.some((op) => op.kind === 'note_create'),
  });
  return true;
};
