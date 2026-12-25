import { describe, it, expect, vi } from 'vitest';
import { uploadRecording } from './project.js';
import { resolveIgtTargets, setupDataFor } from './projectSetup.js';
import { defaultIgnoredTokensSetup } from '../domain/igtConfig.js';

const role = (r) => ({ plaid: { role: r } });
const scoped = (name, scope) => ({ id: `sl-${name}`, name, config: { igt: { scope } } });

const PROJECT = {
  id: 'p1',
  textLayers: [
    {
      id: 'tl',
      config: role('baseline'),
      tokenLayers: [
        { id: 'wl', config: role('word'), spanLayers: [scoped('POS', 'Word')] },
        { id: 'sl', config: role('sentence'), spanLayers: [scoped('Translation', 'Sentence')] },
        { id: 'ml', config: role('morpheme'), spanLayers: [scoped('Gloss', 'Morpheme')] },
        { id: 'al', config: role('time-alignment'), spanLayers: [] },
      ],
    },
  ],
};

describe('setupDataFor', () => {
  it('builds the wizard input, Baseline first and the default ignore rule', () => {
    const setup = setupDataFor({
      projectName: 'My Corpus',
      orthographies: ['IPA'],
      fields: [{ name: 'Gloss', scope: 'Morpheme', lang: 'en' }],
      vocabularies: [{ id: 'new-lexicon', name: 'Lexicon' }],
      documentMetadata: ['Source'],
    });
    expect(setup.basicInfo).toEqual({ projectName: 'My Corpus' });
    expect(setup.orthographies.orthographies).toEqual([
      { name: 'Baseline', isBaseline: true },
      { name: 'IPA' },
    ]);
    expect(setup.fields.fields).toEqual([
      { name: 'Gloss', scope: 'Morpheme', lang: 'en', lexiconField: 'gloss', isCustom: true },
    ]);
    expect(setup.fields.ignoredTokens).toEqual(defaultIgnoredTokensSetup());
    expect(setup.vocabulary.vocabularies).toEqual([
      { id: 'new-lexicon', name: 'Lexicon', enabled: true, isCustom: true },
    ]);
    expect(setup.documentMetadata.enabledFields).toEqual([
      { name: 'Source', enabled: true, isCustom: true },
    ]);
  });

  it('writes no ignore rule at all when the caller passes null', () => {
    const setup = setupDataFor({ projectName: 'x', ignoredTokens: null });
    expect(setup.fields.ignoredTokens).toBeUndefined();
  });

  it('keeps a vocabulary the caller says is not new', () => {
    const setup = setupDataFor({
      projectName: 'x',
      vocabularies: [{ id: 'v1', name: 'Shared', isCustom: false }],
    });
    expect(setup.vocabulary.vocabularies).toEqual([
      { id: 'v1', name: 'Shared', enabled: true, isCustom: false },
    ]);
  });
});

describe('resolveIgtTargets', () => {
  it('finds the substrate and maps every field layer by scope and name', () => {
    const targets = resolveIgtTargets(PROJECT, [{ name: 'Gloss', scope: 'Morpheme' }]);
    expect(targets).toMatchObject({
      textLayerId: 'tl',
      sentenceLayerId: 'sl',
      wordLayerId: 'wl',
      morphemeLayerId: 'ml',
      alignmentLayerId: 'al',
    });
    expect(targets.spanLayerByScopeName.get('Word:POS')).toBe('sl-POS');
  });

  it('carries no alignment layer rather than refusing when there is none', () => {
    const noAlign = {
      textLayers: [
        {
          ...PROJECT.textLayers[0],
          tokenLayers: PROJECT.textLayers[0].tokenLayers.filter((t) => t.id !== 'al'),
        },
      ],
    };
    expect(resolveIgtTargets(noAlign, []).alignmentLayerId).toBeNull();
  });

  // One sentence for all four importers: they said "Project setup incomplete"
  // three times and "Run project setup first" once.
  it('says the same thing about every missing piece', () => {
    expect(() => resolveIgtTargets({ textLayers: [] }, [])).toThrow(
      /No baseline text layer\. Project setup incomplete/,
    );
    const noSubstrate = {
      textLayers: [{ id: 'tl', config: role('baseline'), tokenLayers: [] }],
    };
    expect(() => resolveIgtTargets(noSubstrate, [])).toThrow(
      /Substrate token layers missing\. Project setup incomplete/,
    );
    expect(() => resolveIgtTargets(PROJECT, [{ name: 'Nope', scope: 'Word' }])).toThrow(
      /Annotation field "Nope" \(Word\) missing\. Project setup incomplete/,
    );
  });
});

describe('uploadRecording', () => {
  it('names both its writes for the audit log, the recording and its speakers', async () => {
    const documents = { uploadMedia: vi.fn(async () => {}), patchMetadata: vi.fn(async () => {}) };
    await uploadRecording({ documents }, 'd1', 'Story', { file: {}, speakers: ['Ana', 'Ben'] });
    expect(documents.uploadMedia.mock.calls[0][2]).toBe('Import media for Story');
    expect(documents.patchMetadata.mock.calls[0]).toEqual([
      'd1',
      [{ op: 'set', path: ['channelSpeakers'], value: ['Ana', 'Ben'] }],
      'Import speakers per channel for Story',
    ]);
  });
});
