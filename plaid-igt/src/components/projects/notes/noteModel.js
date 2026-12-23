// A grammar note as a value, and every change to one. Pure: a change answers a
// new note and leaves the old one alone.
//
//   { id, title, nextHandle,
//     claims: [{ id, claim, searches, examples, argument, checked }],
//     texts: [{ id, text, after }],
//     loose: { searches, examples }, applied,
//     links: [{ handle, doc, sentence, token, was }], nextLink,
//     files: [{ id, name, bytes, lines, chunks, bom }] }
//
// A search is { id, handle, label, expectNone, pattern }, the label and
// `expectNone` (true, on one expected to find nothing) absent where unset. An
// example is { doc, sentence, search }: a document id and a sentence's token id,
// never a copy of the text, and the search of its place it was pinned from.
//
// A text block is Markdown of its own between the claims. `after` is the id of
// the claim it stands after, null before the first one, and blocks after the same
// claim are in the order of `texts`. A note without any may lack the list.
//
// A link is what a handle "{r1}" in an argument or a text block stands for
// (noteLinks.js). A note without any may lack `links` and `nextLink`.
//
// A part the assistant wrote carries the provenance keys (noteMarks.js), and
// `applied` holds the ids of its changes written (assistant/notePlan.js).
//
// `at` names a place that holds searches and examples: a claim's id, or LOOSE.

import { uuidv7 } from '@larc-iu/plaid-client';
import { handlesNamed } from './noteHandles.js';
import { accepted, asOwn } from './noteMarks.js';

export const LOOSE = 'loose';

export const newNote = () => ({
  id: uuidv7(),
  title: '',
  nextHandle: 1,
  claims: [],
  texts: [],
  loose: { searches: [], examples: [] },
  links: [],
  nextLink: 1,
  files: [],
});

const newClaim = (id) => ({ id, claim: '', searches: [], examples: [], argument: '' });

const without = (object, key) => {
  const { [key]: _, ...rest } = object;
  return rest;
};

/** Every place of a note that holds searches and examples. */
const placesOf = (note) => [...note.claims, note.loose];
export const searchesOf = (note) => placesOf(note).flatMap((p) => p.searches);
/** Whether a note has any search or example. */
export const hasEvidence = (note) =>
  placesOf(note).some((p) => p.searches.length + p.examples.length > 0);

// The list with `fn` made on the item `id`, the same list where that changes
// nothing, so that a change of nothing is no change of the note.
const changeItem = (list, id, fn) => {
  const next = list.map((item) => (item.id === id ? fn(item) : item));
  return next.every((item, i) => item === list[i]) ? list : next;
};

const changePlace = (note, at, fn) => {
  if (at === LOOSE) return { ...note, loose: fn(note.loose) };
  const claims = changeItem(note.claims, at, fn);
  return claims === note.claims ? note : { ...note, claims };
};

