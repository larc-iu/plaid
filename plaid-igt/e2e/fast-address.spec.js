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

// A document opened with no tab named lands on Analyze a moment after it
// loads. A press on Baseline in that moment, while Baseline is still the tab
// showing, stays on Baseline. The press is made as soon as the landing is in
// the address, before the page has drawn it.
test('a press on the tab still showing while the landing is drawn stays there', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const replace = history.replaceState.bind(history);
    let pressed = false;
    history.replaceState = (...args) => {
      replace(...args);
      if (pressed || !/[?&]tab=analyze/.test(String(args[2] ?? ''))) return;
      pressed = true;
      queueMicrotask(() => {
        const tab = [...document.querySelectorAll('[role="tab"]')].find(
          (x) => x.textContent === 'Baseline',
        );
        const press = { bubbles: true, cancelable: true, button: 0 };
        tab.dispatchEvent(new PointerEvent('pointerdown', press));
        tab.dispatchEvent(new MouseEvent('mousedown', press));
        window.pressedBaseline = true;
      });
    };
  });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}`);
  await page.waitForFunction(() => window.pressedBaseline === true);
  await expect(page).toHaveURL(/[?&]tab=baseline/);
  await expect(page.getByRole('tab', { name: 'Baseline' })).toHaveAttribute('data-state', 'active');
  await expect(page.getByRole('tab', { name: 'Analyze' })).toHaveAttribute(
    'data-state',
    'inactive',
  );
});
