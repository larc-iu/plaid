import { describe, it, expect } from 'vitest';
import {
  applyExportPresets,
  readExportPresets,
  newPreset as presetOf,
  defaultFieldMap,
  formatExt,
  suggestPresetName,
} from './presets.js';
import { discoverExportLayers } from './exportLayers.js';
import { latexVocabulary, storedLatexVocabulary } from './latexBook.js';

// The package mints no id: every preset here is given one.
const newPreset = (format, layers, name, languages, id = 'preset-1') =>
  presetOf(format, layers, name, languages, id);

const LAYERS = {
  orthographies: ['IPA', 'Cyrillic Translit!'],
  wordFields: ['Word Gloss', 'POS'],
  morphFields: ['Gloss', 'Category', 'Etymology'],
  sentFields: ['Translation', 'Literal Translation', 'Note', 'Speaker'],
  hasMorphemes: true,
  // Each field's stored role, as exportLayers.js reads them.
  fieldRoles: {
    'Word:Word Gloss': 'gloss',
    'Word:POS': 'pos',
    'Morpheme:Gloss': 'gloss',
    'Morpheme:Category': 'pos',
    'Sentence:Translation': 'translation',
    'Sentence:Literal Translation': 'literalTranslation',
    'Sentence:Note': 'note',
  },
};

describe('defaultFieldMap', () => {
  it('inverts the FLEx import by the fields stored roles', () => {
    expect(defaultFieldMap(LAYERS)).toEqual({
      sentence: {
        Translation: 'gls',
        'Literal Translation': 'lit',
        Note: 'note',
        Speaker: 'note',
      },
      word: { 'Word Gloss': 'gls', POS: 'pos' },
      morpheme: { Gloss: 'gls', Category: 'msa' }, // Etymology unmapped → omitted
    });
  });

  it('never reads a name', () => {
    expect(
      defaultFieldMap({ ...LAYERS, fieldRoles: { 'Sentence:Speaker': 'translation' } }),
    ).toEqual({
      sentence: {
        Translation: 'note',
        'Literal Translation': 'note',
        Note: 'note',
        Speaker: 'gls',
      },
      word: {},
      morpheme: {},
    });
  });
});

describe('newPreset', () => {
  it('takes its id from the caller and makes none', () => {
    expect(() => presetOf('plaintext', LAYERS, 'Handout')).toThrow(/id is required/);
  });

  it('builds a plaintext preset with everything selected', () => {
    const p = newPreset('plaintext', LAYERS, 'Handout');
    expect(p.name).toBe('Handout');
    expect(p.id).toBe('preset-1');
    expect(p.format).toBe('plaintext');
    expect(p.options).toEqual({
      orthographies: LAYERS.orthographies,
      wordFields: LAYERS.wordFields,
      morphFields: LAYERS.morphFields,
      sentFields: LAYERS.sentFields,
      wordLine: 'segmented',
      numberSentences: true,
      includeHeader: true,
    });
  });

  it('gives an orthography whose name makes no tag, or a taken one, a private-use tag', () => {
    const tags = (orthographies, languages) =>
      newPreset('flextext', { ...LAYERS, orthographies }, 'x', languages, 'p').options.langs;
    expect(tags(['Кириллица', 'IPA', 'ဗမာ', 'ipa!'], { object: { name: 'Лезги' } })).toMatchObject({
      baseline: 'und',
      orthographies: {
        Кириллица: 'qaa-x-orth1',
        IPA: 'ipa',
        ဗမာ: 'qaa-x-orth3',
        'ipa!': 'qaa-x-orth4',
      },
    });
    // A FLEx import names an orthography by its tag, one of these included.
    expect(tags(['Кириллица', 'qaa-x-orth1', 'ဗမာ']).orthographies).toEqual({
      Кириллица: 'qaa-x-orth2',
      'qaa-x-orth1': 'qaa-x-orth1',
      ဗမာ: 'qaa-x-orth3',
    });
    // Nor the baseline's own tag.
    expect(tags(['Lez'], { object: { iso639P3: 'lez' } }).orthographies).toEqual({
      Lez: 'qaa-x-orth1',
    });
  });

  it('builds a flextext preset with default langs and sanitized orthography tags', () => {
    const p = newPreset('flextext', LAYERS);
    expect(p.options.langs).toEqual({
      baseline: 'und',
      analysis: 'en',
      orthographies: { IPA: 'ipa', 'Cyrillic Translit!': 'cyrillictranslit' },
      fieldOverrides: {},
    });
    expect(p.options.citationForms).toBe(true);
    expect(p.options.fieldMap.morpheme.Gloss).toBe('gls');
  });

  it('seeds flextext language tags from the writing-system tag first', () => {
    // The tag is what a FLEx file labels its text with; the ISO code only
    // identifies the language, and the two differ (`en`, `qaa-x-abc`).
    const p = newPreset('flextext', LAYERS, 'FLEx', {
      object: { tag: 'qaa-x-lez', iso639P3: 'lez', name: 'Lezgian' },
      meta: { tag: 'en', iso639P3: 'eng' },
    });
    expect(p.options.langs.baseline).toBe('qaa-x-lez');
    expect(p.options.langs.analysis).toBe('en');
  });

  it('seeds flextext language tags from the project language identity', () => {
    const p = newPreset('flextext', LAYERS, 'FLEx', {
      object: { iso639P3: 'lez', name: 'Lezgian' },
      meta: { name: 'Russian' },
    });
    expect(p.options.langs.baseline).toBe('lez');
    // No ISO code for the meta language, so its name is tagified instead.
    expect(p.options.langs.analysis).toBe('russian');
  });

  it('builds a CLDF preset from the heuristic field mapping', () => {
    const p = newPreset('cldf', LAYERS, 'Dataset');
    expect(p.format).toBe('cldf');
    expect(p.options).toMatchObject({
      glossField: 'Gloss',
      glossScope: 'morpheme',
      dictionary: true,
      includeMedia: true,
    });
  });
});

