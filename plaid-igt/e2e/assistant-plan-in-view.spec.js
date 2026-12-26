import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';

// A card that lands in the chat is decided by the buttons at its foot, so the
// chat shows them: at 1280 by 750 the card of a first reply ran under the
// message box, which said "Approve or discard the plan above". The real IGT
// assistant on a scripted model, answering at once and slowly, in the
// Assistant tab and in the panel beside a document.

const DOC = 'River story';
const ASK = `Delete the first sentence of ${DOC}`;
const SIZE = { width: 1280, height: 750 };

const deletion = (pace = {}) => [
  {
    content: 'I propose deleting the sentence.',
    calls: [{ name: 'delete_sentence', arguments: { document: DOC, refs: ['s1'] } }],
    ...pace,
  },
  { content: 'One sentence would go.', ...pace },
];
const THOUGHT = Array.from({ length: 30 }, (_, i) => `Point ${i + 1} on the river.`).join('\n');
const SLOW = { pace: 80, pieces: 12, reasoning: THOUGHT };

let client;
let userId;
let projectId;
let documentId;

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await assistantProject('plan in view'));
  await client.documents.update(documentId, DOC);
});

test.afterAll(() => deleteAssistantProject(client, userId, projectId));

test.beforeEach(async ({ page }) => {
  skipUnlessAgent(test);
  await page.setViewportSize(SIZE);
  await seedAuth(page);
});

const withService = async (serviceId, script, run) => {
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script,
  });
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.serviceId === serviceId && s.online,
          ),
        { timeout: 90_000, message: () => `the assistant never came online:\n${service.log()}` },
      )
      .toBe(true);
    await run();
  } finally {
    await service.stop();
    await client.messages.discardService(projectId, serviceId).catch(() => {});
  }
};

// `root`: the page on the Assistant tab, the panel beside a document.
const send = async (root, text = ASK) => {
  const box = root.getByRole('textbox', { name: 'Message' });
  await expect(box).toBeEditable({ timeout: 60_000 });
  await box.fill(text);
  await box.press('Enter');
};
const button = (root, name) => root.getByRole('button', { name, exact: true }).last();
const thread = (page) => page.locator('section .overflow-y-auto').first();
const seesButtons = async (root) => {
  await expect(button(root, 'Approve')).toBeVisible({ timeout: 60_000 });
  await expect(button(root, 'Approve')).toBeInViewport({ ratio: 1 });
  await expect(button(root, 'Discard')).toBeInViewport({ ratio: 1 });
};

test('a plan that lands in the Assistant tab has its buttons in view, and so has the line under a discarded one', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await withService(
    'igt:assist:e2e-view-tab',
    [...deletion(), ...deletion(SLOW), ...deletion(SLOW)],
    async () => {
      await page.goto(`/#/projects/${projectId}?tab=assistant`);
      await send(page);
      await seesButtons(page);

      // The same conversation, opened again.
      await page.reload();
      await seesButtons(page);

      await button(page, 'Discard').click();
      await expect(page.getByText('Nothing written. The assistant is waiting')).toBeInViewport({
        ratio: 1,
      });

      // A reply that is written slowly.
      await send(page);
      await expect(page.getByText('One sentence would go.')).toHaveCount(2, { timeout: 60_000 });
      await seesButtons(page);

      // The reader scrolls up while the next is written, and stays there.
      await send(page);
      await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
      await thread(page).hover();
      await page.mouse.wheel(0, -5000);
      await expect.poll(() => thread(page).evaluate((el) => el.scrollTop)).toBe(0);
      await expect(page.getByText('One sentence would go.')).toHaveCount(3, { timeout: 60_000 });
      await expect(button(page, 'Approve')).toBeEnabled();
      expect(await thread(page).evaluate((el) => el.scrollTop)).toBe(0);
    },
  );
});

test('a plan and a job card that land in the panel have their buttons in view', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const job = {
    content: '',
    calls: [
      {
        name: 'propose_job',
        arguments: { action: 'draft', documents: [DOC], brief: 'Gloss it.', fills: ['Gloss'] },
      },
    ],
  };
  await withService(
    'igt:assist:e2e-view-panel',
    [...deletion(), ...deletion(SLOW), job, { content: 'Here is the job.' }],
    async () => {
      await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
      await expect(page.locator('.igt-sentence').first()).toBeVisible({ timeout: 15_000 });
      await page
        .getByRole('banner')
        .getByRole('button', { name: 'Assistant', exact: true })
        .click();
      const panel = page.locator('aside.border-l');
      await panel.getByTitle('New conversation').click();
      await send(panel);
      await seesButtons(panel);

      // As narrow as the panel goes.
      const grip = await panel.getByRole('separator').boundingBox();
      await page.mouse.move(grip.x + 2, 300);
      await page.mouse.down();
      await page.mouse.move(grip.x + 300, 300, { steps: 5 });
      await page.mouse.up();
      await expect.poll(async () => (await panel.boundingBox()).width).toBe(320);
      await send(panel);
      await expect(panel.getByText('One sentence would go.')).toHaveCount(2, { timeout: 60_000 });
      await seesButtons(panel);

      await send(panel, 'Gloss the rest overnight.');
      await expect(button(panel, 'Start job')).toBeVisible({ timeout: 60_000 });
      await expect(button(panel, 'Start job')).toBeInViewport({ ratio: 1 });
      await expect(button(panel, 'Discard')).toBeInViewport({ ratio: 1 });
    },
  );
});
