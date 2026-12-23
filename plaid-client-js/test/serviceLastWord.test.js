// A service's last word on a request (its result, its stop or its error) is
// sent again while its answer goes missing. Dropped, the requester waited out
// its whole silence timeout on work that had ended (clients-parity-r4#1).
// Mirrors the Python client's tests in plaid-client-py/tests/test_service.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { serve } from '../src/services.js';

const INFO = { serviceId: 'test:echo', serviceName: 'Echo', description: 'x' };

// Serves one request, each report answered with the next of `answers` (an
// error status, 0 for no answer, 200), and gives back what was sent.
const run = async (answers, handler) => {
  const sent = [];
  const warned = [];
  const holder = {};
  const client = {
    baseUrl: 'http://plaid.test',
    retryDelaysMs: [0, 0, 0],
    messages: {
      listen: (_projectId, onEvent) => {
        holder.onEvent = onEvent;
        return { readyState: 1, close() {} };
      },
    },
    _request: async (_method, _path, { body }) => {
      sent.push(body);
      const status = answers.shift() ?? 200;
      if (status !== 200) throw Object.assign(new Error(`HTTP ${status}`), { status });
      return {};
    },
  };
  const real = console.warn;
  console.warn = (...args) => warned.push(args.join(' '));
  let done;
  const reg = serve(client, 'p1', INFO, (_data, helper) => {
    done = handler(helper);
    return done;
  });
  try {
    holder.onEvent('service_request', { requestId: 'r1', data: {} });
    await done;
  } finally {
    reg.stop();
    console.warn = real;
  }
  return { sent, warned };
};

const words = {
  result: [(h) => h.complete({ n: 3 }), { status: 'completed', data: { n: 3 } }],
  stop: [(h) => h.stopped(), { status: 'completed', data: { stopped: true } }],
  error: [(h) => h.error('No words.'), { status: 'error', data: { error: 'No words.' } }],
};
for (const [name, [send, body]] of Object.entries(words)) {
  test(`a ${name} whose answer goes missing is sent again until it lands`, async () => {
    const { sent, warned } = await run([502, 0, 200], send);
    assert.deepEqual(sent, [body, body, body]);
    assert.deepEqual(warned, []);
  });
}

test('a resend answered 404 landed the first time, and ends quietly', async () => {
  const { sent, warned } = await run([504, 404], words.result[0]);
  assert.equal(sent.length, 2);
  assert.deepEqual(warned, []);
});

test('a progress report is sent once, and a refusal of a last word is not sent again', async () => {
  assert.equal((await run([502], (h) => h.progress(5, 'Working'))).sent.length, 1);
  const refused = await run([403], words.result[0]);
  assert.equal(refused.sent.length, 1);
  assert.equal(refused.warned.length, 1);
});
