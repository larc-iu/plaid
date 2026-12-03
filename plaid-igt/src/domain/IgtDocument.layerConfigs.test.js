import { describe, it, expect } from 'vitest';
import { IgtDocument } from './IgtDocument.js';

// A layer's config read with the project goes into a new copy of the
// document, never into the one there was: a patch keeps every layer it did
// not change the very object it was, so the document an edit was made on
// (what a refused edit is judged by) holds the same layer objects.

const raw = () => ({
  id: 'd1',
  name: 'Doc',
  textLayers: [
    {
      id: 'tl',
      config: {},
      text: { id: 't', body: 'ab' },
      tokenLayers: [
        {
          id: 'words',
          config: { plaid: { role: 'word' } },
          tokens: [{ id: 'w1', begin: 0, end: 2 }],
          spanLayers: [
            { id: 'gloss', name: 'Gloss', config: { igt: { scope: 'word' } }, spans: [] },
          ],
        },
      ],
    },
  ],
});

const project = (scope) => ({
  id: 'p',
  textLayers: [
    {
      id: 'tl',
      config: {},
      tokenLayers: [
        {
          id: 'words',
          config: { plaid: { role: 'word' } },
          spanLayers: [{ id: 'gloss', config: { igt: { scope, tagset: 'pos' } } }],
        },
      ],
    },
  ],
});

describe('layer configs read with the project', () => {
  it('leave every document there was as it was', () => {
    const doc = new IgtDocument({ raw: raw(), project: project('word') });
    // An edit, whose document before and after keep the gloss layer.
    doc._applyRawPatch((next) => {
      next.name = 'Renamed';
    });
    const before = doc._patchBase;
    const made = doc.raw;
    const was = JSON.stringify(before);
    const madeWas = JSON.stringify(made);
    doc._takeProject(project('morpheme'));
    expect(JSON.stringify(before)).toBe(was);
    expect(JSON.stringify(made)).toBe(madeWas);
    const layer = doc.raw.textLayers[0].tokenLayers[0].spanLayers[0];
    expect(layer.config).toEqual({ igt: { scope: 'morpheme', tagset: 'pos' } });
    expect(doc.raw.textLayers[0].tokenLayers[0].tokens).toBe(
      made.textLayers[0].tokenLayers[0].tokens,
    );
  });
});
