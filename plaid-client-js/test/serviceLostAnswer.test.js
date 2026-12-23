// A service request whose answer went missing (a proxy's 502 or 504, a
// dropped connection) may well have been taken and run. It is not reported
// failed: it is still running, and a request whose id is known is rejoined.
// One the server answers it does not have is over (core-users-services-r5#1).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { requestService } from '../src/services.js';

const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const streamOf = (chunks) => {
  const encoder = new TextEncoder();
  const queue = chunks.slice();
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        async read() {
          const next = queue.shift();
          if (!next) return new Promise(() => {});
          return { done: false, value: encoder.encode(next) };
        },
      }),
    },
  };
};

// `answers` maps 'submit' and 'attach' to a list of answers, one per call:
// a status number, an Error to throw, or a list of SSE chunks.
const withServer = async (answers, fn) => {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const kind = url.includes('/service-requests/') ? 'attach' : 'submit';
    calls.push(kind);
    const answer = answers[kind].shift();
    if (answer instanceof Error) throw answer;
    if (answer?.body) return answer;
    if (typeof answer === 'number') return { ok: false, status: answer, statusText: 'Bad Gateway' };
    return streamOf(answer);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
};

const client = { baseUrl: 'http://plaid.test', token: 't' };

for (const status of [502, 504]) {
  test(`a ${status} with no request id is still running, not failed`, async () => {
    await withServer({ submit: [status], attach: [] }, async (calls) => {
      await assert.rejects(
        requestService(client, 'p1', 's1', {}, 60000),
        (e) => e.status === status && e.pending === true,
      );
      assert.deepEqual(calls, ['submit']);
    });
  });
}

test('a 502 on a request whose id is known rejoins it and gets its result', async () => {
  const progress = [];
  await withServer(
    {
      submit: [502],
      attach: [[sse('progress', { progress: { percent: 90 } }), sse('result', { data: { tokens: 355 } })]],
    },
    async (calls) => {
      const result = await requestService(client, 'p1', 's1', {}, 60000, (p) => progress.push(p), undefined, {
        requestId: 'r1',
      });
      assert.deepEqual(result, { tokens: 355 });
      assert.deepEqual(progress, [{ percent: 90 }]);
      assert.deepEqual(calls, ['submit', 'attach']);
    },
  );
});

test('a dropped connection rejoins too, and a rejoin whose answer is lost tries again', async () => {
  await withServer(
    {
      submit: [new TypeError('Failed to fetch')],
      attach: [504, [sse('result', { data: { ok: true } })]],
    },
    async (calls) => {
      const result = await requestService(client, 'p1', 's1', {}, 60000, undefined, undefined, {
        requestId: 'r1',
      });
      assert.deepEqual(result, { ok: true });
      assert.deepEqual(calls, ['submit', 'attach', 'attach']);
    },
  );
});

test('a rejoined request says it was accepted, since its submit\'s word was lost', async () => {
  const accepted = [];
  await withServer({ submit: [502], attach: [[sse('result', { data: { ok: true } })]] }, async () => {
    await requestService(client, 'p1', 's1', {}, 60000, undefined, undefined, {
      requestId: 'r1',
      onAccepted: (id) => accepted.push(id),
    });
  });
  assert.deepEqual(accepted, ['r1']);
});

const known = (client_, opts) =>
  requestService(client_, 'p1', 's1', {}, 60000, undefined, undefined, { requestId: 'r1', ...opts });

test('a request the server never had gives the first error, as the end of it', { timeout: 30000 }, async () => {
  await withServer({ submit: [502], attach: [404, 404, 404] }, async (calls) => {
    await assert.rejects(
      known(client),
      (e) => e.status === 502 && !e.pending && !e.lostAnswer && !e.requestGone,
    );
    assert.deepEqual(calls, ['submit', 'attach', 'attach', 'attach'], 'it may still be on its way in');
  });
});

test('a request found on a later rejoin, having still been on its way in, gives its result', async () => {
  await withServer(
    { submit: [new TypeError('Failed to fetch')], attach: [404, [sse('result', { data: { ok: true } })]] },
    async () => assert.deepEqual(await known(client), { ok: true }),
  );
});

test('a request still unanswered at the end stays pending, whatever came between', { timeout: 30000 }, async () => {
  await withServer({ submit: [502], attach: [404, 404, 504] }, async () => {
    await assert.rejects(known(client), (e) => e.status === 504 && e.pending === true);
  });
});

test('a request the server took and then forgot (a restart) is over at the first 404', async () => {
  // The stream names the request, then ends with no result.
  const cut = { ...streamOf([]) };
  const encoder = new TextEncoder();
  const chunks = [sse('accepted', { 'request-id': 'r1' })];
  cut.body = {
    getReader: () => ({
      read: async () =>
        chunks.length ? { done: false, value: encoder.encode(chunks.shift()) } : { done: true },
    }),
  };
  const accepted = [];
  await withServer({ submit: [cut], attach: [404] }, async (calls) => {
    await assert.rejects(
      known(client, { onAccepted: (id) => accepted.push(id) }),
      (e) => e.requestGone === true && !e.pending && e.status === undefined,
    );
    assert.deepEqual(calls, ['submit', 'attach']);
    assert.deepEqual(accepted, ['r1']);
  });
});

test('a server error is the end of it: not pending, not rejoined', async () => {
  await withServer({ submit: [500], attach: [] }, async (calls) => {
    await assert.rejects(
      requestService(client, 'p1', 's1', {}, 60000, undefined, undefined, { requestId: 'r1' }),
      (e) => e.status === 500 && e.pending === undefined,
    );
    assert.deepEqual(calls, ['submit']);
  });
});
