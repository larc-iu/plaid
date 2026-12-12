import { describe, it, expect } from 'vitest';
import {
  hasTrainedModels,
  heldOutDocumentIds,
  modelScore,
  readTrainedModelsStatus,
  trainedModelRows,
  trainingEnabled,
  trainingSwitchValue,
} from './trainedModels.js';

const status = (fields) => ({ igt: { trainedModelsStatus: { version: 1, fields } } });

describe('trained models in project config', () => {
  it('has a status only where the trainer wrote one', () => {
    expect(hasTrainedModels({})).toBe(false);
    expect(hasTrainedModels(undefined)).toBe(false);
    expect(hasTrainedModels({ igt: { trainedModelsStatus: { version: 1 } } })).toBe(false);
    expect(hasTrainedModels(status({}))).toBe(true);
    expect(readTrainedModelsStatus(status({})).version).toBe(1);
  });

  it('reads training as off only for enabled: false', () => {
    expect(trainingEnabled({})).toBe(true);
    expect(trainingEnabled({ igt: { trainedModels: { enabled: true } } })).toBe(true);
    expect(trainingEnabled({ igt: { trainedModels: {} } })).toBe(true);
    expect(trainingEnabled({ igt: { trainedModels: { enabled: false } } })).toBe(false);
    expect(trainingSwitchValue(false)).toEqual({ enabled: false });
    expect(trainingSwitchValue(true)).toEqual({ enabled: true });
  });

  it('collects the held-out documents of every field with a document split', () => {
    const config = status({
      a: { state: 'ready', model: { split: 'document', heldOutDocuments: ['d1', 'd2'] } },
      b: { state: 'training', model: { split: 'document', heldOutDocuments: ['d2', 'd3'] } },
      c: { state: 'ready', model: { split: 'sentence' } },
      d: { state: 'not-enough-data' },
    });
    expect([...heldOutDocumentIds(config)].sort()).toEqual(['d1', 'd2', 'd3']);
    expect(heldOutDocumentIds({}).size).toBe(0);
  });

  it('scores a model as counts', () => {
    expect(modelScore({ wordAccuracy: 0.8125, heldOutWords: 96 })).toEqual({
      right: 78,
      words: 96,
      accuracy: 0.8125,
    });
    expect(modelScore({ wordAccuracy: 0.5 })).toBe(null);
    expect(modelScore({ wordAccuracy: 0.5, heldOutWords: 0 })).toBe(null);
    expect(modelScore(null)).toBe(null);
  });

  it('names each row by the field it is for, and reads an unknown state as none', () => {
    const project = {
      config: status({ g: { state: 'someday', eligibleSentences: 'x' } }),
      textLayers: [
        {
          config: { plaid: { role: 'baseline' } },
          tokenLayers: [
            { spanLayers: [{ id: 'g', name: 'Gloss', config: { igt: { scope: 'Morpheme' } } }] },
          ],
        },
      ],
    };
    expect(trainedModelRows(project)).toEqual([
      {
        fieldId: 'g',
        fieldName: 'Gloss',
        state: null,
        reason: null,
        eligibleSentences: null,
        model: null,
      },
    ]);
    expect(trainedModelRows({ config: {} })).toEqual([]);
  });
});
