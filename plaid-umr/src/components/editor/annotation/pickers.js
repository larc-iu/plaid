// What the canvas's editors offer: roles for a relation, concepts for a node
// (the frame files and the project's vocabularies join in), the rest.
import {
  ARG_ROLES,
  ROLES,
  ABSTRACT_CONCEPTS,
  ROLESETS_91,
  DISCOURSE_CONCEPTS,
} from '../../../domain/format/inventory.js';
import { sensesFor, rolesetsStartingWith, argsOf, argSummary } from '../../../domain/lexicon.js';
import {
  EMPTY_LEXICON,
  argsOfEntry,
  entriesStartingWith,
  entryLabel,
} from '../../../domain/vocabLexicon.js';
import { DOC_RELATIONS } from '../../../domain/format/inventory.js';
import { conceptProblem, attrValueProblem } from '../../../domain/format/penman.js';
import { valueGrammarProblem } from '../../../domain/format/validate.js';
// Relative, not @ui: the plain-node tests load this file.
import { msg, t } from '../../../../../plaid-ui/src/lib/i18n.js';

// How a temporal relation reads, child first: the label of `:before` in
// `(document-creation-time :before s9p)` is "s9p before document-creation-time".
// UMR's temporal labels say how the child (the target) stands to its
// reference time (the source), which the triple's own order hides. Each
// relation is a key of the one message that words the label.
const TEMPORAL_READING = {
  ':before': 'before',
  ':after': 'after',
  ':overlap': 'overlap',
  ':contained': 'contained',
  ':contains': 'contains',
  ':depends-on': 'dependsOn',
};
const temporalLabel = (rel, ends) =>
  t(
    '{rel} {target} {reading, select, before {before} after {after} overlap {overlaps} contained {within} contains {contains} dependsOn {depends on} other {{rel}}} {source}',
    { rel, target: ends.target, source: ends.source, reading: TEMPORAL_READING[rel] || 'other' },
  );

// A document-level group's heading.
const docGroupName = (group) =>
  t('{group, select, temporal {Temporal} modal {Modal} coref {Coref} other {{group}}}', { group });

// The relations of one document-level group, the validator's set first.
// Given the triple's two ends by name, a temporal relation is labelled with
// what it says about them.
export const docRelationOptions = (group, sets = 'validator', ends = null) => {
  const byset = DOC_RELATIONS?.[group] || {};
  const rels = byset[sets] || byset.validator || byset.schema || [];
  const items =
    group === 'temporal' && ends
      ? rels.map((rel) => ({
          value: rel,
          label: temporalLabel(rel, ends),
        }))
      : rels;
  return [{ group: docGroupName(group), items }];
};

// Every node of the document as an option, `var concept`, sentence by sentence.
export const nodeOptions = (graph, exceptId = null) =>
  graph.sentences.map((s) => ({
    group: t('Sentence {n}', { n: s.number ?? s.index }),
    items: s.nodes
      .filter((n) => n.id !== exceptId && n.var)
      .map((n) => ({ value: n.var, label: `${n.var} ${n.concept}`, nodeId: n.id })),
  }));

const flat = (v) => (Array.isArray(v) ? v : Object.values(v || {}).flat());

const uniq = (list) => [...new Set(list.filter(Boolean))];
const uniqEntries = (list) => {
  const seen = new Set();
  return list.filter((e) => e && !seen.has(e.id) && seen.add(e.id));
};

// Roles for an edge out of `parentConcept`: the parent's own arguments
// first, with what each means, from the bundled frame file or, for a
// project keeping its own rolesets, from the vocabulary entry the parent was
// made from (`parentEntry`).
const parentArgs = (frames, lexicon, parentConcept, parentEntry) => {
  if (!parentConcept) return [];
  const known = argsOf(frames, parentConcept);
  return known.length ? known : argsOfEntry(lexicon, parentConcept, parentEntry);
};

export const roleOptions = (
  frames = null,
  parentConcept = null,
  lexicon = null,
  parentEntry = null,
) => {
  // Once: the vocabulary answer walks the entries, and a dictionary is long.
  const own = parentArgs(frames, lexicon, parentConcept, parentEntry);
  return [
    ...(own.length
      ? [
          {
            group: parentConcept,
            items: own.map((a) => ({ value: a.role, label: `${a.role} ${a.description}` })),
          },
        ]
      : []),
    { group: t('Core'), items: ARG_ROLES },
    { group: t('Participant'), items: flat(ROLES.participant) },
    { group: t('Non-participant'), items: flat(ROLES.nonParticipant) },
    { group: t('Spatial'), items: flat(ROLES.spatial) },
    { group: t('Discourse'), items: flat(ROLES.discourse) },
  ];
};

// A role typed without its colon gets one. A label picked from a list
// (`:ARG0 giver`) is the role alone.
export const normalizeRole = (text) => {
  const role = String(text || '')
    .trim()
    .split(/\s+/)[0];
  if (!role) return '';
  return role.startsWith(':') ? role : `:${role}`;
};

