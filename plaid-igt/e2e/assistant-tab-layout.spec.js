import PlaidClient from '@larc-iu/plaid-client';
import { randomUUID } from 'node:crypto';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture } from './fixtureProject.js';
import { assistantHarness } from '../../plaid-ui/e2e/assistantChrome.js';

// The Assistant tab on a laptop window: the chat runs to the window's bottom
// edge with no page scrollbar, and on a window wide enough for the docked
// panel its header moves the conversation there. No model and no service: an
// assistant is made to look online by answering the one discovery GET.

let projectId;
let userId;
const seeded = [];

const client = () => new PlaidClient(CORE, readToken().token);

const chrome = assistantHarness({
  app: 'igt',
  expect,
  client,
  userId: () => userId,
  projectId: () => projectId,
  documentPath: (id) => `/#/projects/${projectId}/documents/${id}?tab=analyze`,
  contentSelector: '.igt-sentence',
});
const { withAssistant, panelOf, dropConversations } = chrome;

test.beforeAll(async () => {
  ({ userId } = readToken());
  ({ projectId } = await getFixture());
});

test.afterAll(async () => {
  await dropConversations(seeded, [projectId]);
});

const seed = async (title, text) => {
  const id = randomUUID();
  seeded.push(id);
  // Newer than anything another spec leaves, so the tab's own list has it
  // first, and the panel could only show another one by getting it wrong.
  await chrome.seedConversation({ id, title, text, updatedAt: new Date().toISOString() });
  return id;
};

const openTab = async (page, convId) => {
  await seedAuth(page);
  await withAssistant(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/#/projects/${projectId}?tab=assistant&conversation=${convId}`);
};

// The chat box: the conversation list and the chat beside it.
const chatBox = (page) => page.locator('aside', { hasText: 'Conversations' }).locator('..');

test('the chat runs to the bottom of a laptop window, with no page scrollbar', async ({ page }) => {
  const convId = await seed('layout thread', 'asked for the layout');
  await openTab(page, convId);
  await expect(page.getByText('Reply to layout thread')).toBeVisible({ timeout: 15000 });
  const { scrolls, gap, height } = await chatBox(page).evaluate((box) => {
    const r = box.getBoundingClientRect();
    return {
      scrolls: document.documentElement.scrollHeight > window.innerHeight,
      gap: window.innerHeight - r.bottom,
      height: r.height,
    };
  });
  expect(scrolls).toBe(false);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(16);
  // What the old fixed `100vh - 15rem` gave at this size was 528.
  expect(height).toBeGreaterThan(560);
});

test('Open in side panel moves the conversation to the panel and leaves for Documents', async ({
  page,
}) => {
  const convId = await seed('moved thread', 'asked on the tab');
  await openTab(page, convId);
  await expect(page.getByText('Reply to moved thread')).toBeVisible({ timeout: 15000 });
  await expect(panelOf(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Open in side panel' }).click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${projectId}$`));
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await expect(panelOf(page)).toBeVisible();
  await expect(panelOf(page).getByText('asked on the tab')).toBeVisible({ timeout: 15000 });
  await expect(panelOf(page).getByText('Reply to moved thread')).toBeVisible();
});

test('Open in side panel is not offered on a window too narrow for the panel', async ({ page }) => {
  const convId = await seed('narrow thread', 'asked on a narrow window');
  await openTab(page, convId);
  await page.setViewportSize({ width: 900, height: 768 });
  await expect(page.getByText('Reply to narrow thread')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'Open in side panel' })).toHaveCount(0);
});
