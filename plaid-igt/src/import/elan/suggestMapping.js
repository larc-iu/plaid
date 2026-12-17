// The tier mapping the project's assistant suggests on the review screen of an
// ELAN import (Suggest a mapping). Two pure halves around one request:
//
// mappingRequest says what the assistant is given: each row of the tier
// table, with its name, linguistic type, parent, participants, annotators,
// number of annotations and its first few values, and the choices the table
// offers, taken from the same list the table draws (roleChoices.js), with the
// project's own fields where a row names one.
//
// readSuggestion holds the answer to those choices. A row that names a tier
// the table does not have, a role it does not offer, or a tier a second time
// is dropped. A field that is not one of the project's at the role's scope is
// dropped from its row, which keeps its role. An answer with no row left is
// no answer.
//
// The rows are given to the assistant as short ids (t1, t2, ...) in the
// table's order, and the answer comes back to the rows' keys through them.

import { refOf, SCOPE_OF_ROLE } from './schema';
import { ROLE_CHOICES } from './roleChoices';

/** How many values of each tier the assistant sees, and how long each may be. */
export const SAMPLE_SIZE = 5;
export const SAMPLE_CHARS = 80;
/** The most characters of the assistant's line saying why. */
export const WHY_CHARS = 400;

// i18n-ignore
const TASK = `The person is importing ELAN annotation files into an interlinear glossing project. Map each tier of the data to one role from \`roles\`, as the person would on the import screen.
- \`utterance\` (Sentences) is the transcription: each annotation becomes one sentence, and their text becomes the document's text. Exactly one tier should normally take it.
- \`word\` and \`morpheme\` are tiers that divide the sentences into words and the words into morphemes, and must sit under the sentence and word tiers.
- A field role holds one value per sentence, word or morpheme, such as a free translation, a gloss or a part of speech, and must sit under a tier of that level.
- \`off\` leaves a tier out.
Give a row for every tier. For a field role, \`field\` may name one of the project's fields at that level from \`fields\`, and is left out otherwise. Then say in one or two short sentences, in \`why\`, what the mapping rests on.`;

const roleValues = () => ROLE_CHOICES.map(([value]) => value);

/** The parsed tiers a row holds, by the files' order. */
const tiersOf = (files, node) => {
  const refs = new Set(node.refs ?? []);
  return (files ?? []).flatMap((f) =>
    f.tiers.filter((tier) => refs.has(refOf(f.fileName, tier.id))),
  );
};

/** A value cut to SAMPLE_CHARS code points. */
const cut = (text) => {
  const chars = [...text];
  return chars.length > SAMPLE_CHARS ? `${chars.slice(0, SAMPLE_CHARS).join('')}…` : text;
};

/**
 * What the assistant is asked, and the ids its answer names the rows by.
 *
 * @param files  the batch's parsed files
 * @param nodes  the tier table's rows
 * @param fields  the project's field names by scope, {Sentence, Word,
 *   Morpheme}, or null where there is no project yet
 * @returns {{task, data, schema, ids: Map<string, string>}}  `ids` maps an
 *   id to its row's key
 */
export function mappingRequest({ files, nodes, fields = null }) {
  const ids = new Map();
  const idOf = new Map();
  nodes.forEach((node, i) => {
    ids.set(`t${i + 1}`, node.key);
    idOf.set(node.key, `t${i + 1}`);
  });
  const tiers = nodes.map((node) => {
    const parsed = tiersOf(files, node);
    const sample = [];
    for (const tier of parsed) {
      for (const a of tier.annotations ?? []) {
        if (sample.length >= SAMPLE_SIZE) break;
        const value = (a.value ?? '').trim();
        if (value) sample.push(cut(value));
      }
    }
    return {
      id: idOf.get(node.key),
      name: node.baseName ?? '',
      type: node.typeRef ?? null,
      constraint: node.stereotype ?? null,
      parent: node.parentKey ? (idOf.get(node.parentKey) ?? null) : null,
      participants: node.participants ?? [],
      annotators: [...new Set(parsed.map((tier) => tier.annotator).filter(Boolean))],
      annotations: node.annotationCount ?? 0,
      sample,
    };
  });
  const data = {
    roles: ROLE_CHOICES.map(([value, label]) => ({ value, label })),
    fields: fields ?? { Sentence: [], Word: [], Morpheme: [] },
    tiers,
  };
  const schema = {
    type: 'object',
    properties: {
      rows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tier: { type: 'string', enum: [...ids.keys()] },
            role: { type: 'string', enum: roleValues() },
            field: { type: 'string' },
          },
          required: ['tier', 'role'],
        },
      },
      why: { type: 'string' },
    },
    required: ['rows', 'why'],
  };
  return { task: TASK, data, schema, ids };
}

/**
 * The answer held to the table's choices: `{roles, names, why}` with
 * `roles` and `names` by row key, or null when no row is left.
 *
 * @param answer  the assistant's answer, an object
 * @param ids  mappingRequest's ids
 * @param fields  as mappingRequest's
 */
export function readSuggestion(answer, { ids, fields = null }) {
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.rows)) return null;
  const allowed = new Set(roleValues());
  const roles = {};
  const names = {};
  for (const row of answer.rows) {
    if (!row || typeof row !== 'object') continue;
    const key = typeof row.tier === 'string' ? ids.get(row.tier) : undefined;
    if (key === undefined || key in roles) continue;
    if (typeof row.role !== 'string' || !allowed.has(row.role)) continue;
    roles[key] = row.role;
    const scope = SCOPE_OF_ROLE[row.role];
    if (scope && typeof row.field === 'string' && (fields?.[scope] ?? []).includes(row.field)) {
      names[key] = row.field;
    }
  }
  if (!Object.keys(roles).length) return null;
  const why = typeof answer.why === 'string' ? answer.why.trim() : '';
  const chars = [...why];
  return {
    roles,
    names,
    why: chars.length > WHY_CHARS ? `${chars.slice(0, WHY_CHARS).join('')}…` : why,
  };
}
