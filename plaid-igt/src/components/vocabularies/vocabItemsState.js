import { entryForm } from '@larc-iu/plaid-client';
import { ANY_FIELD } from '@/domain/vocabItemFilter';
import { editableMetadata } from '@/domain/vocabFields';

// The state of the Entries screen that is not data and not the URL: the edit
// draft, the list's scope, and which dialog is open. One reducer, so what
// each transition does to the rest is written here once rather than repaired
// by an effect after the fact. Everything in here is pure.
//
// The selection itself lives in the URL (`?item=`, `?parent=`) and the data
// (the entries, usage counts) in the component; the draft follows the URL
// through `draft/seed`, keyed by what it was last filled from, so a re-fetch
// of the same entry leaves the typing alone.

export const NEW_ID = '__new__';

// What the draft is filled from: an entry's id, or for a new entry the parent
// it is a sense of. A new entry and a new sense of some entry share one id in
// the URL, so the parent is part of the key: going from one to the other
// must not leave the typing behind on a form that now means something else.
export const seedKeyFor = (selectedId, newParent) =>
  selectedId === NEW_ID ? `${NEW_ID}|${newParent ?? ''}` : selectedId;

// Drop blank/nullish values so we never persist empty-string metadata keys.
export const cleanMeta = (obj) => {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v != null && String(v).trim() !== '') out[k] = v;
  }
  return out;
};

// What a save of the entry form stores: the typed form without its affix or
// clitic markers, and the type the draft gives, else the one the markers name
// ("-s" saved as a stem is the stem "s", "-s" with no type is the suffix "s"),
// with the draft's other values as cleanMeta keeps them.
export const entryToSave = (typedForm, fields) => {
  const metadata = cleanMeta(fields);
  const read = entryForm(metadata.morphType ?? null, String(typedForm ?? '').trim());
  if (read.morphType) metadata.morphType = read.morphType;
  return { form: read.form, metadata };
};

