// Analyze splits a word by a space typed in Respell and joins it with the
// next one (Luke, 2026-12-29): what is sent, and what the page shows until
// the server answers. The browser spec (e2e/analyze-words.spec.js) runs both
// on a real server.
import { beforeEach, describe, expect, it } from 'vitest';
import { refusal } from '../../../plaid-client-js/src/testing.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc, resetIds, settle } from './test-helpers.js';
import { nextWordOf } from './nextWord.js';

beforeEach(() => resetIds());

const open = ({ body = 'kai im er da', words, ignored } = {}) => {
  let at = 0;
  const found = body
    .split(' ')
    .filter(Boolean)
    .map((w, i) => {
      const begin = body.indexOf(w, at);
      at = begin + w.length;
      return { id: `w-${i + 1}`, begin, end: at };
    });
  const raw = buildRawDoc({ body, words: words ?? found });
  raw.textLayers[0].text.digest = 'digest-1';
  const layer = raw.textLayers[0].tokenLayers.find((l) => l.tokens?.some((t) => t.id === 'w-1'));
  layer.config.plaid = { ...layer.config.plaid, splitOnSpace: true };
  if (ignored) layer.config.plaid.ignoredTokens = ignored;
  const client = makeFakeClient();
  const doc = makeIgtDoc({ raw, client });
  client.documents.get = async () => doc.raw;
  return { doc, client };
};
const forms = (doc) => doc.sentences.flatMap((s) => s.tokens.map((w) => w.content));
const kinds = (client) => client.calls.map((c) => c.kind);

describe('Respell with a space', () => {
  it('shows the parts at once, the word on the part that keeps more of it', async () => {
    const { doc, client } = open({ body: 'kai imerda' });
    doc.respellWord('w-2', ' im  erda ');
    expect(doc.body).toBe('kai im erda');
    expect(forms(doc)).toEqual(['kai', 'im', 'erda']);
    expect(doc.sentences[0].tokens[2].id).toBe('w-2');
    await settle(3);
    const [edit] = client.calls.filter((c) => c.kind === 'texts.edit');
    expect(edit.args[1]).toEqual([{ type: 'insert', index: 6, value: ' ' }]);
    expect(edit.args[3]).toMatchObject({ base: 'digest-1' });
    expect(client.operations.map((o) => o.message)).toContain('Respell imerda → im erda');
  });

  it('makes several words of several spaces', () => {
    const { doc } = open({ body: 'imerda' });
    doc.respellWord('w-1', 'im er da');
    expect(forms(doc)).toEqual(['im', 'er', 'da']);
    expect(doc.sentences[0].tokens[0].id).toBe('w-1');
  });

  it('leaves the word and its morpheme alone when another word is typed beside it', async () => {
    const { doc, client } = open({ body: 'kai im' });
    const morpheme = doc.layerInfo.morphemeTokenLayer.tokens.find((m) => m.id === 'm-2');
    morpheme.metadata = { form: 'im', prov: 'inferred', provSource: 'service:x' };
    doc.respellWord('w-2', 'im er');
    expect(doc.body).toBe('kai im er');
    expect(doc.sentences[0].tokens[1].id).toBe('w-2');
    await settle(3);
    const [edit] = client.calls.filter((c) => c.kind === 'texts.edit');
    expect(edit.args[1]).toEqual([{ type: 'insert', index: 6, value: ' er', side: 'before' }]);
    expect(kinds(client)).not.toContain('tokens.bulkUpdate');
  });

  it('is sent as before with no space', async () => {
    const { doc, client } = open({ body: 'kai imerda' });
    await doc.respellWord('w-2', 'imerta');
    expect(kinds(client)).toContain('texts.update');
    expect(kinds(client)).not.toContain('texts.edit');
  });
});

