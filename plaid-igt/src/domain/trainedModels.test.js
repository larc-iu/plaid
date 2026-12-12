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

  it('reads training as on only for enabled: true', () => {
    expect(trainingEnabled({})).toBe(false);
    expect(trainingEnabled({ igt: { trainedModels: { enabled: true } } })).toBe(true);
    expect(trainingEnabled({ igt: { trainedModels: {} } })).toBe(false);
    expect(trainingEnabled({ igt: { trainedModels: { enabled: false } } })).toBe(false);
    expect(trainingSwitchValue(false)).toEqual({ enabled: false });
    expect(trainingSwitchValue(true)).toEqual({ enabled: true });
  });

  it('collects the held-out documents of every field the project still has', () => {
    const field = (id) => ({ id, name: id, config: { igt: { scope: 'Morpheme' } } });
    const project = {
      config: status({
        a: { state: 'ready', model: { split: 'document', heldOutDocuments: ['d1', 'd2'] } },
        b: { state: 'training', model: { split: 'document', heldOutDocuments: ['d2', 'd3'] } },
        c: { state: 'ready', model: { split: 'sentence' } },
        d: { state: 'not-enough-data' },
        e: { state: 'ready', model: { split: 'document', heldOutDocuments: 'd5' } },
        gone: { state: 'ready', model: { split: 'document', heldOutDocuments: ['d4'] } },
      }),
      textLayers: [
        {
          config: { plaid: { role: 'baseline' } },
          tokenLayers: [{ spanLayers: ['a', 'b', 'c', 'd', 'e'].map(field) }],
        },
      ],
    };
    expect([...heldOutDocumentIds(project)].sort()).toEqual(['d1', 'd2', 'd3']);
    expect(heldOutDocumentIds({ config: {} }).size).toBe(0);
  });

  it('scores a model by its correct words, and not at all when the counts do not add up', () => {
    expect(modelScore({ heldOutCorrectWords: 78, heldOutWords: 96, wordAccuracy: 0.1 })).toEqual({
      right: 78,
      words: 96,
      share: 78 / 96,
    });
    expect(modelScore({ heldOutCorrectWords: 0, heldOutWords: 5 })).toEqual({
      right: 0,
      words: 5,
      share: 0,
    });
    for (const bad of [
      { wordAccuracy: 0.5, heldOutWords: 96 },
      { heldOutCorrectWords: 97, heldOutWords: 96 },
      { heldOutCorrectWords: -1, heldOutWords: 96 },
      { heldOutCorrectWords: 1.5, heldOutWords: 96 },
      { heldOutCorrectWords: 0, heldOutWords: 0 },
      { heldOutCorrectWords: 1, heldOutWords: '2' },
      null,
    ]) {
      expect(modelScore(bad)).toBe(null);
    }
  });

  it('names each row by the field it is for, and reads an unknown state as none', () => {
    const project = {
      config: status({ g: { state: 'someday', eligibleSentences: 'x', minimumSentences: 0 } }),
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
        minimumSentences: null,
        model: null,
      },
    ]);
    expect(trainedModelRows({ config: {} })).toEqual([]);
  });
});