// A value as it compares: a string by its text, anything else by its shape
// with its keys in a fixed order. An entry's `umr` object is not a string, and
// `String({...})` is "[object Object]" whatever is inside, so comparing by
// text alone would call the draft clean after an edit to the roleset.
export const sameAs = (v) => {
  if (v === null || typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return JSON.stringify(v.map(sameAs));
  return JSON.stringify(
    Object.keys(v)
      .sort()
      .map((k) => [k, sameAs(v[k])]),
  );
};

/**
 * What a draft changed of what it was built from (`base`): the field keys
 * whose value differs, and whether the form does.
 */
export const draftChanges = (draft, base) => {
  const was = cleanMeta(base?.fields);
  const is = cleanMeta(draft?.fields);
  const keys = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(
    (k) => (was[k] === undefined) !== (is[k] === undefined) || sameAs(was[k]) !== sameAs(is[k]),
  );
  const form = String(draft?.form ?? '').trim() !== String(base?.form ?? '').trim();
  return { keys, form };
};

/**
 * `fields` (the entry as stored, as the form reads it) with the `changes`
 * of `draft` laid over it: what a save of only those changes writes, and
 * what the form shows after a refusal.
 */
export const overlayChanges = (fields, draft, { keys }) => {
  const out = { ...cleanMeta(fields) };
  const typed = cleanMeta(draft?.fields);
  for (const k of keys) {
    if (typed[k] === undefined) delete out[k];
    else out[k] = typed[k];
  }
  return out;
};

export const metaEqual = (a, b) => {
  const ca = cleanMeta(a);
  const cb = cleanMeta(b);
  const ka = Object.keys(ca);
  if (ka.length !== Object.keys(cb).length) return false;
  return ka.every((k) => sameAs(ca[k]) === sameAs(cb[k]));
};

// Does the draft differ from what it would be saved over? This is what Save,
// Cancel and Enter ask. A new entry is dirty once it holds anything, so a new
// sense, which starts from its headword's form, can be created as it stands.
// An existing one is dirty once the form or a field differs from the entry as
// stored.
export const isDirty = (draft, item) => {
  if (!item) return draft.form.trim() !== '' || Object.keys(cleanMeta(draft.fields)).length > 0;
  return (
    draft.form.trim() !== item.form || !metaEqual(draft.fields, editableMetadata(item.metadata))
  );
};

// Would leaving the draft lose something the user typed? This is what the
// unsaved guard asks. It differs from isDirty only for a new entry, which has
// typed nothing while it still holds only what it was seeded with.
export const hasTyped = (draft, item) => {
  if (item) return isDirty(draft, item);
  const seeded = (draft.seedForm ?? '').trim();
  return draft.form.trim() !== seeded || Object.keys(cleanMeta(draft.fields)).length > 0;
};

export const initialState = {
  // `seeds` counts the times the draft was filled from outside (a seed or a
  // reset), so a part of the form holding its own draft knows to start again.
  draft: { seedKey: undefined, seeds: 0, form: '', fields: {} },
  scope: { search: '', field: ANY_FIELD, emptyOnly: false, offTagsetOnly: false },
  // null | { kind: 'bulk' | 'replace' | 'delete' | 'homograph' | 'merge' }
  dialog: null,
};

// The "N without <field>" filter only means something for a real field:
// the form is never empty, and "all fields" names no column.
export const emptyFieldOf = (field) =>
  field && field !== ANY_FIELD && field !== 'form' ? field : null;

export function reducer(state, action) {
  switch (action.type) {
    // ---- the draft ----
    case 'draft/seed':
      return {
        ...state,
        draft: {
          seedKey: action.seedKey,
          seeds: state.draft.seeds + 1,
          seedForm: action.form,
          form: action.form,
          fields: action.fields,
          // What the draft was built from: a save sends only what differs.
          base: { form: action.form, fields: action.fields },
        },
      };
    case 'draft/form':
      return { ...state, draft: { ...state.draft, form: action.form } };
    case 'draft/fields':
      return { ...state, draft: { ...state.draft, fields: action.fields } };
    // Back to the entry as stored, keeping the seed: a cancel is not a
    // reason to re-seed on the next render.
    case 'draft/reset':
      return {
        ...state,
        draft: {
          ...state.draft,
          seeds: state.draft.seeds + 1,
          form: action.form,
          fields: action.fields,
          base: action.base ?? { form: action.form, fields: action.fields },
        },
      };
    // What a save measures the draft against, from now on, with nothing on
    // screen changed (after a save is sent).
    case 'draft/base':
      return { ...state, draft: { ...state.draft, base: action.base } };
    // Forget what the draft was filled from, so the next sync re-seeds it
    // (after a save, an import, a repair that touched the open entry).
    case 'draft/unseed':
      return { ...state, draft: { ...state.draft, seedKey: undefined } };

    // ---- the list's scope ----
    case 'scope/search':
      return { ...state, scope: { ...state.scope, search: action.search } };
    // The empty-only filter belongs to the field it was switched on for.
    case 'scope/field':
      return { ...state, scope: { ...state.scope, field: action.field, emptyOnly: false } };
    case 'scope/toggleEmptyOnly':
      return { ...state, scope: { ...state.scope, emptyOnly: !state.scope.emptyOnly } };
    // Nothing left to filter to: the filter goes off and STAYS off. Deriving
    // it instead (`emptyOnly && emptyCount > 0`) left the switch armed, so
    // filling the last empty value and then adding a new entry snapped the
    // list to that one entry on its own.
    case 'scope/clearEmptyOnly':
      return state.scope.emptyOnly
        ? { ...state, scope: { ...state.scope, emptyOnly: false } }
        : state;
    case 'scope/toggleOffTagsetOnly':
      return {
        ...state,
        scope: { ...state.scope, offTagsetOnly: !state.scope.offTagsetOnly },
      };
    case 'scope/clearOffTagsetOnly':
      return state.scope.offTagsetOnly
        ? { ...state, scope: { ...state.scope, offTagsetOnly: false } }
        : state;

    // ---- dialogs: one at a time ----
    case 'dialog/open':
      return { ...state, dialog: { kind: action.kind } };
    case 'dialog/close':
      return state.dialog ? { ...state, dialog: null } : state;
    default:
      return state;
  }
}
