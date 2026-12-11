// documents.mediaEnvelope reads the waveform envelope core keeps beside a
// PCM WAV recording. The answer is the bytes as an ArrayBuffer, `version`
// and `lanes` travel as `v` and `lanes`, and a 404 (no envelope) is null
// rather than an error. Any other failure is thrown as any read's is.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaidClient } from "../src/index.js";

const BYTES = new Uint8Array([0x50, 0x4c, 0x57, 0x45, 1, 0, 2, 0]);

async function withFetch(answer, fn) {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return answer();
  };
  try {
    return { result: await fn(), seen };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const binary = () =>
  new Response(BYTES, { status: 200, headers: { "content-type": "application/octet-stream" } });
const status = (code) => () =>
  new Response(JSON.stringify({ error: "No waveform envelope for this recording" }), {
    status: code,
    headers: { "content-type": "application/json" },
  });

test("mediaEnvelope answers the bytes, with v and lanes on the query", async () => {
  const { result, seen } = await withFetch(binary, () =>
    new PlaidClient("http://core", "tok").documents.mediaEnvelope("d1", {
      version: "17-200",
      lanes: true,
    }),
  );
  assert.ok(result instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(result), BYTES);
  assert.equal(seen[0].init.method, "GET");
  assert.equal(seen[0].url, "http://core/api/v1/documents/d1/media/envelope?v=17-200&lanes=true");
});

test("mediaEnvelope sends neither when neither is given", async () => {
  const { seen } = await withFetch(binary, () =>
    new PlaidClient("http://core", "tok").documents.mediaEnvelope("d1"),
  );
  assert.equal(seen[0].url, "http://core/api/v1/documents/d1/media/envelope");
});

test("no envelope is null", async () => {
  const { result } = await withFetch(status(404), () =>
    new PlaidClient("http://core", "tok").documents.mediaEnvelope("d1"),
  );
  assert.equal(result, null);
});

test("a refusal is thrown", async () => {
  await assert.rejects(
    withFetch(status(403), () =>
      new PlaidClient("http://core", "tok").documents.mediaEnvelope("d1"),
    ),
    (e) => e.status === 403,
  );
});

test("timeout replaces the client's for this read", async () => {
  const client = new PlaidClient("http://core", "tok");
  const seen = [];
  client._request = async (method, path, opts) => {
    seen.push(opts);
    return new ArrayBuffer(0);
  };
  await client.documents.mediaEnvelope("d1", { timeout: 0 });
  assert.equal(seen[0].timeout, 0);
});

test("onChunk is given each piece, and the answer is the whole", async () => {
  const pieces = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const streamed = () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const p of pieces) c.enqueue(p);
          c.close();
        },
      }),
      { status: 200, headers: { "content-type": "application/octet-stream" } },
    );
  const seen = [];
  const { result } = await withFetch(streamed, () =>
    new PlaidClient("http://core", "tok").documents.mediaEnvelope("d1", {
      onChunk: (c) => seen.push([...c]),
    }),
  );
  assert.deepEqual(seen, [[1, 2, 3], [4, 5]]);
  assert.deepEqual([...new Uint8Array(result)], [1, 2, 3, 4, 5]);
});
