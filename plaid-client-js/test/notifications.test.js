// The notifications bundle and `projects.notify`. What each method sends is
// in fixtures/requests.json. Here: the answer is camelCased with the
// namespace stripped, the page keeps its unread count, and no write joins an
// open operation.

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

const wireNotice = {
  "notification/id": "n1",
  "notification/recipient": "a@x.org",
  "notification/project": "p1",
  "notification/project-name": "Tsez",
  "notification/kind": "models.training-failed",
  "notification/title": "Training failed",
  "notification/body": "Out of memory.",
  "notification/link": "/igt/projects/p1?tab=models",
  "notification/data": { runs: 2 },
  "notification/created-at": "2026-12-14T10:00:00.000000000Z",
  "notification/created-by": "admin@example.com",
  "notification/read": false,
  "notification/read-at": null,
};

test("a page of notifications reads back camelCased, with the unread count", async () => {
  const wire = answering({ entries: [wireNotice], "next-cursor": null, "unread-count": 1 });
  try {
    const client = new PlaidClient("http://example.test", "tok");
    const page = await client.notifications.listPage({ limit: 100 });
    assert.equal(page.unreadCount, 1);
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.entries, [
      {
        id: "n1",
        recipient: "a@x.org",
        project: "p1",
        projectName: "Tsez",
        kind: "models.training-failed",
        title: "Training failed",
        body: "Out of memory.",
        link: "/igt/projects/p1?tab=models",
        data: { runs: 2 },
        createdAt: "2026-12-14T10:00:00.000000000Z",
        createdBy: "admin@example.com",
        read: false,
        readAt: null,
      },
    ]);
    assert.deepEqual(wire.sent[0].query, { limit: "100" });
  } finally {
    wire.restore();
  }
});

test("a notification write joins no open operation", async () => {
  const wire = answering({ count: 1 });
  try {
    const client = new PlaidClient("http://example.test", "tok");
    await client.withOperation("an edit", async () => {
      await client.projects.notify("p1", { kind: "k", title: "T", to: "maintainers" });
      await client.notifications.markRead("n1");
      await client.notifications.markAllRead();
      await client.notifications.delete("n1");
    });
    assert.equal(wire.sent.length, 4);
    for (const request of wire.sent) {
      assert.equal(request.query["group-id"], undefined, `${request.method} ${request.path}`);
    }
  } finally {
    wire.restore();
  }
});

test("data passes verbatim both ways, as metadata does, so a key reads the same in every client", async () => {
  const data = { model_name: "gloss", "case-marker": 1, nested: { run_id: 2 } };
  const wire = answering({ entries: [{ ...wireNotice, "notification/data": data }], "next-cursor": null, "unread-count": 1 });
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (opts.body) bodies.push(JSON.parse(opts.body));
    return realFetch(url, opts);
  };
  try {
    const client = new PlaidClient("http://example.test", "tok");
    await client.projects.notify("p1", { kind: "k", title: "T", to: "maintainers", data });
    assert.deepEqual(bodies[0].data, data);
    assert.deepEqual((await client.notifications.listPage()).entries[0].data, data);
    assert.deepEqual((await client.notifications.list())[0].data, data);
    const [first] = (await client.notifications.iterPages().next()).value;
    assert.deepEqual(first.data, data);
    assert.equal(first.projectName, "Tsez");
  } finally {
    globalThis.fetch = realFetch;
    wire.restore();
  }
});

test("markRead answers the notice with its data verbatim", async () => {
  const data = { "model-name": "gloss" };
  const wire = answering({ ...wireNotice, "notification/data": data });
  try {
    const client = new PlaidClient("http://example.test", "tok");
    const n = await client.notifications.markRead("n1");
    assert.deepEqual(n.data, data);
    assert.equal(n.readAt, null);
  } finally {
    wire.restore();
  }
});
