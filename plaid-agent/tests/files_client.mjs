// The JavaScript client's `files` bundle, driven by test_files_live.py: one
// JSON command a line on stdin, `{url, token, op, ...}`, and one JSON answer a
// line on stdout, `{ok}` or `{error, status, data}`.
import { createInterface } from "node:readline";
import { PlaidClient } from "../../plaid-client-js/src/index.js";

const ops = {
  list: (c, a) => c.files.list(a.project),
  get: (c, a) => c.files.get(a.id),
  create: (c, a) =>
    c.files.create(a.project, new Blob([Buffer.from(a.base64, "base64")]), { id: a.id, name: a.name }, a.audit),
  // Stopped while the bytes go up: node's fetch tells no progress to stop at.
  stopped: (c, a) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 10);
    return c.files.create(a.project, new Blob([Buffer.alloc(a.size, 7)]), { id: a.id, name: a.name, signal: stop.signal });
  },
  download: async (c, a) => {
    const blob = await c.files.download(a.id);
    return { base64: Buffer.from(await blob.arrayBuffer()).toString("base64"), type: blob.type };
  },
  rename: (c, a) => c.files.rename(a.id, a.name),
  delete: async (c, a) => (await c.files.delete(a.id)) ?? null,
  limit: async (c, a) => {
    if ((await c.projects.setFilesLimit(a.project, a.bytes)).id !== a.project) throw new Error("another project");
    return (await c.projects.get(a.project)).fileUsage;
  },
  batch: async (c, a) => {
    const b = c.batch();
    for (const { op, ...args } of a.ops) ops[op](b, args);
    return (await b.submit()).length;
  },
};

for await (const line of createInterface({ input: process.stdin })) {
  const { url, token, op, ...args } = JSON.parse(line);
  let answer;
  try {
    answer = { ok: await ops[op](new PlaidClient(url, token), args) };
  } catch (e) {
    answer = { error: e.name, status: e.status ?? null, data: e.responseData ?? null, message: e.message };
  }
  process.stdout.write(JSON.stringify(answer) + "\n");
}
