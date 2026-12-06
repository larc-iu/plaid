// New fields the assistant planned, created with the approver's own session
// when they approve the plan.
//
// A delegated token, which the assistant writes with, may not create a
// layer or change a project's or a lexicon's settings (core, H9-ACL-1). So a
// plan of new fields, always a plan of its own, is written here first,
// through the save the Fields settings make (fieldsSave.js) and the
// rule a lexicon's Fields table adds a field by (vocabFieldAdd.js), and the
// approval sent after it only reads the fields back (plaid-agent
// igt/fields.py `verify_fields`). Core holds the right to make them: a
// maintainer's, of the project or of the lexicon's home project. Sending it
// again after a lost answer is safe: a field that already exists is not
// made twice, when the writes come one after another. Two writes of one new
// field at the same moment can each make it, as two maintainers saving the
// Fields settings at once can.
//
// Each name is written as the plan holds it. The service composed and
// trimmed it when it staged it (plaid-agent igt/fields.py `app_name`, the
// Fields settings' own rule), so the name it reads back is the same.
//
// Op shape, as the record carries it (keys recased on the wire):
//   create_field  {owner: 'project' | vocab id, scope: 'Word' | 'Morpheme' | 'Sentence' | null, name}
//                 `scope` is null for a lexicon's entry field.

import { IGT_NAMESPACE, morphemesEnabled, readVocabFields } from './igtConfig.js';
import { getIgtLayerInfo } from './layerInfo.js';
import { lexiconFieldChoices } from './lexiconField.js';
import { fieldsToConfig, normalizeVocabFields } from './vocabFields.js';
import { vocabFieldRefusal, withVocabField } from './vocabFieldAdd.js';
import { sameNameIgnoringCase } from './nameMatch.js';
import { newProjectField } from './fieldChange.js';
import { extractFields, fieldsSaveError, prepareFieldsSave } from './fieldsSave.js';
import { storedConfig } from '@ui/domain/configCells.js';
import { humanizeError, statusOf } from '@ui/lib/errors.js';
import { t } from '@ui/lib/i18n.js';

const KIND = 'create_field';
const PROJECT = 'project';

/** Whether a plan is a plan of new fields, which this module writes. */
export const isFieldPlan = (plan) => {
  const ops = plan?.ops || [];
  return ops.length > 0 && ops.every((op) => op?.kind === KIND);
};

const nothingWritten = (reason, cause) =>
  new Error(t('{reason} Nothing was written.', { reason }), cause ? { cause } : undefined);

// The project's fields table with the plan's new fields after it, as the
// Fields settings add them, or null when every one exists already. A
// Morpheme field is refused while morphemes are off: it would turn them back
// on (morphemesEnabled), which only the settings switch does.
const projectFields = (project, ops) => {
  const current = extractFields(project) ?? { fields: [], ignoredTokens: null };
  const lexiconChoices = lexiconFieldChoices(project?.vocabs);
  const morphemesOn = morphemesEnabled(getIgtLayerInfo(project).morphemeTokenLayer);
  let fields = current.fields;
  for (const op of ops) {
    const name = String(op.name ?? '');
    const here = fields.filter((f) => f.scope === op.scope);
    if (here.some((f) => f.name === name)) continue;
    if (here.some((f) => sameNameIgnoringCase(f.name, name))) {
      throw nothingWritten(
        t(
          '{scope, select, Word {A Word field with this name already exists} Morpheme {A Morpheme field with this name already exists} Sentence {A Sentence field with this name already exists} other {A {scope} field with this name already exists}}',
          { scope: op.scope },
        ) + '.',
      );
    }
    if (op.scope === 'Morpheme' && !morphemesOn) {
      throw nothingWritten(
        t('Morphemes are turned off in this project, so a Morpheme field is not created.'),
      );
    }
    fields = [...fields, newProjectField({ name, scope: op.scope, lexiconChoices })];
  }
  if (fields.length === current.fields.length) return null;
  return { fields, ignoredTokens: current.ignoredTokens, previous: current };
};

// A lexicon's fields with the plan's new ones after them, as its Fields
// table adds them, written over what was read: {id, value, expected}, or
// null when every one exists already.
const lexiconFields = async (client, id, ops) => {
  const vocab = await client.vocabLayers.get(id);
  let fields = normalizeVocabFields(readVocabFields(vocab?.config));
  const before = fields.length;
  for (const op of ops) {
    const name = String(op.name ?? '');
    if (fields.some((f) => f.name === name)) continue;
    const refusal = vocabFieldRefusal(fields, name);
    if (refusal) throw nothingWritten(`${refusal.message}.`);
    fields = withVocabField(fields, name);
  }
  if (fields.length === before) return null;
  return {
    id,
    value: fieldsToConfig(fields),
    expected: storedConfig(vocab, IGT_NAMESPACE, 'fields') ?? null,
  };
};

/**
 * Write a plan of new fields with `client` (the approver's own), before its
 * approval is sent, as one batch. Throws, writing nothing, when a field of
 * the same name in another case exists, when a Morpheme field is asked for
 * while morphemes are off, when the fields changed since they
 * were read here, or when core refuses the batch (the approver may not make
 * a field there). Fields that exist already are left as they are, and a plan
 * whose fields all exist writes nothing and resolves false. `operation`
 * ({message, kind, ref}, plaid-ui `planOperation`) is the plan's own
 * operation, as the service opens one for every other plan it applies.
 */
export const writeFieldPlan = async (client, projectId, plan, operation = null) => {
  const ops = (plan?.ops || []).filter((op) => op?.kind === KIND);
  if (!ops.length) return false;
  const project = await client.projects.get(projectId);
  const own = ops.filter((op) => op.owner === PROJECT);
  const data = own.length ? projectFields(project, own) : null;
  const lexicons = [...new Set(ops.filter((op) => op.owner !== PROJECT).map((op) => op.owner))];
  const writes = [];
  for (const id of lexicons) {
    const w = await lexiconFields(
      client,
      id,
      ops.filter((op) => op.owner === id),
    );
    if (w) writes.push(w);
  }
  if (!data && !writes.length) return false;
  const tagsetsRead = storedConfig(project, IGT_NAMESPACE, 'tagsets');
  const write = async () => {
    const queue = data ? await prepareFieldsSave(client, projectId, data, { tagsetsRead }) : null;
    try {
      await client.batched((b) => {
        queue?.(b);
        for (const w of writes) {
          b.vocabLayers.setConfig(w.id, IGT_NAMESPACE, 'fields', w.value, undefined, {
            expected: w.expected,
          });
        }
      });
    } catch (error) {
      const status = statusOf(error);
      if (status === 403) {
        throw new Error(t('Only a maintainer may create these fields. Nothing was written.'), {
          cause: error,
        });
      }
      if (status === 409) {
        const worded = await fieldsSaveError(client, projectId, error, tagsetsRead);
        if (worded !== error) throw worded;
        throw new Error(
          t(
            'The fields this plan adds to were changed since it was made, so nothing was written. Ask the assistant to plan it again.',
          ),
          { cause: error },
        );
      }
      // A name core refuses (blank, or too long), in the server's own words
      // without the request's address.
      if (status === 400) {
        throw nothingWritten(humanizeError(error).replace(/\.?$/, '.'), error);
      }
      throw error;
    }
  };
  if (operation) {
    await client.withOperation(operation.message, write, {
      kind: operation.kind,
      ref: operation.ref,
    });
  } else {
    await write();
  }
  return true;
};
