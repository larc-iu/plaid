// saveBaselineText, a whole body saved as the document's text: a new text is
// made with its sentences in one batch, and a text that exists takes the one
// edit between the two bodies, sent as the Baseline tab sends its edits.
import { beforeEach, describe, expect, it } from 'vitest';
import { IgtDocument } from './IgtDocument.js';
import { buildRawDoc, makeFakeClient, resetIds } from './test-helpers.js';

function makeDoc({ raw, client } = {}) {
  return new IgtDocument({
    raw: raw ?? buildRawDoc(),
    project: { id: 'proj-1', vocabs: [], config: { plaid: {} } },
    vocabularies: {},
    client: client ?? makeFakeClient(),
    projectId: 'proj-1',
  });
}

beforeEach(() => resetIds());

describe('saveBaselineText on a text that exists', () => {
  it('sends the one edit between the bodies, with the digest of the body stored', async () => {
    const raw = buildRawDoc({ body: 'the cat ran', sentences: [{ id: 's-1', begin: 0, end: 11 }] });
    raw.textLayers[0].text.digest = 'd0';
    raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL').config.igt.tokenizeNewText = false;
    const client = makeFakeClient();
    const doc = makeDoc({ raw, client });
    expect(await doc.saveBaselineText('the big cat ran')).toBe(true);
    const edit = client.calls.find((c) => c.kind === 'texts.edit');
    expect(edit.args[1]).toEqual([{ type: 'insert', index: 4, value: 'big ' }]);
    expect(edit.args[3]).toEqual({ base: 'd0' });
    expect(client.calls.map((c) => c.kind)).not.toContain('texts.update');
  });
});

describe('saveBaselineText on a document with no text yet', () => {
  it('makes the text and its sentences in one batch, the sentences naming the id minted for the text, each under an id minted for it', async () => {
    const raw = buildRawDoc({ body: '', sentences: [], words: [], morphemes: [] });
    raw.textLayers[0].text = null;
    const client = makeFakeClient({
      reloadDoc: buildRawDoc({ body: 'a\nb', sentences: [], words: [], morphemes: [] }),
    });
    const doc = makeDoc({ raw, client });
    expect(await doc.saveBaselineText('a\nb')).toBe(true);
    const create = client.calls.find((c) => c.kind === 'texts.create');
    const id = create.args[5].id;
    expect(typeof id).toBe('string');
    const seed = client.calls.find((c) => c.kind === 'tokens.bulkCreate');
    expect(seed.args[0]).toEqual([
      { id: expect.any(String), tokenLayerId: 'sentL', text: id, begin: 0, end: 2 },
      { id: expect.any(String), tokenLayerId: 'sentL', text: id, begin: 2, end: 3 },
    ]);
  });
});

// H-TEXT-2: the Tokenize tab asks this before an edit planned on the text.
describe('savingBaseline', () => {
  it('holds while an edit of the text is on its way, refused or landed', async () => {
    for (const fails of [false, true]) {
      const client = makeFakeClient();
      const raw = buildRawDoc({
        body: 'the cat ran',
        sentences: [{ id: 's-1', begin: 0, end: 11 }],
      });
      raw.textLayers[0].text.digest = 'd0';
      const words = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
      words.config.igt.tokenizeNewText = false;
      const doc = makeDoc({ raw, client });
      if (fails) {
        client.texts.edit = async () => {
          throw Object.assign(new Error('no'), { status: 400 });
        };
      }
      expect(doc.savingBaseline).toBe(false);
      const saving = doc.saveBaselineText('the big cat ran');
      expect(doc.savingBaseline).toBe(true);
      expect(await saving).toBe(!fails);
      expect(doc.savingBaseline).toBe(false);
    }
  });
});
