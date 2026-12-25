import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';

// A tab clicked, and a History entry right after it, before the page has drawn
// the tab: both stand. The two presses are made in one task, which is what a
// slow page makes of two quick clicks.

const client = makeClient();
let projectId;
let documentId;

test.beforeEach(async ({ page }) => {
  ({ projectId, documentId } = await createScratchProject({
    name: `fast address ${Date.now()}`,
    docName: 'doc',
    body: 'uno dos tres',
  }));
  await client.withOperation('Rename for the history', () =>
    client.documents.update(documentId, 'doc renamed'),
  );
  await seedAuth(page);
});
test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

test('a tab clicked right before a History entry stays the tab open', async ({ page }) => {
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=baseline`);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const entry = page.getByText('Rename for the history', { exact: true }).first();
  await expect(entry).toBeVisible();
  const tab = page.getByRole('tab', { name: 'Tokenize' });
  await entry.evaluate((el, name) => {
    const strip = [...document.querySelectorAll('[role="tab"]')];
    const press = { bubbles: true, cancelable: true, button: 0 };
    strip.find((x) => x.textContent === name).dispatchEvent(new MouseEvent('mousedown', press));
    el.click();
  }, 'Tokenize');
  await expect(page).toHaveURL(/[?&]history=/);
  await expect(page).toHaveURL(/[?&]tab=tokenize/);
  await expect(tab).toHaveAttribute('data-state', 'active');
});
