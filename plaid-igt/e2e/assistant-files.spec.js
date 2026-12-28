import PlaidClient from '@larc-iu/plaid-client';
import { readFileSync } from 'node:fs';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';

// The files of a conversation and the project's, with the real IGT assistant on
// a scripted model: one of the project's files reaches the model as the same
// file from the computer does, and nothing goes to the project's files but on
// Keep, with the bytes Download gives.

// Over one stored value, with Windows line ends, a byte order mark and letters
// outside the Basic Multilingual Plane.
const TABLE = Buffer.from(
  '\uFEFFform,gloss\r\n' +
    Array.from({ length: 30_000 }, (_, i) => `\u{1E2C0}\u{1E2EC}ña${i},"طائر ${i}"\r\n`).join(''),
);

const read = { name: 'read_file', arguments: { name: 'words.csv', start_line: 29_999 } };
const SCRIPT = [
  { calls: [read] },
  { content: 'Read from the project.' },
  { calls: [read] },
  { content: 'Read from the computer.' },
  {
    calls: [
      {
        name: 'run_code',
        arguments: { code: 'save_file("clean.csv", file_rows("words.csv")[:3])' },
      },
    ],
  },
  { content: 'Here is the table.' },
];

let client;
let userId;
let projectId;

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await assistantProject('assistant files'));
});

test.afterAll(() => deleteAssistantProject(client, userId, projectId));

test('a project file is read as one from the computer is, and only Keep adds to the project', async ({
  page,
}) => {
  skipUnlessAgent(test);
  // As assistant-trace.spec.js: 90 s for the service, then three turns.
  test.setTimeout(240_000);
  const serviceId = 'igt:assist:e2e-files';
  await client.files.create(projectId, new Blob([TABLE]), { name: 'words.csv' });
  const stored = async () => (await client.files.list(projectId)).map((f) => f.name);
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
    await seedAuth(page);
    await page.goto(`/#/projects/${projectId}?tab=assistant`);
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toBeEditable({ timeout: 30_000 });
    const ask = async (text, answer) => {
      await expect(box).toBeEditable();
      await box.fill(text);
      await box.press('Enter');
      await expect(page.getByText(answer)).toBeVisible({ timeout: 60_000 });
    };
    const attached = page.getByRole('button', { name: 'Remove words.csv' });

    await page.getByRole('button', { name: 'Attach from project files' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^words\.csv/ })
      .click();
    await expect(attached).toBeVisible({ timeout: 30_000 });
    await ask('Read it.', 'Read from the project.');

    await page.getByRole('button', { name: 'New conversation' }).first().click();
    const choosing = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach a file' }).click();
    await (await choosing).setFiles([{ name: 'words.csv', mimeType: 'text/csv', buffer: TABLE }]);
    await expect(attached).toBeVisible({ timeout: 30_000 });
    await ask('Read it.', 'Read from the computer.');

    // The two turns, as the model was sent them: the note in front of the
    // message, and what read_file gave back.
    const sent = service
      .asked()
      .filter((body) => body.messages.at(-1).role === 'tool')
      .map(({ messages }) => [
        messages.findLast((m) => m.role === 'user').content,
        messages.at(-1).content,
      ]);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[0][0]).toContain('words.csv');
    expect(sent[0][1]).toContain('طائر 29999');

    await ask('Clean it.', 'Here is the table.');
    expect(await stored()).toEqual(['words.csv']);

    const chip = page.getByRole('button', { name: 'Download clean.csv' });
    const downloading = page.waitForEvent('download');
    await chip.click();
    const downloaded = readFileSync(await (await downloading).path());
    const keep = async (name) => {
      await page.getByRole('button', { name: `Actions for ${name}` }).click();
      await page.getByRole('menuitem', { name: 'Keep in project files' }).click();
      await expect(
        page.locator('[data-sonner-toast]', { hasText: `Kept ${name} in project files.` }),
      ).toBeVisible({ timeout: 30_000 });
    };
    const bytes = async (file) =>
      Buffer.from(await (await client.files.download(file.id)).arrayBuffer());
    const before = new Set((await client.files.list(projectId)).map((f) => f.id));
    await keep('clean.csv');
    await keep('words.csv');
    const kept = (await client.files.list(projectId)).filter((f) => !before.has(f.id));
    expect(kept.map((f) => f.name)).toEqual(['clean.csv', 'words.csv']);
    expect((await bytes(kept[0])).equals(downloaded)).toBe(true);
    expect((await bytes(kept[1])).equals(TABLE)).toBe(true);
  } finally {
    await test.info().attach('assistant service log', {
      body: service.log(),
      contentType: 'text/plain',
    });
    await service.stop();
    await client.messages.discardService(projectId, serviceId).catch(() => {});
  }
});
