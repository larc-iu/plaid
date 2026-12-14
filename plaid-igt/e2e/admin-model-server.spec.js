import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, signInAdmin, CORE } from './fixtures.js';
import { agentPython } from './assistantService.js';

// Admin > Model server, against a real `plaid_models serve` with the CPU
// lookup plug-in (modelHostServe.py): first with no model server at all, then
// with one project's gloss training under a pass of another process and
// another project's gloss waiting. A reader cannot reach the tab, and the
// server refuses them the `host` action. Throwaway projects, deleted after.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const READER = { email: 'alpha-reader@x.com', password: 'alpha-pass-1' };
const KEEPER = { email: 'model-host-keeper@x.com', password: 'keeper-pass-1' };

// The error a request to the service ends with, its whole text.
const refusal = (p) =>
  p.then(
    () => null,
    (err) => err.message,
  );

test.describe.configure({ mode: 'serial' });

let client;
let dir;
let serve;
let projectId;
let waitingProjectId;

test.beforeAll(() => {
  client = new PlaidClient(CORE, readToken().token);
});

test.afterAll(async () => {
  if (serve && serve.exitCode === null) {
    const exited = new Promise((resolve) => serve.once('exit', resolve));
    serve.kill('SIGINT');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10000))]);
    if (serve.exitCode === null) serve.kill('SIGKILL');
  }
  for (const id of [projectId, waitingProjectId])
    if (id) await client.projects.delete(id).catch(() => {});
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const openTab = async (page) => {
  await seedAuth(page);
  await page.goto('/#/admin?tab=model-server');
};

test('with no model server, the tab says it is not running', async ({ page }) => {
  await openTab(page);
  const empty = page.getByTestId('empty-state');
  await expect(empty).toContainText('The model server is not running.', { timeout: 15000 });
  await expect(empty.getByRole('link', { name: 'manual' })).toHaveAttribute(
    'href',
    'https://larc-iu.github.io/plaid/manual.html#_serving',
  );
});

