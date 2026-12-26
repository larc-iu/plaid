// Keys and clicks made faster than the page draws, on the canvas and in the
// chrome every app shares. Each test hands the page its actions at once
// (plaid-ui/e2e/fastKeys.js).
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture } from './fixtureProject.js';
import { rush, middleOf } from '../../plaid-ui/e2e/fastKeys.js';
import { importUmrDocument } from '../src/domain/umrImport.js';
import { getUmrLayerInfo } from '../src/utils/umrLayerUtils.js';

const FILE = `################################################################################
# :: snt1\tThe cat slept .
Index: 1 2 3 4
Words: The cat slept .

# sentence level graph:
(s1s / sleep-01
    :ARG0 (s1c / cat
        :mod (s1b / big)))

# alignment:
s1s: 3-3
s1c: 2-2

# document level annotation:


################################################################################
# :: snt2\tIt ran .
Index: 1 2 3
Words: It ran .

# sentence level graph:
(s2r / run-02
    :ARG0 (s2i / it))

# alignment:
s2r: 2-2
s2i: 1-1

# document level annotation:


`;

let S;

test.beforeEach(async ({ page }) => {
  const { projectId } = await getFixture();
  const client = new PlaidClient(CORE, readToken().token);
  const info = getUmrLayerInfo(await client.projects.get(projectId));
  const name = `fast hands ${Date.now()}`;
  const { document } = await importUmrDocument(client, projectId, name, FILE, info);
  S = { client, projectId, documentId: document.id };
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${document.id}/annotate`);
  await expect(node(page, 'cat')).toBeVisible();
  await expect(page.locator('.umr-node:focus')).toHaveCount(1);
});

test.afterEach(async () => {
  await S?.client.documents.delete(S.documentId).catch(() => {});
});

const node = (page, concept) =>
  page
    .locator('.umr-node')
    .filter({ has: page.locator('.umr-node-concept', { hasText: concept }) });
const editor = (page) => page.locator('.umr-inline-editor input');
const question = (page) => page.getByRole('alertdialog');

// Radix answers a dialog's keys once its open animation is under way, and a
// person reads the question first.
const asked = async (page) => {
  await expect(question(page)).toBeVisible();
  await page.waitForTimeout(250);
};

test('a key right after a new node goes to that node', async ({ page }) => {
  await node(page, 'sleep-01').click();
  await page.keyboard.press('n');
  await expect(editor(page)).toBeFocused();
  // Enter makes the node, Enter opens its concept, and the letters replace it.
  await rush(page, ['d', 'o', 'g', 'Enter', 'Enter', 'f', 'o', 'x', 'Enter']);
  await expect(node(page, 'fox')).toBeVisible();
  await expect(node(page, 'dog')).toHaveCount(0);
  await expect(node(page, 'fox')).toBeFocused();
});

// The editor's going hands focus to the node, and the editor kept it for itself
// until it was gone: the next key went to the page.
test('a key right after Enter saves a concept goes to the node', async ({ page }) => {
  await node(page, 'cat').click();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await rush(page, ['d', 'o', 'g', 'Enter', 'a']);
  await expect(node(page, 'dog')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Attributes' })).toBeVisible();
});

test('a key right after Escape leaves a concept goes to the node', async ({ page }) => {
  await node(page, 'cat').click();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await rush(page, ['Escape', 'a']);
  await expect(page.getByRole('dialog', { name: 'Attributes' })).toBeVisible();
  await expect(node(page, 'cat')).toBeVisible();
});

test('a key right after a delete is refused goes to the node', async ({ page }) => {
  await node(page, 'cat').click();
  await page.keyboard.press('Shift+Backspace');
  await asked(page);
  await rush(page, ['Escape', 'Enter', 'd', 'o', 'g', 'Enter']);
  await expect(node(page, 'dog')).toBeVisible();
  await expect(node(page, 'cat')).toHaveCount(0);
});

test('a key right after a delete is confirmed goes to the parent', async ({ page }) => {
  await node(page, 'cat').click();
  await page.keyboard.press('Shift+Backspace');
  await asked(page);
  await question(page).getByRole('button', { name: 'Delete' }).focus();
  await rush(page, ['Enter', 'Enter', 'n', 'a', 'p', 'Enter']);
  await expect(node(page, 'nap')).toBeVisible();
  await expect(page.locator('.umr-block').first().locator('.umr-node')).toHaveCount(1);
});

test('a click right after a dialog closes lands on what is under it', async ({ page }) => {
  await node(page, 'cat').click();
  await page.keyboard.press('Shift+Backspace');
  await asked(page);
  await rush(page, ['Escape', await middleOf(node(page, 'big'))]);
  await expect(node(page, 'big')).toHaveClass(/umr-node--focused/);
  await expect(node(page, 'big')).toBeFocused();
});

test('letters typed right after staying in Text mode go into the text', async ({ page }) => {
  await page.locator('.umr-text-toggle').first().click();
  const box = page.locator('.umr-penman-text');
  await expect(box).toBeFocused();
  const before = await box.inputValue();
  await page.keyboard.type('x');
  await page.keyboard.press('Escape');
  await asked(page);
  await rush(page, ['Escape', 'y', 'z']);
  await expect(box).toHaveValue(`xyz${before}`);
});

test('a key right after leaving Text mode goes to the graph', async ({ page }) => {
  await node(page, 'cat').click();
  await page.locator('.umr-text-toggle').first().click();
  await expect(page.locator('.umr-penman-text')).toBeFocused();
  await rush(page, ['Escape', 'Enter', 'd', 'o', 'g', 'Enter']);
  await expect(node(page, 'dog')).toBeVisible();
});

test('a key right after Escape closes the node menu goes to the node', async ({ page }) => {
  await node(page, 'cat').click({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await rush(page, ['Escape', 'Enter', 'd', 'o', 'g', 'Enter']);
  await expect(node(page, 'dog')).toBeVisible();
});

test('letters typed right after a row of the node menu go into its editor', async ({ page }) => {
  await node(page, 'cat').click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: /concept/i })
    .first()
    .focus();
  await rush(page, ['Enter', 'd', 'o', 'g', 'Enter']);
  await expect(node(page, 'dog')).toBeVisible();
});

test('a key right after Escape closes the attribute picker goes to the node', async ({ page }) => {
  await node(page, 'cat').click();
  await rush(page, ['a', 'Enter', 'Escape', 'Enter', 'd', 'o', 'g', 'Enter']);
  await expect(node(page, 'dog')).toBeVisible();
  await expect(node(page, 'dog').locator('.umr-chip-value')).toHaveCount(1);
});

test('a key right after going to the next sentence goes to that sentence', async ({ page }) => {
  await node(page, 'sleep-01').click();
  await rush(page, ['Escape', 'Tab', 'Enter', 'd', 'o', 'g', 'Enter']);
  await expect(node(page, 'dog')).toBeVisible();
  await expect(node(page, 'sleep-01')).toBeVisible();
  await expect(node(page, 'run-02')).toHaveCount(0);
});

test('a key right after Escape closes a comment thread goes to its button', async ({ page }) => {
  const button = page.locator('.sentence-comments').first();
  await button.click();
  const thread = page.getByLabel('Add a comment');
  await expect(thread).toBeFocused();
  await rush(page, ['Escape', 'Enter', 'h', 'i']);
  await expect(thread).toHaveValue('hi');
});

test('letters typed right after Enter saves a document name stay in the box', async ({ page }) => {
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/details`);
  const name = page.locator('#document-name');
  await expect(name).toBeVisible();
  const before = await name.inputValue();
  await name.click();
  await page.keyboard.press('End');
  await rush(page, ['x', 'Enter', 'y', 'z']);
  await expect(page.getByText('Document renamed')).toBeVisible();
  await expect(name).toHaveValue(`${before}xyz`);
});

test('a click on the tab still showing takes back a pick from More', async ({ page }) => {
  await page.getByTestId('tab-row-more').click();
  const details = page.getByRole('menuitem', { name: 'Details' });
  await expect(details).toBeVisible();
  const annotate = page.locator('[role=tab]', { hasText: 'Annotate' });
  await rush(page, [await middleOf(details), await middleOf(annotate)]);
  await expect(annotate).toHaveAttribute('data-state', 'active');
  await page.waitForTimeout(500);
  expect(page.url()).toContain('/annotate');
});
