// The reader's place among the graphs, kept while a History entry is opened,
// left for another, and closed.
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createUmrProject } from '../src/domain/umrProjectSetup.js';
import { importUmrDocument } from '../src/domain/umrImport.js';
import { getUmrLayerInfo } from '../src/utils/umrLayerUtils.js';

const COUNT = 30;
const sentence = (
  n,
) => `################################################################################
# :: snt${n}
Index: 1 2 3
Words: Dogs chase cats

# sentence level graph:
(s${n}c / chase-01
    :ARG0 (s${n}d / dog)
    :ARG1 (s${n}k / cat))

# alignment:
s${n}c: 2-2
s${n}d: 1-1
s${n}k: 3-3

# document level annotation:


`;

const S = {};

test.beforeAll(async () => {
  const client = new PlaidClient(CORE, readToken().token);
  const created = await createUmrProject(client, `History place ${Date.now()}`);
  S.client = client;
  S.projectId = created.id;
  const project = await client.projects.get(created.id);
  const { document } = await importUmrDocument(
    client,
    created.id,
    'Doc',
    Array.from({ length: COUNT }, (_, i) => sentence(i + 1)).join(''),
    getUmrLayerInfo(project),
  );
  S.documentId = document.id;
  for (const n of ['one', 'two']) {
    await client.withOperation(`Note ${n}`, () =>
      client.documents.setMetadata(document.id, { note: n }),
    );
  }
});

test.afterAll(async () => {
  await S.client?.projects.delete(S.projectId).catch(() => {});
});

test('the sentence at the top stays there from entry to entry and back', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/annotate`);
  const block = page.locator('.umr-block[data-place-at="12"]');
  await expect(block.locator('.umr-edge-label').first()).toBeVisible({ timeout: 20000 });
  // Pressed where it stands: Playwright's click scrolls the page to a control.
  const press = (locator) => locator.evaluate((el) => el.click());
  const rail = page.getByRole('button', { name: 'History', exact: true });
  const entry = (text) => page.locator('[data-history-item]').filter({ hasText: text }).first();
  await press(rail);
  await expect(entry('Note one')).toBeVisible();
  await page.waitForFunction(() => !document.getAnimations().some((a) => a.transitionProperty));
  await block.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 200));
  const top = async () => (await block.boundingBox())?.y ?? -1;
  const stays = () => expect.poll(async () => Math.abs((await top()) - 200) <= 10).toBe(true);
  await stays();

  await press(entry('Note one'));
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await stays();
  await press(entry('Note two'));
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await stays();
  await press(rail);
  await expect(page.getByText(/This is the document as of/)).toHaveCount(0);
  await stays();
});
