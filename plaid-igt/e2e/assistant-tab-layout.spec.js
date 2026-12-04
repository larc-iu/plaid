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

const seed = async (title, text, updatedAt = new Date().toISOString()) => {
  const id = randomUUID();
  seeded.push(id);
  await chrome.seedConversation({ id, title, text, updatedAt });
  return id;
};

// A conversation of `turns` questions and answers, each a few lines long, far
// taller than the chat box.
const seedLong = async (title, turns) => {
  const id = randomUUID();
  seeded.push(id);
  const c = client();
  const display = [];
  const messages = [];
  for (let i = 1; i <= turns; i++) {
    const q = `Question ${i} about the free translation of sentence ${i}.`;
    const a = `Answer ${i}. ` + 'The sentence reads well and needs no change. '.repeat(6);
    messages.push({ role: 'user', content: q }, { role: 'assistant', content: a });
    display.push(
      { kind: 'user', text: q },
      {
        kind: 'assistant',
        text: a,
        plan: null,
        citations: [],
        status: null,
        model: 'e2e/model',
        steps: [],
        stepsSummary: '',
      },
    );
  }
  await c.userData.put(userId, chrome.convKey('conv', id), { messages, display });
  const now = new Date().toISOString();
  await c.userData.put(userId, chrome.convKey('meta', id), {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    serviceId: 'igt:assist:test',
    model: 'test/model',
    turns,
    pending: null,
  });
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

test('a conversation taller than the box scrolls inside it, and the page does not', async ({
  page,
}) => {
  const convId = await seedLong('long thread', 30);
  await openTab(page, convId);
  await expect(page.getByText('Question 30 about')).toBeVisible({ timeout: 15000 });
  const { scrolls, gap, thread } = await chatBox(page).evaluate((box) => {
    const r = box.getBoundingClientRect();
    const t = box.querySelector('section .overflow-y-auto');
    return {
      scrolls: document.documentElement.scrollHeight > window.innerHeight,
      gap: window.innerHeight - r.bottom,
      thread: { scrollHeight: t.scrollHeight, clientHeight: t.clientHeight },
    };
  });
  expect(scrolls).toBe(false);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(16);
  expect(thread.scrollHeight).toBeGreaterThan(thread.clientHeight * 2);
  // The first question is off the top, inside the box.
  await expect(page.getByText('Question 1 about')).not.toBeInViewport();
});

test('Open in side panel moves the conversation to the panel and leaves for Documents', async ({
  page,
}) => {
  // The moved conversation is NOT the newest: a panel left to itself would
  // come back to the newer one.
  const convId = await seed(
    'moved thread',
    'asked on the tab',
    new Date(Date.now() - 60_000).toISOString(),
  );
  await seed('newer thread', 'asked later', new Date(Date.now() + 60 * 60_000).toISOString());
  await openTab(page, convId);
  await expect(page.getByText('Reply to moved thread')).toBeVisible({ timeout: 15000 });
  await expect(panelOf(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Open in side panel' }).click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${projectId}$`));
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await expect(panelOf(page)).toBeVisible();
  await expect(panelOf(page).getByText('asked on the tab')).toBeVisible({ timeout: 15000 });
  await expect(panelOf(page).getByText('Reply to moved thread')).toBeVisible();
  await expect(panelOf(page).getByText('asked later')).toHaveCount(0);
});

test('Open in side panel is not offered on a window too narrow for the panel', async ({ page }) => {
  const convId = await seed('narrow thread', 'asked on a narrow window');
  await openTab(page, convId);
  await page.setViewportSize({ width: 900, height: 768 });
  await expect(page.getByText('Reply to narrow thread')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'Open in side panel' })).toHaveCount(0);
});