describe('Join with next word', () => {
  it('takes the space out and merges, in one operation', async () => {
    const { doc, client } = open();
    doc.joinWithNextWord('w-2');
    expect(doc.body).toBe('kai imer da');
    expect(forms(doc)).toEqual(['kai', 'imer', 'da']);
    expect(doc.sentences[0].tokens[1].id).toBe('w-2');
    await settle(3);
    const cut = client.calls.find((c) => c.kind === 'texts.update');
    expect(cut.args[1]).toEqual([{ type: 'delete', index: 6, value: 1 }]);
    const merge = client.calls.find((c) => c.kind === 'tokens.merge');
    expect(merge.args.slice(0, 2)).toEqual(['w-2', 'w-3']);
    expect(client.operations.map((o) => o.message)).toEqual(['Join im + er']);
  });

  it('only merges two words that touch', async () => {
    const { doc, client } = open({
      body: 'imer',
      words: [
        { id: 'w-1', begin: 0, end: 2 },
        { id: 'w-2', begin: 2, end: 4 },
      ],
    });
    await doc.joinWithNextWord('w-1');
    expect(forms(doc)).toEqual(['imer']);
    expect(kinds(client)).toContain('tokens.merge');
    expect(kinds(client)).not.toContain('texts.update');
    expect(client.operations.map((o) => o.message)).toEqual(['Join im + er']);
  });

  it('is offered over whitespace alone, within the sentence', () => {
    const { doc } = open();
    expect(nextWordOf(doc, 'w-2')?.next.id).toBe('w-3');
    expect(nextWordOf(doc, 'w-4')).toBeNull();
    const comma = [
      { id: 'w-1', begin: 0, end: 2 },
      { id: 'w-2', begin: 4, end: 6 },
    ];
    expect(nextWordOf(open({ body: 'im, er', words: comma }).doc, 'w-1')).toBeNull();
  });
});

// The words as the page shows them after the join and after Tokenize's merge
// of the same two words touching: ids, values, marks and links are the same.
describe('a join and a merge on the Tokenize tab', () => {
  const ANN = { id: 'ann@x.com', isAdmin: false };
  const VERA = { id: 'vera@x.com', isAdmin: false };
  const machine = { prov: 'inferred', provSource: 'service:gloss', provProb: 0.5 };
  const run = async (user, body, begin, write) => {
    const raw = buildRawDoc({
      body,
      words: [
        { id: 'w-1', begin: 0, end: 2, metadata: { ...machine } },
        { id: 'w-2', begin, end: begin + 2, metadata: { 'orthography:IPA': 'er' } },
      ],
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: begin + 2, metadata: { ...machine } },
      ],
    });
    raw.textLayers[0].text.digest = 'digest-1';
    const layers = raw.textLayers[0].tokenLayers;
    const words = layers.find((l) => l.tokens?.some((t) => t.id === 'w-1'));
    words.spanLayers[0].spans = [
      { id: 'p-1', tokens: ['w-1'], value: 'N', metadata: { ...machine } },
      { id: 'p-2', tokens: ['w-2'], value: 'V', metadata: {} },
    ];
    const morphemes = layers.find((l) => l.tokens?.some((t) => t.id === 'm-1'));
    morphemes.spanLayers[0].spans = [{ id: 'g-1', tokens: ['m-1'], value: 'in', metadata: {} }];
    const link = (id, token, item) => ({ id, tokens: [token], vocabItem: item, metadata: {} });
    const client = makeFakeClient();
    const doc = makeIgtDoc({
      raw,
      client,
      user,
      project: {
        id: 'proj-1',
        vocabs: [{ id: 'v1' }],
        config: { plaid: { review: { users: [ANN.id] } }, igt: {} },
        maintainers: [],
        writers: [ANN.id, VERA.id],
      },
      vocabularies: {
        v1: {
          id: 'v1',
          name: 'Lexicon',
          items: [
            { id: 'i-1', form: 'im', metadata: {} },
            { id: 'i-2', form: 'er', metadata: {} },
          ],
          vocabLinks: [
            link('l-1', 'w-1', { id: 'i-1', form: 'im' }),
            link('l-2', 'w-2', { id: 'i-2', form: 'er' }),
          ],
        },
      },
    });
    client.documents.get = async () => doc.raw;
    write(doc);
    await settle(3);
    const at = (kind) => client.calls.filter((c) => c.kind === kind).map((c) => c.args);
    const segment = doc.layerInfo.alignmentTokenLayer.tokens[0];
    return {
      segment,
      shown: {
        body: doc.body,
        words: doc.layerInfo.primaryTokenLayer.tokens,
        spans: doc.layerInfo.primaryTokenLayer.spanLayers.map((l) => l.spans),
        morphemes: doc.layerInfo.morphemeTokenLayer.tokens,
        links: doc.vocabularies.v1.vocabLinks,
      },
      sent: {
        merge: at('tokens.merge'),
        gone: at('tokens.bulkDelete'),
        word: at('tokens.patchMetadata'),
        value: at('spans.patchMetadata'),
      },
    };
  };

  it.each([
    ['a verifier', VERA],
    ['a contributor', ANN],
  ])('leave the same words, by %s', async (_, user) => {
    const joined = await run(user, 'im er', 3, (d) => d.joinWithNextWord('w-1'));
    const merged = await run(user, 'imer', 2, (d) => d.mergeTokens(['w-1', 'w-2']));
    expect(joined.shown).toEqual(merged.shown);
    expect(joined.sent).toEqual(merged.sent);
    expect(joined.shown.body).toBe('imer');
    // The transcript row's text changed, as in a respell of the word.
    const respelled = await run(user, 'im er', 3, (d) => d.respellWord('w-1', 'om'));
    expect(joined.segment.metadata).toEqual(respelled.segment.metadata);
  });
});

