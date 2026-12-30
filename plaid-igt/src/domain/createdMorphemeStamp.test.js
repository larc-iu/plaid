import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc } from './test-helpers.js';

// The morpheme a write makes for an unanalyzed word carries that write's
// stamp: a suggestion's when one was accepted, the person's own when they
// linked it themselves (REV-FX3-AGENT-1).

const ANN = { id: 'ann@x.com', isAdmin: false };

beforeEach(() => resetIds());

const docAs = (user, client) =>
  makeIgtDoc({
    raw: buildRawDoc({ morphemes: [] }),
    project: {
      id: 'proj-1',
      vocabs: [],
      config: { plaid: { review: { users: [ANN.id] } }, igt: {} },
      maintainers: [],
      writers: [ANN.id],
    },
    vocabularies: { v1: { id: 'v1', items: [{ id: 'i-1', form: 'the' }], vocabLinks: [] } },
    client,
    user,
  });

// The metadata of every morpheme the client was asked to make.
const madeMorphemes = (client) =>
  client.calls.flatMap((c) => {
    if (c.kind === 'tokens.create' && c.args[0] === 'morphL') return [c.args[5] ?? {}];
    if (c.kind === 'tokens.bulkCreate')
      return c.args[0].filter((t) => t.tokenLayerId === 'morphL').map((t) => t.metadata ?? {});
    return [];
  });

describe('a morpheme made for a write', () => {
  const analysis = { morphemes: [{ form: 'the', fields: { Gloss: 'DEF' } }] };

  it('by an accepted analysis carries the rule, confirmed for a verifier', async () => {
    const client = makeFakeClient();
    const doc = docAs(undefined, client);
    await doc.adoptWordAnalysis('w-1', analysis, doc.adoptStamp('rule:test'));
    const made = madeMorphemes(client);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      prov: 'inferred',
      provSource: 'rule:test',
      provConfirmed: true,
    });
  });

  it('by an accepted analysis is contributed for a contributor, naming the guess', async () => {
    const client = makeFakeClient();
    const doc = docAs(ANN, client);
    expect(doc.contributorId).toBe(ANN.id);
    await doc.adoptWordAnalysis('w-1', analysis, doc.adoptStamp('rule:test'));
    const made = madeMorphemes(client);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      prov: 'contributed',
      provSource: 'user:ann@x.com',
      provDetail: { guess: 'rule:test' },
    });
  });

  it("a contributor's own link makes one that is theirs", async () => {
    const client = makeFakeClient();
    const doc = docAs(ANN, client);
    await doc.linkVocab('virtual:w-1', 'i-1');
    const made = madeMorphemes(client);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ prov: 'contributed', provSource: 'user:ann@x.com' });
  });
});
