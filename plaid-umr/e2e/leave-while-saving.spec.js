// Two people in one document, each in a browser of their own. Ana changes a
// concept in each of two sentences on a slow connection and leaves Annotate
// before they save, and Ben changes the second meanwhile. Hers was made on a
// graph that is gone, so it is refused, as it is with Annotate still open.
// Alone, both land. The same as plaid-ud/e2e/leave-while-saving.spec.js.
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture } from './fixtureProject.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';
import { importUmrDocument } from '../src/domain/umrImport.js';
import { getUmrLayerInfo } from '../src/utils/umrLayerUtils.js';

const FILE = `################################################################################
# :: snt1\tThe cat slept .
Index: 1 2 3 4
Words: The cat slept .

# sentence level graph:
(s1s / sleep-01
    :ARG0 (s1c / cat))

# alignment:
s1s: 3-3
s1c: 2-2

# document level annotation:


################################################################################
# :: snt2\tIt escaped .
Index: 1 2 3
Words: It escaped .

# sentence level graph:
(s2e / escape-01)

# alignment:
s2e: 2-2

# document level annotation:


`;

let S;

test.beforeEach(async () => {
  const { projectId } = await getFixture();
  const client = new PlaidClient(CORE, readToken().token);
  const info = getUmrLayerInfo(await client.projects.get(projectId));
  const name = `leave while saving ${Date.now()}`;
  const { document } = await importUmrDocument(client, projectId, name, FILE, info);
  S = { client, projectId, documentId: document.id };
});

test.afterEach(async () => {
  await S?.client.documents.delete(S.documentId).catch(() => {});
});

const stored = async () => {
  const info = getUmrLayerInfo(await S.client.documents.get(S.documentId, true));
  return (info.conceptLayer.spans || []).map((s) => s.value).sort();
};

const node = (page, concept) =>
  page
    .locator('.umr-node')
    .filter({ has: page.locator('.umr-node-concept', { hasText: concept }) });

async function rename(page, from, to) {
  await node(page, from).click();
  await page.keyboard.press('Enter');
  const input = page.locator('.umr-inline-editor input');
  await input.fill(to);
  await page.keyboard.press('Enter');
  await expect(node(page, to)).toBeVisible();
}

async function open(browser) {
  const tab = await countingTab(browser);
  await seedAuth(tab.page);
  await tab.page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/annotate`);
  await expect(node(tab.page, 'escape-01')).toBeVisible();
  await tab.page.waitForLoadState('networkidle');
  return tab;
}

const goToTab = (page, name) =>
  page.getByRole('main').getByRole('tab', { name, exact: true }).click();

const WAYS = {
  'nothing else': async () => {},
  Comments: async (page) => {
    await goToTab(page, 'Comments');
    await expect(page.locator('.umr-node')).toHaveCount(0);
  },
  Compare: async (page) => {
    await goToTab(page, 'Compare');
    await expect(page.getByTestId('compare-empty')).toBeVisible();
  },
  // Export runs the repair a document gets when it opens, as Annotate does.
  Export: async (page) => {
    await page.evaluate(
      (h) => (window.location.hash = h),
      `/projects/${S.projectId}/documents/${S.documentId}/export`,
    );
    await expect(page.locator('.umr-node')).toHaveCount(0);
  },
  "the project's documents": async (page) => {
    await page.evaluate((h) => (window.location.hash = h), `/projects/${S.projectId}`);
    await expect(page.locator('.umr-node')).toHaveCount(0);
  },
};

for (const [where, leave] of Object.entries(WAYS)) {
  test(`a concept waiting to save when Annotate is left for ${where} is refused over someone else's`, async ({
    browser,
  }) => {
    const ana = await open(browser);
    const ben = await open(browser);
    const release = ana.hold();
    await rename(ana.page, 'sleep-01', 'ana-01');
    await rename(ana.page, 'escape-01', 'ana-02');
    await leave(ana.page);
    await rename(ben.page, 'escape-01', 'ben-02');
    await expect.poll(stored).toEqual(['ben-02', 'cat', 'sleep-01']);
    release();
    await expect.poll(stored).toEqual(['ana-01', 'ben-02', 'cat']);
    await ana.page.waitForLoadState('networkidle');
    await ana.page.waitForTimeout(800);
    expect(await stored()).toEqual(['ana-01', 'ben-02', 'cat']);
    // Said wherever she is.
    await expect(ana.page.locator('[data-sonner-toast]')).toContainText(
      'Changed elsewhere. Now showing the latest version. Redo your edit.',
    );
    await ana.ctx.close();
    await ben.ctx.close();
  });

  test(`alone, concepts waiting to save when Annotate is left for ${where} land`, async ({
    browser,
  }) => {
    const ana = await open(browser);
    const release = ana.hold();
    await rename(ana.page, 'sleep-01', 'ana-01');
    await rename(ana.page, 'escape-01', 'ana-02');
    await leave(ana.page);
    release();
    await expect.poll(stored).toEqual(['ana-01', 'ana-02', 'cat']);
    expect(ana.writes).toBe(2);
    await expect(ana.page.locator('[data-sonner-toast]')).toHaveCount(0);
    await ana.ctx.close();
  });
}
