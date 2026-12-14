import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, signInAdmin, CORE } from './fixtures.js';
import { agentPython } from './assistantService.js';

// Admin > Model server, against real `plaid_models serve` processes with the
// CPU lookup plug-in (modelHostServe.py): first with no model server at all,
// then a maintainer's server whose last pass failed, then the admin's own
// beside it, with one project's gloss training under a pass of another
// process and another project's gloss waiting. A reader cannot reach the
// tab, and the server refuses them the `host` action. Throwaway projects,
// deleted after.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const READER = { email: 'alpha-reader@x.com', password: 'alpha-pass-1' };
const KEEPER = { email: 'model-host-keeper@x.com', password: 'keeper-pass-1' };
// The name Plaid gives an account made with no display name.
const KEEPER_NAME = 'model-host-keeper';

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
let keeperServe;
let projectId;
let waitingProjectId;
let keeperProjectId;

test.beforeAll(() => {
  client = new PlaidClient(CORE, readToken().token);
});

const stop = async (proc) => {
  if (proc && proc.exitCode === null) {
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill('SIGINT');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10000))]);
    if (proc.exitCode === null) proc.kill('SIGKILL');
  }
};

// A model server for `token`, started by modelHostServe.py with `flags`: the
// process and the ids it printed.
const startServe = async (token, home, flags = []) => {
  dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'plaid-e2e-model-host-'));
  const tokenFile = path.join(dir, `${home}.token`);
  fs.writeFileSync(tokenFile, token);
  const proc = spawn(
    agentPython(),
    [
      path.join(REPO, 'plaid-igt', 'e2e', 'modelHostServe.py'),
      '--url',
      CORE,
      '--token-file',
      tokenFile,
      '--home',
      path.join(dir, home),
      ...flags,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  proc.stderr.on('data', (d) => (log += d));
  const first = await new Promise((resolve, reject) => {
    readline.createInterface({ input: proc.stdout }).once('line', resolve);
    proc.once('exit', (code) => reject(new Error(`serve exited ${code}:\n${log}`)));
  });
  return { proc, ids: JSON.parse(first) };
};

const controlLive = async (pid) =>
  (await client.messages.discoverServices(pid)).some(
    (s) => s.serviceId === 'trained-models' && s.online !== false,
  );

const keeperClient = async () => {
  const exists = await client.users.get(KEEPER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(KEEPER.email, KEEPER.password, false);
  const { token } = await PlaidClient.login(CORE, KEEPER.email, KEEPER.password);
  return { token, keeper: new PlaidClient(CORE, token) };
};

test.afterAll(async () => {
  await stop(serve);
  await stop(keeperServe);
  for (const id of [projectId, waitingProjectId, keeperProjectId])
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

test('a maintainer’s server shows, by whose it is, with its failed pass', async ({ page }) => {
  test.setTimeout(240_000);
  const { token } = await keeperClient();
  const started = await startServe(token, 'keeper', ['--fail-pass']);
  keeperServe = started.proc;
  keeperProjectId = started.ids.projectId;
  await expect.poll(() => controlLive(keeperProjectId), { timeout: 60000 }).toBe(true);

  await openTab(page);
  // The admin's own server, not running, is said first.
  const lines = page.locator('[data-status-line]');
  await expect(lines).toHaveCount(2, { timeout: 30000 });
  await expect(lines.first()).toHaveText('Your model server is not running.');
  const status = lines.nth(1);
  await expect(status).toContainText(`Run by ${KEEPER_NAME}: Running.`);
  await expect(status).toContainText('The last training pass failed.');
  const pass = page.getByTestId('last-pass');
  await expect(pass).toContainText('StateFailed');
  await expect(pass).toContainText('Projects that failed1');
  await expect(pass).toContainText("Why it failed is in the pass's output");
  // The status line's jump goes to the pass.
  await status.getByRole('button', { name: 'The last training pass failed.' }).click();
  await expect(pass).toBeInViewport();
});

test('an admin sees what trains, what waits and what ended, across projects', async ({ page }) => {
  test.setTimeout(240_000);
  const started = await startServe(readToken().token, 'home');
  serve = started.proc;
  ({ projectId, waitingProjectId } = started.ids);
  await expect.poll(() => controlLive(projectId), { timeout: 60000 }).toBe(true);
  const name = (await client.projects.get(projectId)).name;
  const waitingName = (await client.projects.get(waitingProjectId)).name;
  const keeperName = (await client.projects.get(keeperProjectId)).name;

  await openTab(page);
  const tab = page.getByTestId('model-server');
  // Both servers, the admin's own first, each by whose it is.
  await expect(tab.locator('section[data-server]')).toHaveCount(2, { timeout: 30000 });
  await expect(tab.locator('section[data-server] h2').nth(1)).toHaveText(`Run by ${KEEPER_NAME}`);
  await expect(page.locator('[data-status-line]')).toHaveCount(2);
  const view = tab.locator('section[data-server]').first();
  await expect(view).toContainText('Running since', { timeout: 30000 });
  await expect(view).toContainText('Models loaded, at most 2 at once');
  const section = (title) =>
    view.locator('div.rounded-md.border', {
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
  await expect(view.locator('[data-covers]')).toHaveText('Covers 2 projects.');
  // The maintainer's project, which their server holds.
  await expect(view.locator('[data-held]')).toContainText(keeperName);
  await expect(view.locator('[data-held]')).toContainText('stop that server');
  const pass = view.getByTestId('last-pass');
  await expect(pass).toContainText('Nightly pass');
  await expect(pass).toContainText('StateFinished');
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
  // Told once, among the requests, and the filter keeps it.
  const requests = section('Recent requests').locator('tbody tr');
  await expect(requests).toHaveCount(1);
  await expect(requests).toContainText(name);
  await expect(requests).toContainText('Word analysis');
  await expect(requests).toContainText('Failed');
  await expect(requests).toContainText(readToken().userId);
  const mine = page.locator('[data-status-line]').first();
  await expect(mine).toContainText("1 project is held by another account's model server.");
  // The line's failed requests turn on Failed only, which keeps it.
  await mine.getByRole('button', { name: '1 request failed in the last hour.' }).click();
  await expect(
    section('Recent requests').getByRole('button', { name: 'Failed only' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(requests).toHaveCount(1);
  await expect(section('Requests since the server started').locator('tbody tr')).toHaveText([
    'Speech-to-text00',
    'Translation00',
    'Word analysis11',
  ]);

  // Services lists the trained model, not the model servers' own service,
  // which runs.
  await page.goto('/#/admin?tab=services');
  await expect(view).toHaveCount(0);
  const services = page.getByRole('tabpanel').locator('table');
  await expect(services).toContainText(model.serviceId, { timeout: 15000 });
  await expect(services).not.toContainText('trained-models');
});

test('a maintainer who is not an admin is refused the host, and told nothing more', async () => {
  const { keeper } = await keeperClient();
  await client.projects.addMaintainer(projectId, KEEPER.email);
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
