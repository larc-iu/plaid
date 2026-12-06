import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';

// A field the user asks the assistant for: the real IGT assistant on a
// scripted model plans a new word field, the card says what it creates, and
// Approve has the page create it with the user's own session
// (domain/fieldPlan.js) before the service reads it back. The next turn sees
// the field and plans a value in it.

const DOC = 'Sample IGT Document';
const NAME = 'Note E2E';

let client;
let userId;
let projectId;

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await assistantProject('assistant new field'));
});

test.afterAll(() => deleteAssistantProject(client, userId, projectId));

test.beforeEach(async ({ page }) => {
  await seedAuth(page);
});

const SCRIPT = [
  { calls: [{ name: 'create_field', arguments: { scope: 'word', name: NAME } }] },
  { content: 'The plan creates the word field. Approve it, then I can fill it.' },
  {
    calls: [
      {
        name: 'set_field',
        arguments: { document: DOC, refs: ['s1.w1'], field: NAME, value: 'first' },
      },
    ],
  },
  { content: 'The plan fills the first word.' },
];

// The new field's span layer on the word layer, or undefined.
const wordField = async () => {
  const p = await client.projects.get(projectId);
  const text = p.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const words = text.tokenLayers.find((l) => roleOf(l) === ROLES.WORD);
  return words.spanLayers.find((s) => s.name === NAME && s.config?.igt?.scope === 'Word');
};

test('a field the user asks for is created on Approve, and the next turn fills it', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  const serviceId = 'igt:assist:e2e-field';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: SCRIPT,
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
    await page.goto(`/#/projects/${projectId}?tab=assistant`);
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toBeEditable({ timeout: 30_000 });
    await box.fill(`Add a word field called ${NAME}.`);
    await box.press('Enter');
    await expect(page.getByText('The plan creates the word field.')).toBeVisible({
      timeout: 60_000,
    });
    // The card names what it creates: the scope and the name.
    await expect(page.getByText(new RegExp(`^New Word field \\W*${NAME}\\W*$`))).toBeVisible();
    expect(await wordField()).toBeUndefined();

    await page
      .getByRole('button', { name: /^Approve/ })
      .first()
      .click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible({ timeout: 30_000 });
    const layer = await wordField();
    expect(layer).toBeDefined();

    // The next turn loads the project with the field in it.
    await box.fill('Put "first" in it on the first word.');
    await box.press('Enter');
    await expect(page.getByText('The plan fills the first word.')).toBeVisible({
      timeout: 60_000,
    });
    // set_field found the field by its name and staged the value.
    const told = service
      .asked()
      .at(-1)
      .messages.filter((m) => m.role === 'tool')
      .at(-1);
    expect(String(told.content)).toMatch(/^Planned 1 change/);
  } finally {
    await test.info().attach('assistant service log', {
      body: service.log(),
      contentType: 'text/plain',
    });
    await service.stop();
    await client.messages.discardService(projectId, serviceId).catch(() => {});
  }
});
