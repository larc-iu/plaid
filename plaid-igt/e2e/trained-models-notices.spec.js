import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { agentPython } from './assistantService.js';

// A real training notifies the project's maintainers: plaid-models' `train`
// runs once with the CPU lookup plug-in on the e2e core (trainForNotice.py
// makes the project and runs it), and the maintainer who made the project
// finds the notice in the bell, in English, then in French, and its link
// opens that training's page. A throwaway project, deleted afterwards, which
// deletes its notices.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let client;
let projectId;
let runId;
let dir;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  client = new PlaidClient(CORE, readToken().token);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaid-e2e-models-'));
  const tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, readToken().token);
  const run = spawnSync(
    agentPython(),
    [
      path.join(REPO, 'plaid-igt', 'e2e', 'trainForNotice.py'),
      '--url',
      CORE,
      '--token-file',
      tokenFile,
      '--home',
      path.join(dir, 'home'),
    ],
    { encoding: 'utf8', timeout: 150_000 },
  );
  if (run.status !== 0) throw new Error(`train failed:\n${run.stdout}\n${run.stderr}`);
  ({ projectId, runId } = JSON.parse(run.stdout.trim().split('\n').pop()));
});

test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const noticeRow = (page) =>
  page.locator(`a[href="#/projects/${projectId}?tab=models&training=${runId}"]`);

test('a training’s notice shows in the bell in the reader’s language and opens its page', async ({
  page,
}) => {
  const mine = (await client.notifications.list()).filter((n) => n.project === projectId);
  expect(mine.map((n) => n.kind)).toEqual(['models.first-model']);

  await seedAuth(page);
  await page.goto('/#/projects');
  const bell = page.getByRole('banner').getByRole('button', { name: 'Notifications, unread' });
  await expect(bell).toBeVisible({ timeout: 15000 });
  await bell.click();
  const row = noticeRow(page);
  await expect(row).toContainText('The first word analysis model for Gloss is in use');
  await expect(row).toContainText(/Score: \d+%\./);

  // In French, the same notice in French.
  await page.evaluate(() => localStorage.setItem('plaid.language', 'fr'));
  await page.reload();
  const cloche = page.getByRole('banner').getByRole('button', { name: 'Notifications, non lues' });
  await expect(cloche).toBeVisible({ timeout: 15000 });
  await cloche.click();
  await expect(row).toContainText('Le premier modèle d’analyse des mots pour Gloss est en service');
  await expect(row).toContainText(/Score\u00a0: \d+\s?%\./);

  await row.click();
  await expect(page).toHaveURL(
    new RegExp(`#/projects/${projectId}\\?tab=models&training=${runId}$`),
  );
  await expect(page.getByRole('heading', { name: /^Entraînement du/ })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByTestId('training-facts')).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('plaid.language'));
});
