// The real IGT assistant service (plaid-agent), started for one spec against a
// scripted model that answers every completion with "OK.". Approving a plan
// never reaches the model: the service checks the plan, applies it as the
// user and settles the record, which is what a spec wants to see done for
// real. The model is only there for the startup ping.
//
// Needs the plaid-agent Python env: PLAID_AGENT_PYTHON, else the env's python
// under the usual mamba roots (the lookup bb uses). `agentUnavailable()` says
// why it cannot run, and `skipUnlessAgent` skips on it (fails in CI). The service dials the core the specs talk to
// (`coreUrl()`: PLAID_CORE_URL, which `bb e2e` sets to its private core).

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreUrl } from '../../plaid-ui/e2e/appFixtures.js';
import { createScratchProject } from './fixtureProject.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PYTHONPATH = [
  path.join(REPO, 'plaid-agent', 'src'),
  path.join(REPO, 'plaid-client-py', 'src'),
].join(path.delimiter);

export const agentPython = () =>
  process.env.PLAID_AGENT_PYTHON ||
  ['.miniforge3', 'miniforge3', '.mambaforge', 'mambaforge', 'micromamba', 'miniconda3']
    .map((root) => path.join(os.homedir(), root, 'envs', 'plaid-agent', 'bin', 'python'))
    .find((p) => fs.existsSync(p));

// Null when the service can be started here, else the reason it cannot.
function agentUnavailable() {
  const python = agentPython();
  if (!python) return 'no plaid-agent Python env (set PLAID_AGENT_PYTHON)';
  const probe = spawnSync(python, ['-c', 'import plaid_agent.igt.service, litellm'], {
    env: { ...process.env, PYTHONPATH },
    encoding: 'utf8',
  });
  if (probe.status !== 0)
    return `plaid-agent does not import: ${probe.stderr.trim().split('\n').pop()}`;
  return null;
}

// Skips the calling test when the service cannot start here. In CI the
// nightly installs plaid-agent so these specs run, and a night whose agent
// does not import fails rather than going green with skips (REV-W3-REST B2).
export function skipUnlessAgent(test) {
  const unavailable = agentUnavailable();
  if (!unavailable) return;
  if (process.env.CI) throw new Error(`The assistant specs need plaid-agent in CI: ${unavailable}`);
  test.skip(true, unavailable);
}

// An OpenAI-compatible endpoint that answers "OK." to anything, streamed or
// not. With a `script`, each turn's model call (not the startup ping) takes
// the next of its replies, `{content, calls: [{name, arguments}]}`, and "OK."
// once it runs out. A reply `{busy: seconds}` refuses that call as the IU
// endpoint does when its key has every request slot in use: HTTP 429 with
// `Retry-After: seconds`. `asked` collects the body of every call but the
// ping, in order, so a spec can read what the model was sent. A streamed
// reply with `pace` (ms) is sent slowly: its `reasoning` first, then the
// text, then each call's arguments, each in `pieces` parts, one part every
// `pace` ms, so a page sees the service's progress, after `wait` ms of
// nothing. A reply with `when`, a function of the text of the call's
// messages, answers only a call it holds true for: the first such reply in
// the script, or the first with no `when`, so calls in flight at once each
// take their own.
function startFakeModel(script = [], asked = []) {
  const left = [...script];
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        /* answered the same */
      }
      const base = {
        id: 'chatcmpl-e2e',
        created: Math.floor(Date.now() / 1000),
        model: 'e2e-fake',
      };
      const ping = (body.messages || []).some((m) => m.content === 'ping');
      if (!ping) asked.push(body);
      const said = (body.messages || [])
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')))
        .join('\n');
      const at = ping ? -1 : left.findIndex((r) => !r.when || r.when(said));
      const reply = (at >= 0 && left.splice(at, 1)[0]) || { content: 'OK.' };
      if (reply.busy !== undefined) {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': String(reply.busy),
        });
        res.end(
          JSON.stringify({
            error: {
              message:
                'Rate limit exceeded for api_key: e2e. Limit type: max_parallel_requests. ' +
                'Current limit: 4, Remaining: 0.',
              code: '429',
            },
          }),
        );
        return;
      }
      const calls = (reply.calls || []).map((c) => ({
        id: `call_${(n += 1)}`,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.arguments) },
      }));
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunk = (delta, finish = null) =>
          res.write(
            `data: ${JSON.stringify({
              ...base,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta, finish_reason: finish }],
            })}\n\n`,
          );
        const parts = (text) => {
          const k = Math.max(1, reply.pieces ?? 1);
          const size = Math.ceil(text.length / k) || 1;
          const out = [];
          for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
          return out.length ? out : [''];
        };
        const steps = [
          ...(reply.reasoning ? parts(reply.reasoning).map((r) => [{ reasoning_content: r }]) : []),
          [{ role: 'assistant', content: reply.content || '' }],
          ...calls.flatMap((c, index) =>
            parts(c.function.arguments).map((a, i) => [
              {
                tool_calls: [
                  i === 0
                    ? { index, ...c, function: { name: c.function.name, arguments: a } }
                    : { index, function: { arguments: a } },
                ],
              },
            ]),
          ),
          [{}, calls.length ? 'tool_calls' : 'stop'],
        ];
        const send = () => {
          const step = steps.shift();
          if (!step) {
            res.end('data: [DONE]\n\n');
            return;
          }
          chunk(...step);
          if (reply.pace) setTimeout(send, reply.pace);
          else send();
        };
        if (reply.wait) setTimeout(send, reply.wait);
        else send();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: reply.content || '',
                ...(calls.length ? { tool_calls: calls } : {}),
              },
              finish_reason: calls.length ? 'tool_calls' : 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })),
  );
}

