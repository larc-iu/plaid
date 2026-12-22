import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';
import { openWizard, chooseFiles } from './elanWizard.js';

// Two assistants online on one project: the one picked answers, the pick is
// kept on the account for the next conversation, and a conversation keeps the
// assistant it started with. Both are the real service, each against a
// scripted model of its own (assistantService.js). What the panel does with a
// kept pick whose assistant is offline is in plaid-ui/e2e/assistantPanel.js,
// which every app runs. The menu of the ELAN import starts on the pick too.

const NAMES = ['Assistant Alder', 'Assistant Birch'];
const IDS = ['igt:assist:e2e-alder', 'igt:assist:e2e-birch'];

let client;
let userId;
let projectId;
const running = [];

test.beforeAll(async () => {
  skipUnlessAgent(test);
  test.setTimeout(150_000);
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await assistantProject('assistant choice'));
  for (const [i, serviceId] of IDS.entries()) {
    running.push(
      await startIgtAssistant({
        token: readToken().token,
        projectId,
        serviceId,
        serviceName: NAMES[i],
        script: [1, 2].map((n) => ({ content: `Answer ${n} from ${NAMES[i]}.` })),
      }),
    );
  }
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).filter((s) => s.online).length,
      { timeout: 90_000, message: () => running.map((r) => r.log()).join('\n') },
    )
    .toBe(2);
});

test.afterAll(async () => {
  for (const service of running) await service.stop();
  if (!projectId) return;
  await client.userData.delete(userId, `igt:assistant-choice:${projectId}`).catch(() => {});
  await deleteAssistantProject(client, userId, projectId);
});

test('the assistant picked answers, and answers the next conversation after a reload', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}?tab=assistant`);
  const picker = page.getByRole('combobox', { name: 'Assistant' });
  await expect(picker).toBeVisible();
  // Not the one that answers when nothing was picked, whichever that is.
  const byDefault = (await picker.innerText()).trim();
  const [picked, pickedId] = byDefault === NAMES[0] ? [NAMES[1], IDS[1]] : [NAMES[0], IDS[0]];
  await picker.click();
  await page.getByRole('option', { name: picked }).click();
  await expect(picker).toHaveText(picked);

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('Who answers?');
  await box.press('Enter');
  await expect(page.getByText(`Answer 1 from ${picked}.`)).toBeVisible({ timeout: 60_000 });
  // The conversation is that assistant's now, with no picker.
  await expect(picker).toHaveCount(0);

  await page.getByRole('button', { name: 'New conversation' }).click();
  await expect(picker).toHaveText(picked);
  await page.reload();
  await expect(picker).toHaveText(picked);
  await box.fill('And now?');
  await box.press('Enter');
  await expect(page.getByText(`Answer 2 from ${picked}.`)).toBeVisible({ timeout: 60_000 });

  // A pick made since does not move a conversation already started.
  await page.getByRole('button', { name: 'New conversation' }).click();
  await picker.click();
  await page.getByRole('option', { name: byDefault }).click();
  await expect(picker).toHaveText(byDefault);
  await page.getByRole('link', { name: /Who answers/ }).click();
  await expect(page.getByText(`Answer 1 from ${picked}.`)).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(page.locator('section header').getByText(picked)).toBeVisible();
  const metas = await client.userData.list(userId, {
    prefix: `igt:assistant:${projectId}:meta:`,
    includeValues: true,
  });
  expect(metas.map((m) => m.value.serviceId)).toEqual([pickedId, pickedId]);
});

test('the ELAN import starts on the assistant picked, and a choice there is not kept', async ({
  page,
}) => {
  const key = `igt:assistant-choice:${projectId}`;
  // Not the first in the menu.
  await client.userData.put(userId, key, { serviceId: IDS[1] });
  await seedAuth(page);
  await openWizard(page, projectId);
  await chooseFiles(page, [
    {
      name: 'story.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nhola\n'),
    },
  ]);
  const menu = page.getByRole('combobox', { name: 'Assistant' });
  await expect(menu).toHaveValue(IDS[1]);
  await expect(menu.locator('option')).toHaveText([...NAMES, 'None']);
  await menu.selectOption(IDS[0]);
  await expect(menu).toHaveValue(IDS[0]);
  const kept = await client.userData.list(userId, { prefix: key, includeValues: true });
  expect(kept.map((e) => e.value.serviceId)).toEqual([IDS[1]]);
});