// Concepts for a node anchored to `words`: the frame file's senses of those
// words first (with their arguments), then the surface forms, then the
// abstract inventory. `typed` adds rolesets starting with what was typed,
// after the words' own senses, on every node (ruled 2026-09-28): the lemma of
// "bought" or "abandonou" is found by typing it.
const nameOf = (c) => (typeof c === 'string' ? c : c.name);
// The inventory's groups never change: built once. The date-entity roles
// (`:day`, `:year`) are relations, not concepts: listed, they made Enter on
// a typed `day` take `:day`, which a concept cannot hold.
const { dateSubroles: _dateRoles, ...CONCEPT_TABLES } = ABSTRACT_CONCEPTS;
// Each group's name is a message, read in the page's language where the
// options are built.
const STATIC_CONCEPT_GROUPS = [
  { group: msg('Abstract'), items: uniq(flat(CONCEPT_TABLES).map(nameOf)) },
  { group: msg('Rolesets'), items: uniq(flat(ROLESETS_91).map(nameOf)) },
  {
    group: msg('Discourse'),
    items: uniq(flat(DISCOURSE_CONCEPTS.validator || DISCOURSE_CONCEPTS).map(nameOf)),
  },
];

//
// `vocab` is the project's vocabularies: the entries linked from the node's
// words (`linked`, offered first, the annotator chose them once already)
// and the lexicon the typed text searches.
export const conceptOptions = (words = [], frames = null, typed = '', vocab = null) => {
  const senses = uniq(words.flatMap((w) => sensesFor(frames, w.text).map((x) => x.id)));
  const byPrefix = typed
    ? rolesetsStartingWith(frames, typed).filter((x) => !senses.includes(x.id))
    : [];
  const senseItem = (id) => ({ value: id, label: `${id} ${argSummary(frames?.[id])}` });
  const surface = uniq(words.map((w) => w.text));
  // An entry whose concept a graph cannot hold (a headword with a space in
  // it) is not offered: picking it would only be refused.
  const entries = vocab
    ? uniqEntries([
        ...(vocab.linked || []),
        ...(typed ? entriesStartingWith(vocab.lexicon || EMPTY_LEXICON, typed) : []),
      ]).filter((e) => !conceptProblem(e.concept))
    : [];
  const linkedIds = new Set((vocab?.linked || []).map((e) => e.id));
  const entryItem = (e) => ({
    value: e.concept,
    label: entryLabel(e),
    entryId: e.id,
    linked: linkedIds.has(e.id),
  });
  return [
    ...(senses.length ? [{ group: t('Senses'), items: senses.map(senseItem) }] : []),
    ...(entries.length ? [{ group: t('Vocabulary'), items: entries.map(entryItem) }] : []),
    ...(byPrefix.length
      ? [{ group: t('Rolesets'), items: byPrefix.map((x) => senseItem(x.id)) }]
      : []),
    ...(surface.length ? [{ group: t('Word'), items: surface }] : []),
    ...STATIC_CONCEPT_GROUPS.map((g) => ({ ...g, group: t(g.group) })),
  ];
};

// Words of a sentence as options for a new node: the label shows the index.
export const wordOptions = (words = []) =>
  words.map((w) => ({ value: `${w.index}`, label: `${w.index} ${w.text}`, word: w }));

// One line of attributes to and from a node's `attrs`. A string value keeps
// its quotes, which is what the raw PENMAN token carries.
export const attrsToLine = (attrs) => attrs.map((a) => `${a.rel} ${a.value}`).join(' ');

/**
 * One line of attributes, and why it cannot be read, rather than what a
 * scanner could pick out of it: `:wiki Barack Obama` dropped Obama, and
 * `quant 4`, a forgotten colon, read as nothing and deleted the attribute it
 * was typed over. `relationProblem` says why a relation cannot be written on
 * the node (the document's, which keeps one the node already stores), and
 * `valueProblem` the same of a value under its relation. Left out, a value is
 * refused where it cannot be written or validate.py cannot read it.
 *
 * @returns {{ attrs: {rel: string, value: string}[], problem: string|null }}
 */
export const readAttrLine = (
  line,
  relationProblem,
  valueProblem = (rel, value) =>
    attrValueProblem(value) ?? valueGrammarProblem(value.trim(), rel)?.message ?? null,
) => {
  const attrs = [];
  let rest = String(line ?? '').trim();
  const fail = (problem) => ({ attrs, problem });
  while (rest) {
    const rel = /^(:[^\s]*)(\s+|$)/.exec(rest);
    if (!rel) {
      return fail(
        t('An attribute starts with its relation, after a colon: {text}', { text: rest }),
      );
    }
    const relProblem = relationProblem(rel[1]);
    if (relProblem) return fail(relProblem);
    rest = rest.slice(rel[0].length);
    const value = /^("(?:[^"\\]|\\.)*"|[^\s]+)(\s+|$)/.exec(rest);
    if (!value) return fail(t('{rel} has no value.', { rel: rel[1] }));
    const valueWhy = valueProblem(rel[1], value[1]);
    if (valueWhy) return fail(valueWhy);
    attrs.push({ rel: rel[1], value: value[1] });
    rest = rest.slice(value[0].length);
  }
  return { attrs, problem: null };
};

// The attribute picker's chosen value inside `el`, else its first value:
// where focus goes in it, never a row's clear button, where Enter clears.
export const focusValue = (el) =>
  (
    el?.querySelector('.umr-attr-value[aria-pressed="true"]') ||
    el?.querySelector('.umr-attr-value')
  )?.focus();
