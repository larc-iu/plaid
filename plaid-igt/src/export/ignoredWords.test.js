import { describe, it, expect } from 'vitest';
import { unzipSync } from 'fflate';
import { runExport } from './runExport.js';
import { discoverExportLayers } from './exportLayers.js';
import { EXPORT_FORMATS, newPreset } from './presets.js';
import { IgtDocument } from '../domain/IgtDocument.js';
import { COPY_FORMATS, formatSentence } from '../domain/igtExport.js';

// Exports and copies follow the Analyze grid (ruling, 2026-10-03): a word the
// ignored-tokens rule excludes is drawn with no values, so no export or copy
// format prints the values stored on it. The native archive is a lossless
// backup and keeps them.

const role = (r) => ({ plaid: { role: r } });
// "uh" is on the project's explicit ignore list, and was glossed before it was.
const IGNORED = { ignoredTokens: { type: 'blacklist', blacklist: ['uh'] } };

const wordLayer = (extra = {}) => ({
  id: 'wordL',
  config: { plaid: { ...role('word').plaid, ...IGNORED } },
  spanLayers: [
    {
      id: 'glossL',
      name: 'Gloss',
      config: { igt: { scope: 'Word', lexiconField: 'gloss' } },
      ...extra.gloss,
    },
  ],
  ...extra.layer,
});
const morphLayer = (extra = {}) => ({
  id: 'morphL',
  config: role('morpheme'),
  spanLayers: [
    {
      id: 'mglossL',
      name: 'Gloss',
      config: { igt: { scope: 'Morpheme', lexiconField: 'gloss' } },
      ...extra.gloss,
    },
  ],
  ...extra.layer,
});

const PROJECT = {
  id: 'p1',
  name: 'P',
  textLayers: [
    {
      id: 'tl',
      config: role('baseline'),
      tokenLayers: [
        wordLayer(),
        morphLayer(),
        { id: 'sentL', config: role('sentence'), spanLayers: [] },
      ],
    },
  ],
  vocabs: [],
};

// "uh dog": both words glossed, uh with FILLER on the word and FILLERM on a
// morpheme someone segmented before uh was ignored.
const RAW = {
  id: 'd1',
  name: 'Doc',
  textLayers: [
    {
      id: 'tl',
      config: role('baseline'),
      text: { id: 't1', body: 'uh dog' },
      tokenLayers: [
        wordLayer({
          layer: {
            tokens: [
              { id: 'w1', text: 't1', begin: 0, end: 2, metadata: {} },
              { id: 'w2', text: 't1', begin: 3, end: 6, metadata: {} },
            ],
          },
          gloss: {
            spans: [
              { id: 'g1', tokens: ['w1'], value: 'FILLER' },
              { id: 'g2', tokens: ['w2'], value: 'DOGWORD' },
            ],
          },
        }),
        morphLayer({
          layer: {
            tokens: [
              { id: 'm1', text: 't1', begin: 0, end: 2, precedence: 1, metadata: {} },
              { id: 'm2', text: 't1', begin: 3, end: 6, precedence: 1, metadata: {} },
            ],
          },
          gloss: {
            spans: [
              { id: 'mg1', tokens: ['m1'], value: 'FILLERM' },
              { id: 'mg2', tokens: ['m2'], value: 'DOGMORPH' },
            ],
          },
        }),
        {
          id: 'sentL',
          config: role('sentence'),
          tokens: [{ id: 's1', text: 't1', begin: 0, end: 6 }],
          spanLayers: [],
        },
      ],
    },
  ],
};

const client = {
  projects: { listDocuments: async () => [{ id: 'd1', name: 'Doc' }] },
  documents: { get: async () => JSON.parse(JSON.stringify(RAW)) },
  vocabLayers: { get: async (id) => ({ id, items: [] }) },
  comments: { list: async () => [], listInVocab: async () => [] },
  guidelines: { list: async () => [] },
  files: { list: async () => [] },
};

const allText = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const files = zipped ? Object.values(unzipSync(bytes)) : [bytes];
  return files.map((b) => new TextDecoder().decode(b)).join('\n');
};

const exportAs = async (format) => {
  const preset = newPreset(format, discoverExportLayers(PROJECT), format);
  const result = await runExport({
    client,
    project: PROJECT,
    preset,
    scope: { type: 'document', id: 'd1' },
    fetchMedia: async () => {
      throw new Error('no media');
    },
  });
  return allText(result.blob);
};

describe('an ignored word in exports', () => {
  for (const { id } of EXPORT_FORMATS.filter((f) => f.id !== 'plaid-igt-json')) {
    it(`${id} carries none of its values, and the other word keeps its own`, async () => {
      const text = await exportAs(id);
      expect(text).not.toMatch(/FILLER/i);
      // A TextGrid holds only sentences with a time, and subtitles only
      // segments with one, and this document has none.
      if (!['textgrid', 'srt', 'vtt'].includes(id)) expect(text).toMatch(/DOGWORD|DOGMORPH/i);
    });
  }

  it('the native archive keeps them', async () => {
    const text = await exportAs('plaid-igt-json');
    expect(text).toMatch(/FILLERM/);
    expect(text).toMatch(/"FILLER"/);
  });
});

describe('an ignored word in a copy', () => {
  const doc = new IgtDocument({ raw: JSON.parse(JSON.stringify(RAW)), project: PROJECT });
  const [sentence] = doc.sentences;
  const fields = { morphFields: ['Gloss'], wordFields: ['Gloss'], sentFields: [] };

  for (const { id } of COPY_FORMATS) {
    it(`${id} carries none of its values`, () => {
      const text = formatSentence(sentence, fields, id);
      expect(text).not.toMatch(/FILLER/i);
      expect(text).toMatch(/uh/);
      expect(text).toMatch(/DOGWORD|DOGMORPH/i);
    });
  }

  it('the editor reads it as text between words, and its values stay stored', () => {
    expect(sentence.tokens.map((t) => t.content)).toEqual(['dog']);
    expect(sentence.pieces.map((p) => p.content)).toEqual(['uh ', 'dog']);
    const gloss = doc.layerInfo.primaryTokenLayer.spanLayers[0].spans;
    expect(gloss.find((g) => g.tokens[0] === 'w1').value).toBe('FILLER');
  });
});
