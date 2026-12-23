// What a failed answer that is not JSON says. A proxy in front of the server
// answers in its own words: a page of HTML, plain text or nothing
// (clients-parity-r2#1).
import { test } from "node:test";
import assert from "node:assert/strict";

import { PlaidClient } from "../src/index.js";

const HTML = "<html><head><title>413 Request Entity Too Large</title></head></html>";

const failWith = async (body, init) => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(body, init);
  try {
    const client = new PlaidClient("http://x", "tok", { retryDelaysMs: [] });
    await client.documents.update("d1", "name");
  } catch (e) {
    return e;
  } finally {
    globalThis.fetch = real;
  }
  throw new Error("the request did not fail");
};

for (const [what, body, init, said] of [
  ["a page of HTML gives the status text", HTML, { status: 413, statusText: "Request Entity Too Large" }, "Request Entity Too Large"],
  ["plain text is said as it is", "Slow down.", { status: 429 }, "Slow down."],
  ["an empty body says it could not be read", "", { status: 401 }, "Unable to read error response"],
  ["JSON says its error", '{"error": "Too big"}', { status: 413 }, "Too big"],
]) {
  test(what, async () => {
    const e = await failWith(body, init);
    assert.equal(e.status, init.status);
    assert.equal(e.message.replace(/ at http.*$/, ""), `HTTP ${init.status} ${said}`);
  });
}
