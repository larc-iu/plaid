// The announcements bundle. What each method sends is in
// fixtures/requests.json. Here: the answer is camelCased with the namespace
// stripped, a write joins no open operation, and a write queues on a batch
// while a read still goes over the wire.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaidClient } from "../src/index.js";

function answering(body) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    sent.push({ method: opts.method || "GET", path: u.pathname, query: Object.fromEntries(u.searchParams) });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { sent, restore: () => (globalThis.fetch = realFetch) };
}

test("an announcement reads back camelCased, with the caller's read state", async () => {
  const wire = answering({
    "announcement/id": "a1",
    "announcement/title": "Downtime",
    "announcement/body": "Down on **Friday**.",
    "announcement/important": true,
    "announcement/expires-at": null,
    "announcement/created-at": "2026-12-04T10:00:00.000000000Z",
    "announcement/created-by": "admin@example.com",
    "announcement/updated-at": "2026-12-04T10:00:00.000000000Z",
    "announcement/read": true,
    "announcement/read-at": "2026-12-04T11:00:00.000000000Z",
  });
  try {
    const client = new PlaidClient("http://example.test", "tok");
    const a = await client.announcements.markRead("a1");
    assert.deepEqual(a, {
      id: "a1",
      title: "Downtime",
      body: "Down on **Friday**.",
      important: true,
      expiresAt: null,
      createdAt: "2026-12-04T10:00:00.000000000Z",
      createdBy: "admin@example.com",
      updatedAt: "2026-12-04T10:00:00.000000000Z",
      read: true,
      readAt: "2026-12-04T11:00:00.000000000Z",
    });
  } finally {
    wire.restore();
  }
});

test("an announcement write joins no open operation", async () => {
  const wire = answering({});
  try {
    const client = new PlaidClient("http://example.test", "tok");
    await client.withOperation("an edit", async () => {
      await client.announcements.create("T", "B");
      await client.announcements.update("a1", { title: "U" });
      await client.announcements.markRead("a1");
    });
    for (const request of wire.sent) {
      assert.equal(request.query["group-id"], undefined, `${request.method} ${request.path}`);
    }
  } finally {
    wire.restore();
  }
});

test("a write queues on a batch and a read still goes over the wire", async () => {
  const sent = [];
  const client = new PlaidClient("http://example.test", "tok");
  client._request = async (method, path) => {
    sent.push(`${method} ${path}`);
    return { entries: [], nextCursor: null };
  };
  // The bundles captured the ORIGINAL _request when they were installed, so
  // they have to be rebuilt against the stub.
  client._installResources();

  const batch = client.batch();
  assert.deepEqual(await batch.announcements.markRead("a1"), { batched: true });
  assert.equal(batch.operations.length, 1);
  assert.equal(batch.operations[0].path, "/api/v1/announcements/a1/read");

  await batch.announcements.list();
  assert.deepEqual(sent, ["GET /api/v1/announcements"]);
  assert.equal(batch.operations.length, 1);
});