test('an admin sees what trains, what waits and what ended, across projects', async ({ page }) => {
  test.setTimeout(240_000);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaid-e2e-model-host-'));
  const tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, readToken().token);
  serve = spawn(
    agentPython(),
    [
      path.join(REPO, 'plaid-igt', 'e2e', 'modelHostServe.py'),
      '--url',
      CORE,
      '--token-file',
      tokenFile,
      '--home',
      path.join(dir, 'home'),
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  serve.stderr.on('data', (d) => (log += d));
  const first = await new Promise((resolve, reject) => {
    readline.createInterface({ input: serve.stdout }).once('line', resolve);
    serve.once('exit', (code) => reject(new Error(`serve exited ${code}:\n${log}`)));
  });
  ({ projectId, waitingProjectId } = JSON.parse(first));
  const live = async () =>
    (await client.messages.discoverServices(projectId)).some(
      (s) => s.serviceId === 'trained-models' && s.online !== false,
    );
  await expect.poll(live, { timeout: 60000 }).toBe(true);
  const name = (await client.projects.get(projectId)).name;
  const waitingName = (await client.projects.get(waitingProjectId)).name;

  await openTab(page);
  const view = page.getByTestId('model-server');
  await expect(view).toContainText('Running since', { timeout: 30000 });
  await expect(view).toContainText('Models loaded, at most 2 at once');
  const section = (title) =>
    page.locator('div.rounded-md.border', {
      has: page.getByRole('heading', { name: title, exact: true }),
    });
  const training = section('Training now').locator('tbody tr');
  await expect(training).toHaveCount(1);
  await expect(training).toContainText(name);
  await expect(training).toContainText('Word analysis');
  await expect(training).toContainText('More training data');
  await expect(training.getByRole('link', { name })).toBeVisible();
  const waiting = section('Waiting').locator('tbody tr');
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText(waitingName);
  await expect(waiting).toContainText('Request');
  const recent = section('Recent trainings').locator('tbody tr');
  await expect(recent).toHaveCount(1);
  await expect(recent).toContainText(name);
  await expect(recent).toContainText('Success');
  await expect(section(/^Models loaded/)).toContainText('No model is loaded.');
  // Read-only: Refresh is its one button besides the column headers.
  await expect(
    view.getByRole('button', { name: /Train now|Use this model|Cancel|Unload/ }),
  ).toHaveCount(0);

  // Health, and the last pass: the one that trained the first project.
  await expect(view.locator('[data-answered]')).toContainText('Last answered');
  await expect(view.locator('[data-covers]')).toHaveText('Covers 2 projects.');
  const pass = page.getByTestId('last-pass');
  await expect(pass).toContainText('Nightly pass');
  await expect(pass).toContainText('New model in use1');
  await expect(section('Recent requests')).toContainText('No request since the server started.');
  await expect(section('Problems since the server started')).toContainText(
    'No problem since the server started.',
  );

  // A request to the trained model that fails is counted, with the reason
  // the requester was told.
  const model = (await client.messages.discoverServices(projectId)).find(
    (s) => s.online !== false && s.serviceId !== 'trained-models',
  );
  const told = await refusal(
    client.messages.requestService(projectId, model.serviceId, { document_id: 'nope' }, 30000),
  );
  expect(told).toBeTruthy();
  await page.getByRole('button', { name: 'Refresh' }).click();
  const failed = section('Recent failures').locator('tbody tr');
  await expect(failed).toHaveCount(1);
  await expect(failed).toContainText(name);
  await expect(failed).toContainText('Word analysis');
  const requests = section('Recent requests').locator('tbody tr');
  await expect(requests).toHaveCount(1);
  await expect(requests).toContainText('Failed');
  await expect(requests).toContainText(readToken().userId);
  await expect(section('Requests since the server started').locator('tbody tr')).toHaveText([
    'Speech-to-text00',
    'Translation00',
    'Word analysis11',
  ]);

  // Services lists the trained model, not the model server's own service.
  await page.goto('/#/admin?tab=services');
  await expect(view).toHaveCount(0);
  const services = page.getByRole('tabpanel').locator('table');
  await expect(services).toContainText(model.serviceId, { timeout: 15000 });
  await expect(services).not.toContainText('trained-models');
});

test('a maintainer who is not an admin is refused the host, and told nothing more', async () => {
  const exists = await client.users.get(KEEPER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(KEEPER.email, KEEPER.password, false);
  await client.projects.addMaintainer(projectId, KEEPER.email);
  const { token } = await PlaidClient.login(CORE, KEEPER.email, KEEPER.password);
  const keeper = new PlaidClient(CORE, token);
  // An admin's id in the request's data changes nothing: core says who asks.
  expect(
    await refusal(
      keeper.messages.requestService(
        projectId,
        'trained-models',
        { action: 'host', requester_id: readToken().userId },
        30000,
      ),
    ),
  ).toMatch(/^(Service error: )?Only an administrator may see this\.$/);
  // Their own project's trainings still answer them.
  const answer = await keeper.messages.requestService(
    projectId,
    'trained-models',
    { action: 'trainings' },
    30000,
  );
  expect(answer.trainings.length).toBe(1);
});

test('a reader cannot reach the tab, and the server refuses them', async ({ page }) => {
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(projectId, READER.email);
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  const reader = new PlaidClient(CORE, token);
  await expect(
    reader.messages.requestService(projectId, 'trained-models', { action: 'host' }, 30000),
  ).rejects.toThrow('Only an administrator may see this.');
  // The same project's own Models page still answers them.
  const answer = await reader.messages.requestService(
    projectId,
    'trained-models',
    { action: 'trainings' },
    30000,
  );
  expect(answer.trainings.length).toBe(1);

  await seedAuth(page, { token, userId: READER.email, displayName: READER.email, isAdmin: false });
  await page.goto('/#/admin?tab=model-server');
  await expect(page).toHaveURL(/#\/projects$/, { timeout: 15000 });
  await expect(page.getByTestId('model-server')).toHaveCount(0);
});
