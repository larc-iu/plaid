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
// `{id, note}` and, for those of a claim, `claim`:
//   note_create          {text}
//   note_change_title    {text, was}
//   note_text            {block, text, after, links}
//   note_change_text     {block, text, was, links}
//   note_remove          {part: 'text', block, was}
//   note_claim           {text, searches}
//   note_search          {searches}
//   note_example         {example: {doc, sentence}}
//   note_argument        {argument, was, links}
//   note_change_claim    {text, was}
//   note_change_search   {search, handle, pattern, searchLabel, expectNone, was}
//   note_change_example  {example: {doc, sentence}, was}
//   note_remove          {part, search?, handle?, was}
// A search is {id, handle, label?, expectNone?, pattern, found}. `after` is the
// claim a new text block stands after, null for one before the first. `links` are
// those its text names, each {handle, doc, sentence, token?, was} (noteLinks.js).
//
// `was` is the part as the assistant read it (WAS below). One edited since is
// not changed and not removed, and nothing of the plan is written.

import { serviceSource, stampInferred } from '@larc-iu/plaid-client';
import { msg } from '@ui/lib/i18n.js';
import { outOfDate } from '@/domain/planRefusal';
import { message } from '../../../../../plaid-convert/src/messages.js';
import { noteBookFor } from '../notes/noteBook.js';
import { renameHandles } from '../notes/noteHandles.js';
import { asOwn } from '../notes/noteMarks.js';
import { addLink, holds, removeClaim, removeSearch, removeText } from '../notes/noteModel.js';
import { removedSince } from '../notes/noteReview.js';
import { written } from '../ownEntries.js';

const refuse = (text, values) => {
  throw outOfDate(message(text, values));
};

const without = (object, key) =>
  Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));

// ---- what a change is compared by, as notes.py's `_was` reads it -------------

const searchWas = ({ label, expectNone, pattern }) => ({
  label: label ?? '',
  expectNone: !!expectNone,
  pattern,
});
const claimWas = (claim) => ({
  claim: claim.claim,
  argument: claim.argument,
  searches: claim.searches.map((s) => ({ id: s.id, ...searchWas(s) })),
  examples: claim.examples.map((e) => e.sentence),
});
const same = (now, was) => written(now) === written(was);

// ---- the operations -------------------------------------------------------------

const searchOf = (claim, { search, handle, was }) => {
  const now = claim.searches.find((s) => s.id === search);
  if (!now) refuse(msg('Search {handle} no longer exists.'), { handle });
  if (!same(searchWas(now), was)) {
    refuse(msg('Search {handle} was edited since this plan was made.'), { handle });
  }
  return now;
};
const exampleOf = (claim, { was }) => {
  const now = claim.examples.find((e) => e.sentence === was);
  if (!now) refuse(msg('The example is no longer pinned.'));
  return now;
};
const checkArgument = (claim, was) => {
  if (claim.argument !== was) refuse(msg('The argument was edited since this plan was made.'));
};
const swap = (list, now, next) => list.map((x) => (x === now ? next : x));

// A search as a plan gives it, what is unset left out.
const planned = (search, { label, expectNone, pattern }) => ({
  ...search,
  ...(label ? { label } : {}),
  ...(expectNone ? { expectNone: true } : {}),
  pattern,
});

const REMOVE = {
  claim: (claim, { was }) => {
    if (!same(claimWas(claim), was)) refuse(msg('The claim was edited since this plan was made.'));
    return null;
  },
  // The examples pinned from it stay.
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
    if (claim.claim !== was) refuse(msg('The claim was edited since this plan was made.'));
    return { ...asOwn(claim), claim: text, ...stamp };
  },
  note_change_search: (claim, op, { stamp }) => {
    const now = searchOf(claim, op);
    const next = planned(without(without(asOwn(now), 'label'), 'expectNone'), {
      ...op,
      label: op.searchLabel,
    });
    return { ...claim, searches: swap(claim.searches, now, { ...next, ...stamp }) };
  },
  note_change_example: (claim, op, { stamp }) => {
    const now = exampleOf(claim, op);
    if (holds(claim, op.example.sentence)) refuse(msg('The sentence is pinned already.'));
    return { ...claim, examples: swap(claim.examples, now, { ...op.example, ...stamp }) };
  },
  note_remove: (claim, op) => REMOVE[op.part](claim, op),
};
const textOf = (note, { block, was }) => {
  const now = note.texts?.find((b) => b.id === block);
  if (!now) refuse(msg('The text no longer exists.'));
  if (now.text !== was) refuse(msg('The text was edited since this plan was made.'));
  return now;
};
const ON_NOTE = {
  note_text: (note, { block, text, after }, { stamp, handles }) => {
    if (after && !note.claims.some((c) => c.id === after)) {
      refuse(msg('The claim no longer exists.'));
    }
    const added = { id: block, text: renameHandles(text, handles), after: after ?? null, ...stamp };
    return { ...note, texts: [...(note.texts ?? []), added] };
  },
  note_change_text: (note, op, { stamp, handles }) => {
    const now = textOf(note, op);
    const next = { ...now, text: renameHandles(op.text, handles), ...stamp };
    return { ...note, texts: swap(note.texts, now, next) };
  },
  note_create: (note, { text }, { stamp }) => ({ ...note, title: text, titleProv: stamp }),
  note_change_title: (note, { text, was }, { stamp }) => {
    if (note.title !== was) refuse(msg('The title was edited since this plan was made.'));
    return { ...note, title: text, titleProv: stamp };
  },
};
const removedText = (note, op) => removeText(note, textOf(note, op).id);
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
  let next = note;
  // A link likewise, or the handle of one the note has to the same target.
  for (const { handle, ...target } of left.flatMap((op) => op.links ?? [])) {
    const linked = addLink(next, target);
    handles.set(handle, linked.handle);
    next = linked.note;
  }
  next = { ...next, claims: [...next.claims] };
  for (const op of left) {
    applied.add(op.id);
    const onNote = op.part === 'text' ? removedText : ON_NOTE[op.kind];
    if (onNote) {
      next = onNote(next, op, by);
      continue;
    }
    if (op.kind === 'note_claim') next.claims.push(newClaim(op, by));
    const at = next.claims.findIndex((c) => c.id === op.claim);
    if (at < 0) refuse(msg('The claim no longer exists.'));
    let claim = ON_CLAIM[op.kind](next.claims[at], op, by);
    for (const given of op.searches ?? []) {
      const handle = `q${next.nextHandle}`;
      next.nextHandle += 1;
      const search = { ...planned({ id: given.id, handle }, given), ...stamp };
      claim = { ...claim, searches: [...claim.searches, search] };
    }
    if (claim) next.claims[at] = claim;
    else next = removeClaim(next, op.claim);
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