describe('a text changed elsewhere before the write arrives', () => {
  // The server refuses the first send, and holds `body` when read again.
  const against = (body, words) => {
    const { doc, client } = open({ body: 'im er da' });
    const { doc: theirs } = open({ body, words });
    theirs.raw.textLayers[0].text.digest = 'digest-elsewhere';
    client.documents.get = async () => theirs.raw;
    const answer = client._postBatch;
    let refused = false;
    client._postBatch = async (...args) => {
      if (refused) return answer(...args);
      refused = true;
      throw refusal(409, { error: 'text-changed' });
    };
    const errors = [];
    doc.onError = (m) => errors.push(m);
    return { doc, client, errors };
  };
  const moved = [
    { id: 'w-0', begin: 0, end: 2 },
    { id: 'w-1', begin: 3, end: 5 },
    { id: 'w-2', begin: 6, end: 8 },
    { id: 'w-3', begin: 9, end: 11 },
  ];

  it('is joined, or split, at the place the words have there', async () => {
    const join = against('oh im er da', moved);
    expect(await join.doc.joinWithNextWord('w-1')).toBe(true);
    const cuts = join.client.calls.filter((c) => c.kind === 'texts.update');
    expect(cuts.at(-1).args[1]).toEqual([{ type: 'delete', index: 5, value: 1 }]);
    expect(cuts.at(-1).args[3].base).toBe('digest-elsewhere');

    const split = against('oh im er da', moved);
    expect(await split.doc.respellWord('w-1', 'i m')).toBe(true);
    const edits = split.client.calls.filter((c) => c.kind === 'texts.edit');
    expect(edits.at(-1).args[1]).toEqual([{ type: 'insert', index: 4, value: ' ' }]);
  });

  it('is left alone when a word reads otherwise there', async () => {
    const words = [
      { id: 'w-1', begin: 0, end: 2 },
      { id: 'w-2', begin: 3, end: 5 },
      { id: 'w-3', begin: 6, end: 8 },
    ];
    const { doc, client, errors } = against('im ar da', words);
    expect(await doc.joinWithNextWord('w-1')).toBe(false);
    expect(client.calls.filter((c) => c.kind === 'texts.update')).toHaveLength(1);
    await settle(3);
    expect(doc.body).toBe('im ar da');
    expect(errors.join()).toContain('“im er” was changed elsewhere. Not joined.');
  });
});
