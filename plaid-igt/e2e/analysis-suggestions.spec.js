import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// A word typed whole ("Dogs") is offered what another document of the project
// gave the same form in other letter case ("dogs"), and accepting it stores
// the gloss and leaves the form, and its provenance, as the person typed it.

const BODY = 'Dogs run';
let projectId;
let documentId;

const client = () => new PlaidClient(CORE, readToken().token);
const layers = async (id) => {
  const raw = await client().documents.get(id, true);
  const text = raw.textLayers[0];
  const role = (r) => text.tokenLayers.find((l) => l.config?.plaid?.role === r);
  return { text, word: role('word'), morpheme: role('morpheme'), sentence: role('sentence') };
};
const first = (layer) => layer.tokens.find((x) => x.begin === 0);
const glossOf = (morpheme) => morpheme.spanLayers.find((l) => l.name === 'Gloss');

test.beforeAll(async () => {
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Analysis Suggestions ${Date.now()}`,
    docName: 'Typed Document',
    body: BODY,
  }));
  const c = client();
  const mine = await layers(documentId);
  // The fixture gives each word one bare morpheme.
  await c.tokens.patchMetadata(first(mine.morpheme).id, [
    { op: 'set', path: ['form'], value: 'Dogs' },
  ]);

  const other = await c.documents.create(projectId, 'Glossed Document');
  const text = await c.texts.create(mine.text.id, other.id, 'dogs');
  await c.tokens.bulkCreate([{ tokenLayerId: mine.sentence.id, text: text.id, begin: 0, end: 4 }]);
  await c.tokens.create(mine.word.id, text.id, 0, 4);
  const m = await c.tokens.create(mine.morpheme.id, text.id, 0, 4, 1);
  await c.spans.create(glossOf(mine.morpheme).id, [m.id], 'DOG');
});

test.afterAll(async () => {
  if (!projectId) return;
  await client()
    .projects.delete(projectId)
    .catch((e) => console.error('cleanup failed:', e.message));
});

test('a word typed whole takes the gloss of its form in another letter case, and keeps its form', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  const { morpheme } = await layers(documentId);
  const cell = page.locator(`[data-cell-key="ma:${first(morpheme).id}:Gloss"]`);
  await expect(cell).toHaveAttribute('placeholder', 'DOG');
  await cell.click();
  await page.keyboard.press('Enter');
  const stored = async () => {
    const now = (await layers(documentId)).morpheme;
    return {
      typed: first(now).metadata,
      morphemes: now.tokens.length,
      glosses: glossOf(now).spans.map((s) => s.value),
    };
  };
  await expect.poll(stored).toEqual({ typed: { form: 'Dogs' }, morphemes: 2, glosses: ['DOG'] });
});