describe('newPreset — morphemes in TextGrid and ELAN', () => {
  // A project with a morpheme layer and no morpheme field, whose Analyze tab
  // shows morphemes or not as `showInAnalyze` says.
  const project = (showInAnalyze) => ({
    textLayers: [
      {
        config: { plaid: { role: 'baseline' } },
        tokenLayers: [
          { config: { plaid: { role: 'word' } }, spanLayers: [] },
          { config: { plaid: { role: 'sentence' } }, spanLayers: [] },
          { config: { plaid: { role: 'morpheme' }, igt: { showInAnalyze } }, spanLayers: [] },
        ],
      },
    ],
  });

  it('writes words alone by default where morphemes are off', () => {
    const layers = discoverExportLayers(project(false));
    expect(newPreset('textgrid', layers, 'p').options.wordLine).toBe('surface');
    expect(newPreset('elan', layers, 'e').options.segmentMorphemes).toBe(false);
  });

  it('writes words and morphemes by default where morphemes are on', () => {
    const layers = discoverExportLayers(project(true));
    expect(newPreset('textgrid', layers, 'p').options.wordLine).toBe('both');
    expect(newPreset('elan', layers, 'e').options.segmentMorphemes).toBe(true);
  });
});

describe('newPreset — subtitles', () => {
  it('stores the speaker off for SubRip and on for WebVTT', () => {
    expect(newPreset('srt', LAYERS, 'SubRip').options).toEqual({
      sentField: null,
      speaker: false,
      includeMedia: true,
    });
    expect(newPreset('vtt', LAYERS, 'WebVTT').options.speaker).toBe(true);
  });
});

describe('newPreset — plaid-igt-json', () => {
  it('builds the native preset: media on, vocabularies marked included', () => {
    const p = newPreset('plaid-igt-json', LAYERS, 'Archive');
    expect(p.format).toBe('plaid-igt-json');
    expect(p.includeVocabularies).toBe(true);
    expect(p.options).toEqual({ includeMedia: true });
  });
});

describe('preset persistence', () => {
  it('reads presets from project config and tolerates absence', () => {
    const presets = [{ id: 'x', name: 'A', format: 'plaintext', options: {} }];
    expect(readExportPresets({ config: { igt: { export: { presets } } } })).toEqual(presets);
    expect(readExportPresets({ config: { igt: { export: { presets: 'junk' } } } })).toEqual([]);
    expect(readExportPresets({})).toEqual([]);
    expect(readExportPresets(null)).toEqual([]);
  });

  it('applies the same write to a project in hand, keeping the rest of its config', () => {
    const project = {
      id: 'p1',
      config: { igt: { languages: { object: { name: 'Onin' } } }, plaid: { role: 'baseline' } },
    };
    const next = [{ id: 'x', name: 'A', format: 'flextext', options: {} }];
    const patched = applyExportPresets(project, next);
    expect(readExportPresets(patched)).toEqual(next);
    expect(patched.config.igt.languages).toEqual({ object: { name: 'Onin' } });
    expect(patched.config.plaid).toEqual({ role: 'baseline' });
    expect(readExportPresets(project)).toEqual([]); // the original is untouched
  });

  it("keeps a LaTeX preset's vocabulary choices through the project config", () => {
    const vocabs = [{ id: 'v1', name: 'Lexicon', config: { igt: { fields: { gloss: {} } } } }];
    const preset = newPreset('latex', LAYERS, 'Book');
    // A new preset leaves the vocabulary to its defaults: the chapter is on
    // when the project has a vocabulary.
    expect(preset.options.vocabulary).toBeUndefined();
    expect(latexVocabulary(preset.options, vocabs).include).toBe(true);
    const choice = latexVocabulary(preset.options, vocabs);
    choice.scope = 'all';
    choice.vocabularies[0].fields[0].on = false;
    const edited = {
      ...preset,
      options: { ...preset.options, vocabulary: storedLatexVocabulary(choice) },
    };
    const stored = JSON.parse(
      JSON.stringify(applyExportPresets({ id: 'p1', config: {} }, [edited])),
    );
    const [read] = readExportPresets(stored);
    expect(latexVocabulary(read.options, vocabs)).toEqual(choice);
  });
});

describe('formatExt', () => {
  it('maps formats to extensions with a txt fallback', () => {
    expect(formatExt('flextext')).toBe('flextext');
    expect(formatExt('plaintext')).toBe('txt');
    expect(formatExt('plaid-igt-json')).toBe('json');
    expect(formatExt('mystery')).toBe('txt');
  });
});

describe('suggestPresetName', () => {
  it('names the first preset of a format after the format', () => {
    expect(suggestPresetName('elan', [])).toBe('ELAN');
    expect(suggestPresetName('flextext', [])).toBe('FLEx');
    expect(suggestPresetName('cldf', [])).toBe('CLDF');
    expect(suggestPresetName('plaintext', [])).toBe('Plain text');
    expect(suggestPresetName('plaid-igt-json', [])).toBe('Plaid IGT JSON');
  });

  it('suggests nothing once that format is taken, so the names stay distinct', () => {
    const presets = [{ id: 'a', format: 'elan', name: 'ELAN' }];
    expect(suggestPresetName('elan', presets)).toBe('');
    // A different format is still unused, so it keeps its generic name.
    expect(suggestPresetName('cldf', presets)).toBe('CLDF');
  });

  it('has no suggestion for a format it does not know', () => {
    expect(suggestPresetName('mystery', [])).toBe('');
  });
});