// Starts the service on one project under `serviceId`, with the token given
// (the service reads it from a `.token` in its working directory). Returns
// `stop()`, which ends the process and the model, `log()`, the service's
// output so far, for a failure message, and `asked()`, the body of every
// model call of a turn so far (the system prompt is `messages[0]`).
// `serviceName`: the name the app shows, the service's own by default.
export async function startIgtAssistant({
  token,
  projectId,
  serviceId,
  serviceName = null,
  script = [],
}) {
  const core = coreUrl();
  const asked = [];
  const { server, port } = await startFakeModel(script, asked);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaid-e2e-agent-'));
  fs.writeFileSync(path.join(dir, '.token'), token);
  let output = '';
  const child = spawn(
    agentPython(),
    [
      '-m',
      'plaid_agent.igt.service',
      projectId,
      '--url',
      core,
      '--model',
      'openai/e2e-fake',
      '--api-base',
      `http://127.0.0.1:${port}/v1`,
      '--api-key',
      'e2e',
      '--service-id',
      serviceId,
      ...(serviceName ? ['--service-name', serviceName] : []),
      // The script answers a turn's calls in order, and the reply check is a
      // call of its own that would take the next reply.
      '--no-reply-check',
    ],
    { cwd: dir, env: { ...process.env, PYTHONPATH }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  return {
    log: () => output,
    asked: () => [...asked],
    stop: async () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
        await exited;
        clearTimeout(timer);
      }
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// plaid-agent's job worker (plaid-job-worker) for one job: with `--once` it
// takes the job that waits on the core, runs it as the worker does with a
// scripted model (`--scripted-model`: `script`'s replies in order, each
// `{content}` or `{calls: [{name, arguments}]}`, the last one given again once
// they run out), and exits. `token` is an administrator's, as the worker's
// routes are. Every model call is written to its trace folder, and the answer
// is `{code, log, traces}`: the exit code, the worker's output and every
// trace file's text, joined, for what the model was sent and told.
export async function runScriptedJobWorker({ token, script, timeoutMs = 150_000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaid-e2e-worker-'));
  fs.writeFileSync(path.join(dir, '.token'), token);
  fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify(script));
  const traceDir = path.join(dir, 'traces');
  let output = '';
  const child = spawn(
    agentPython(),
    [
      '-m',
      'plaid_agent.jobworker',
      '--url',
      coreUrl(),
      '--model',
      'openai/e2e-scripted',
      '--scripted-model',
      path.join(dir, 'script.json'),
      '--trace-dir',
      traceDir,
      '--once',
    ],
    { cwd: dir, env: { ...process.env, PYTHONPATH }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(timer);
  const traces = fs.existsSync(traceDir)
    ? fs
        .readdirSync(traceDir, { recursive: true })
        .map((f) => path.join(traceDir, f))
        .filter((f) => fs.statSync(f).isFile())
        .sort()
        .map((f) => fs.readFileSync(f, 'utf8'))
        .join('\n')
    : '';
  fs.rmSync(dir, { recursive: true, force: true });
  return { code, log: output, traces };
}

// A project of its own for a spec that starts the assistant or writes
// through it, so its conversations, its assistant online and the version of
// its document are its own, whatever else runs at the same time. One
// one-sentence document, named as the fixture's is.
export const assistantProject = (label) =>
  createScratchProject({
    name: `${label} ${Date.now()}`,
    docName: 'Sample IGT Document',
    body: 'Todos los seres humanos nacen libres e iguales en dignidad y derechos.',
  });

// Every record the assistant keeps for `userId` on `projectId` (each
// conversation, its sidebar entry, its rounds), deleted, then the project.
// The conversations are the user's data, not the project's, so deleting the
// project alone leaves them. Run whether the tests passed or not: a test cut
// off before it learned its conversation's id cannot delete it itself.
export async function deleteAssistantProject(client, userId, projectId) {
  if (!projectId) return;
  const records = await client.userData
    .list(userId, { prefix: `igt:assistant:${projectId}:` })
    .catch(() => []);
  for (const e of records) await client.userData.delete(userId, e.key).catch(() => {});
  await client.projects.delete(projectId).catch(() => {});
}