const moved = (list, index, by) => {
  const to = index + by;
  if (index < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
};

// ---- title -----------------------------------------------------------------

/** Change the title, which is then the person's. */
export const changeTitle = (note, title) =>
  title === note.title ? note : { ...without(note, 'titleProv'), title };
export const acceptTitle = (note) => ({ ...note, titleProv: accepted(note.titleProv) });

// ---- claims ----------------------------------------------------------------

/** Change a claim. Its text or argument, once changed, is the person's. */
export const changeClaim = (note, id, changes) =>
  changePlace(note, id, (c) => {
    if (Object.keys(changes).every((key) => changes[key] === c[key])) return c;
    const own = 'claim' in changes && changes.claim !== c.claim ? asOwn(c) : c;
    const kept =
      'argument' in changes && changes.argument !== c.argument ? without(own, 'argumentProv') : own;
    return { ...kept, ...changes };
  });
/** Accept the machine-made text of a claim, or its argument. */
export const acceptClaim = (note, id) => changePlace(note, id, accepted);
export const acceptArgument = (note, id) =>
  changePlace(note, id, (c) => ({ ...c, argumentProv: accepted(c.argumentProv) }));
/** Delete a claim. The text blocks after it stay where they stand. */
export const removeClaim = (note, id) =>
  withBody(
    note,
    bodyOf(note).filter((item) => item.claim?.id !== id),
  );

// ---- the body: claims and text blocks in order --------------------------------

/** The claims and text blocks of a note as they stand: [{ claim } or { block }].
 * A block after a claim that is gone is at the end. */
export const bodyOf = ({ claims, texts = [] }) => {
  const after = (id) => texts.filter((b) => b.after === id).map((block) => ({ block }));
  const placed = new Set([null, ...claims.map((c) => c.id)]);
  return [
    ...after(null),
    ...claims.flatMap((claim) => [{ claim }, ...after(claim.id)]),
    ...texts.filter((b) => !placed.has(b.after)).map((block) => ({ block })),
  ];
};

const withBody = (note, body) => {
  const claims = [];
  const texts = [];
  for (const { claim, block } of body) {
    if (claim) claims.push(claim);
    else texts.push({ ...block, after: claims.at(-1)?.id ?? null });
  }
  return { ...note, claims, texts };
};

const itemId = ({ claim, block }) => (claim ?? block).id;

/** Move a claim or a text block one place up or down among both. */
export const moveItem = (note, id, by) => {
  const body = bodyOf(note);
  const at = body.findIndex((item) => itemId(item) === id);
  return withBody(note, moved(body, at, by));
};

/** Move a claim or a text block before the one at `place` of the body, or after
 * the last. */
export const placeItem = (note, id, place) => {
  const body = bodyOf(note);
  const from = body.findIndex((item) => itemId(item) === id);
  // The place just before it and the one just after are where it is.
  if (from < 0 || place === from || place === from + 1) return note;
  const item = body[from];
  return withBody(
    note,
    body.toSpliced(place, 0, item).toSpliced(place < from ? from + 1 : from, 1),
  );
};

// `item` above the claim or block `above`, or at the end.
const putAbove = (note, above, item) => {
  const body = bodyOf(note);
  const at = above === null ? body.length : body.findIndex((other) => itemId(other) === above);
  return withBody(note, body.toSpliced(at, 0, item));
};
/** A new, empty claim above the claim or block `above`, or at the end. */
export const addClaim = (note, above = null, id = uuidv7()) =>
  putAbove(note, above, { claim: newClaim(id) });
/** A new, empty text block, likewise. */
export const addText = (note, above = null, id = uuidv7()) =>
  putAbove(note, above, { block: { id, text: '' } });
/** Delete a text block with nothing in it. A claim's id is none. */
export const dropEmptyText = (note, id) =>
  (note.texts ?? []).some((b) => b.id === id && !b.text.trim()) ? removeText(note, id) : note;
const changeBlock = (note, id, fn) => {
  const texts = changeItem(note.texts, id, fn);
  return texts === note.texts ? note : { ...note, texts };
};
/** Change a text block, which is then the person's. */
export const changeText = (note, id, text) =>
  changeBlock(note, id, (b) => (b.text === text ? b : { ...asOwn(b), text }));
export const acceptText = (note, id) => changeBlock(note, id, accepted);
export const removeText = (note, id) => ({
  ...note,
  texts: note.texts.filter((b) => b.id !== id),
});

// ---- searches --------------------------------------------------------------

// What a person types of a search, as it is stored.
const typedSearch = ({ label, expectNone, pattern }) => ({
  ...(label ? { label } : {}),
  ...(expectNone ? { expectNone: true } : {}),
  pattern,
});
const sameSearch = (a, b) =>
  a.pattern === b.pattern &&
  !!a.expectNone === !!b.expectNone &&
  (a.label ?? '') === (b.label ?? '');

/** Whether a search expected to find nothing finds something. `count` is its
 * live count (useNoteCounts.js): one still read or failed says nothing. */
export const hasUnexpectedHits = ({ expectNone }, count) =>
  !!expectNone && count.state === 'ok' && count.total > 0;

/** A new search, under the note's next handle, which no search had before. */
export const addSearch = (note, at, typed) => ({
  ...changePlace(note, at, (p) => ({
    ...p,
    searches: [
      ...p.searches,
      { id: uuidv7(), handle: `q${note.nextHandle}`, ...typedSearch(typed) },
    ],
  })),
  nextHandle: note.nextHandle + 1,
});

export const changeSearch = (note, at, id, typed) =>
  changePlace(note, at, (p) => ({
    ...p,
    searches: p.searches.map((s) =>
      s.id === id
        ? {
            ...without(without(sameSearch(typed, s) ? s : asOwn(s), 'label'), 'expectNone'),
            ...typedSearch(typed),
          }
        : s,
    ),
  }));

export const acceptSearch = (note, at, id) =>
  changePlace(note, at, (p) => ({
    ...p,
    searches: p.searches.map((s) => (s.id === id ? accepted(s) : s)),
  }));

/** Delete a search. The examples pinned from it stay. */
export const removeSearch = (note, at, id) =>
  changePlace(note, at, (p) => ({
    ...p,
    searches: p.searches.filter((s) => s.id !== id),
    examples: p.examples.map((e) => (e.search === id ? without(e, 'search') : e)),
  }));

/** Move a loose search into a claim, its pinned examples with it. */
export const moveSearch = (note, id, claimId) => {
  const search = note.loose.searches.find((s) => s.id === id);
  if (!search) return note;
  const mine = note.loose.examples.filter((e) => e.search === id);
  const left = {
    ...note,
    loose: {
      searches: note.loose.searches.filter((s) => s.id !== id),
      examples: note.loose.examples.filter((e) => e.search !== id),
    },
  };
  return changePlace(left, claimId, (c) => ({
    ...c,
    searches: [...c.searches, search],
    examples: [...c.examples, ...mine.filter((e) => !holds(c, e.sentence))],
  }));
};

// ---- examples --------------------------------------------------------------

/** Whether a place has a sentence pinned already. */
export const holds = (place, sentence) => place.examples.some((e) => e.sentence === sentence);

export const pin = (note, at, { doc, sentence, search }) =>
  changePlace(note, at, (p) =>
    holds(p, sentence) ? p : { ...p, examples: [...p.examples, { doc, sentence, search }] },
  );
export const unpin = (note, at, sentence) =>
  changePlace(note, at, (p) => ({
    ...p,
    examples: p.examples.filter((e) => e.sentence !== sentence),
  }));
export const acceptExample = (note, at, sentence) =>
  changePlace(note, at, (p) => ({
    ...p,
    examples: p.examples.map((e) => (e.sentence === sentence ? accepted(e) : e)),
  }));
export const moveExampleBy = (note, at, sentence, by) =>
  changePlace(note, at, (p) => ({
    ...p,
    examples: moved(
      p.examples,
      p.examples.findIndex((e) => e.sentence === sentence),
      by,
    ),
  }));

/** Move a loose example into a claim. Its search stays behind. */
export const moveExample = (note, sentence, claimId) => {
  const example = note.loose.examples.find((e) => e.sentence === sentence);
  if (!example) return note;
  return changePlace(unpin(note, LOOSE, sentence), claimId, (c) =>
    holds(c, sentence) ? c : { ...c, examples: [...c.examples, { doc: example.doc, sentence }] },
  );
};

// ---- links -----------------------------------------------------------------

/** Every handle the texts of a note name. */
export const namedIn = (note) =>
  handlesNamed([...note.claims.map((c) => c.argument), ...(note.texts ?? []).map((b) => b.text)]);

/** Link a target (targetOf), under the note's next link handle, which no link had
 * before and no text names, or the one a link to it has: { note, handle }. */
export const addLink = (note, target) => {
  const links = note.links ?? [];
  const held = links.find(
    (l) => l.doc === target.doc && (l.token ?? l.sentence) === (target.token ?? target.sentence),
  );
  if (held) return { note, handle: held.handle };
  const named = namedIn(note);
  let next = note.nextLink ?? 1;
  while (named.has(`r${next}`)) next += 1;
  const handle = `r${next}`;
  const link = { ...target, handle };
  return { note: { ...note, links: [...links, link], nextLink: next + 1 }, handle };
};
export const removeLink = (note, handle) => ({
  ...note,
  links: note.links.filter((l) => l.handle !== handle),
});
/** Take how a link's target reads now as how it was linked. */
export const renewLink = (note, handle, was) => ({
  ...note,
  links: note.links.map((l) => (l.handle === handle ? { ...l, was } : l)),
});

// ---- files -----------------------------------------------------------------

export const addFile = (note, file) => ({ ...note, files: [...note.files, file] });
export const removeFile = (note, id) => ({
  ...note,
  files: note.files.filter((f) => f.id !== id),
});
