import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// H2-14-2, REV-G4-9: what the link precedent query RETURNS on a real core. A
// multi-word expression linked to an entry with no type is no precedent for
// any of its words, and a word's own link still is. The query is the app's
// own (`linkPrecedentQueries`, loaded through the dev server) and is asked of
// core as the app asks it.

const BODY = 'we met at the well';

let projectId;
let documentId;
let vocabId;

const client = () => new PlaidClient(CORE, readToken().token);
const byRole = (raw, role) =>
  raw.textLayers[0].tokenLayers.find((l) => l.config?.plaid?.role === role);

test.beforeAll(async () => {
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Precedent ${Date.now()}`,
    docName: 'Precedent Document',
    body: BODY,
  }));
  const c = client();
  const raw = await c.documents.get(documentId, true);
  const words = [...byRole(raw, 'word').tokens].sort((a, b) => a.begin - b.begin);
  expect(words.map((w) => BODY.slice(w.begin, w.end))).toEqual(['we', 'met', 'at', 'the', 'well']);
  const vocab = await c.vocabLayers.create(projectId, `E2E Precedent Lexicon ${Date.now()}`);
  vocabId = vocab.id;
  const met = await c.vocabItems.create(vocabId, 'met', { morphType: 'stem' });
  // No type: the gather popover may link an expression to such an entry.
  const phrase = await c.vocabItems.create(vocabId, 'at the well');
  await c.vocabLinks.create(met.id, [words[1].id]);
  await c.vocabLinks.create(phrase.id, [words[2].id, words[3].id, words[4].id]);
});

test.afterAll(async () => {
  if (!projectId) return;
  await client()
    .projects.delete(projectId)
    .catch((e) => console.error('cleanup failed:', e.message));
});

test('a multi-word link is no precedent for its words, a single-word link still is', async ({
  page,
}) => {
  await page.goto('/');
  const queries = await page.evaluate(
    async ({ vocabId, projectId, documentId }) => {
      const { linkPrecedentQueries } = await import('/src/domain/precedent.js');
      return [
        ...linkPrecedentQueries([vocabId], { projectId }),
        ...linkPrecedentQueries([vocabId], { projectId, docId: documentId }),
      ];
    },
    { vocabId, projectId, documentId },
  );
  const c = client();
  for (const q of queries) {
    const { results } = await c.query(q);
    // [itemId, tokenValue, morphForm, role, morphType, prov, provConfirmed, count]
    expect(results.map((r) => [r[1], r[3], r[7]])).toEqual([['met', 'word', 1]]);
  }
});

test('a gloss on an unsegmented word counts under the word, one on an emptied form under nothing', async ({
  page,
}) => {
  const c = client();
  const raw = await c.documents.get(documentId, true);
  const text = raw.textLayers[0].text;
  const words = [...byRole(raw, 'word').tokens].sort((a, b) => a.begin - b.begin);
  const morphL = byRole(raw, 'morpheme');
  const glossL = morphL.spanLayers.find((l) => l.name === 'Gloss');
  const made = async (w, precedence, metadata, value) => {
    const m = await c.tokens.create(morphL.id, text.id, w.begin, w.end, precedence, metadata);
    await c.spans.create(glossL.id, [m.id], value);
    return m;
  };
  await made(words[0], 1, undefined, '1PL');
  await made(words[1], 1, { form: 'meet' }, 'MEET');
  const empty = await made(words[3], 1, { form: '' }, 'NONE');
  const entry = await c.vocabItems.create(vocabId, 'zz', { morphType: 'suffix' });
  await c.vocabLinks.create(entry.id, [empty.id]);
  await page.goto('/');
  const { links, values } = await page.evaluate(
    async ({ vocabId, projectId, morphLayer, glossId }) => {
      const p = await import('/src/domain/precedent.js');
      return {
        links: p.linkPrecedentQueries([vocabId], { projectId }),
        values: p.valuePrecedentQueries({
          morphemeTokenLayer: { id: morphLayer },
          spanLayers: { morpheme: [{ id: glossId, name: 'Gloss' }] },
        }),
      };
    },
    { vocabId, projectId, morphLayer: morphL.id, glossId: glossL.id },
  );
  const { results } = await c.query(values[0].query);
  // [form, value, prov, provConfirmed, wordText, count]
  expect(results.map((r) => [r[0], r[1], r[4], r[5]]).sort()).toEqual(
    [
      [null, '1PL', 'we', 1],
      ['meet', 'MEET', null, 1],
    ].sort(),
  );
  const linked = (await c.query(links[0])).results;
  expect(linked.map((r) => r[0])).not.toContain(entry.id);
});
