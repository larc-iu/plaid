// The words the Tokenize tab makes: each inside one sentence, since the
// server refuses a word across two and with it the whole run, and none the
// ignored-tokens rule would hide.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '../test-helpers.js';

beforeEach(() => resetIds());

const build = ({ body, sentences, words = [], rule = null, spans = [] }) => {
  const raw = buildRawDoc({ body, sentences, words, morphemes: [] });
  const layer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
  if (rule) layer.config.plaid.ignoredTokens = rule;
  layer.spanLayers[0].spans = spans;
  const doc = makeIgtDoc({ raw });
  // The project the rule is read from.
  doc._project = { ...doc._project, textLayers: raw.textLayers };
  return doc;
};

const wordTokens = (doc) => doc.layerInfo.primaryTokenLayer.tokens;
const surface = (doc, tok) => [...doc.body].slice(tok.begin, tok.end).join('');
const sent = (doc) =>
  doc.client.calls
    .filter((c) => c.kind === 'tokens.bulkCreate')
    .flatMap((c) => c.args[0].map((w) => [w.begin, w.end]));
const insideOne = (doc) =>
  wordTokens(doc).every((w) =>
    doc.layerInfo.sentenceTokenLayer.tokens.some((s) => s.begin <= w.begin && w.end <= s.end),
  );

describe('Tokenize where untokenized letters touch across a sentence break', () => {
  it('cuts them at the break, in a script with no spaces and past the basic plane', async () => {
    const doc = build({
      body: '\u{20000}\u597d\u4e16\u754c',
      sentences: [
        { id: 's-1', begin: 0, end: 2 },
        { id: 's-2', begin: 2, end: 4 },
      ],
    });
    expect(await doc.tokenize()).toBe(2);
    await settle();
    expect(sent(doc)).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(wordTokens(doc).map((w) => surface(doc, w))).toEqual([
      '\u{20000}\u597d',
      '\u4e16\u754c',
    ]);
    expect(insideOne(doc)).toBe(true);
  });

  it('leaves the words there are, and what is on them, where they stand', async () => {
    // "q́a" and an Arabic word stand, "foo|bar" and "k|لم" cross a break.
    const body = 'q\u0301a foobar \u0642\u0644\u0645k\u0644\u0645';
    const doc = build({
      body,
      sentences: [
        { id: 's-1', begin: 0, end: 7 },
        { id: 's-2', begin: 7, end: 15 },
        { id: 's-3', begin: 15, end: 17 },
      ],
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 11, end: 14 },
      ],
      spans: [
        { id: 'sp-1', tokens: ['w-1'], value: 'ONE' },
        { id: 'sp-2', tokens: ['w-2'], value: 'PEN' },
      ],
    });
    expect(await doc.tokenize()).toBe(4);
    await settle();
    expect(wordTokens(doc).map((w) => surface(doc, w))).toEqual([
      'q\u0301a',
      'foo',
      'bar',
      '\u0642\u0644\u0645',
      'k',
      '\u0644\u0645',
    ]);
    expect(insideOne(doc)).toBe(true);
    const glossed = Object.fromEntries(
      doc.sentences.flatMap((s) => s.tokens).map((w) => [w.content, w.annotations.POS?.value]),
    );
    expect(glossed).toMatchObject({ 'q\u0301a': 'ONE', '\u0642\u0644\u0645': 'PEN' });
    expect(glossed.foo).toBeUndefined();
  });
});

describe('a word made by hand over ignored text', () => {
  const body = 'foo \u2014 b\u{1d465}r \u200f.';
  it.each([
    ['a dash', 4, 5],
    ['a direction mark', 10, 11],
  ])('is refused over %s, and nothing is written', async (_what, begin, end) => {
    const doc = build({ body, rule: { type: 'unicodePunctuation', whitelist: [] } });
    expect(await doc.createToken(begin, end)).toBe(false);
    expect(doc.error).toBe('Ignored token, not a word.');
    expect(wordTokens(doc)).toEqual([]);
    expect(doc.client.calls.filter((c) => /^tokens\./.test(c.kind))).toEqual([]);
  });

  it('is made over text with a letter in it, and over a dash where no rule ignores it', async () => {
    const doc = build({ body, rule: { type: 'unicodePunctuation', whitelist: [] } });
    expect(await doc.createToken(4, 9)).toBe(true);
    expect(wordTokens(doc).map((w) => surface(doc, w))).toEqual(['\u2014 b\u{1d465}r']);
    const plain = build({ body });
    delete plain._raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL').config.plaid
      .ignoredTokens;
    expect(await plain.createToken(4, 5)).toBe(true);
  });
});
