// Trained models: what a program outside the app tells a project about the
// models it trains on the project's own analyses, and the project's switch for
// it. Both live in project config, which every member reads.
//
//   config.igt.trainedModelsStatus  written by the trainer:
//     {version: 1, fields: {<gloss field span layer id>: {
//        state: 'not-enough-data' | 'training' | 'ready' | 'failed' | 'off',
//        reason?, eligibleSentences?, model?: {trainedAt, trainSentences,
//        heldOutSentences, wordAccuracy, heldOutWords, split: 'document' |
//        'sentence', heldOutDocuments?: [document id], ...}}}}
//   config.igt.trainedModels        the switch: {enabled: false} is off,
//                                    anything else is on.
//
// The status key is absent on a server where nothing trains, and then nothing
// of this shows. Nothing here knows which program trains or which service
// serves a model: a model is offered as an ordinary service, which says for
// itself that it wants to be chosen (`extras.preferWhenNoDefault`).
//
// Pure.

import { IGT_NAMESPACE } from './igtConfig.js';
import { existingFields } from './fieldInventory.js';

export const TRAINED_MODELS_KEY = 'trainedModels';
const TRAINED_MODELS_STATUS_KEY = 'trainedModelsStatus';

const MODEL_STATES = ['not-enough-data', 'training', 'ready', 'failed', 'off'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The trainer's status object, or null when the project has none. */
export const readTrainedModelsStatus = (config) => {
  const status = config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_STATUS_KEY];
  return isObject(status) && isObject(status.fields) ? status : null;
};

/** Whether the project has anything for the Models page to show. */
export const hasTrainedModels = (config) => readTrainedModelsStatus(config) !== null;

/** Whether training is switched on: only `{enabled: false}` is off. */
export const trainingEnabled = (config) =>
  config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_KEY]?.enabled !== false;

/** The stored value for the switch. */
export const trainingSwitchValue = (on) => ({ enabled: !!on });

/** The model a field's status names, or null. */
const modelOf = (entry) => (isObject(entry?.model) ? entry.model : null);

/**
 * The ids of every document some model is scored on and does not learn from,
 * across every field, as a Set.
 */
export const heldOutDocumentIds = (config) => {
  const out = new Set();
  const status = readTrainedModelsStatus(config);
  for (const entry of Object.values(status?.fields || {})) {
    const model = modelOf(entry);
    if (model?.split !== 'document' || !Array.isArray(model.heldOutDocuments)) continue;
    for (const id of model.heldOutDocuments) if (typeof id === 'string') out.add(id);
  }
  return out;
};

/**
 * One row per field the status names that the project still has, in the
 * project's field order: `{fieldId, fieldName, state, reason, eligibleSentences,
 * model}`. A state the app does not know reads as null.
 */
export const trainedModelRows = (project) => {
  const status = readTrainedModelsStatus(project?.config);
  if (!status) return [];
  const fields = Object.values(existingFields(project)).flat();
  return fields
    .filter((f) => isObject(status.fields[f.id]))
    .map((f) => {
      const entry = status.fields[f.id];
      return {
        fieldId: f.id,
        fieldName: f.name,
        state: MODEL_STATES.includes(entry.state) ? entry.state : null,
        reason: typeof entry.reason === 'string' ? entry.reason : null,
        eligibleSentences: Number.isFinite(entry.eligibleSentences)
          ? entry.eligibleSentences
          : null,
        model: modelOf(entry),
      };
    });
};

/**
 * A model's score as counts: `{right, words, accuracy}`, or null when the
 * status does not carry one. `right` is the word count the accuracy stands
 * for, rounded.
 */
export const modelScore = (model) => {
  const accuracy = model?.wordAccuracy;
  const words = model?.heldOutWords;
  if (!Number.isFinite(accuracy) || !Number.isFinite(words) || words <= 0) return null;
  return { right: Math.round(accuracy * words), words, accuracy };
};
