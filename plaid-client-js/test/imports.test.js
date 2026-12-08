// `imports.ingest`: one keyed POST of the import, its layer and document
// keys re-cased like any body and its config and metadata left as written,
// and never queued on a batch. The server's side is plaid-core's
// imports-test. The twin of plaid-client-py's tests/test_imports.py.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaidClient } from "../src/index.js";
import { fakeClient } from "../src/testing.js";

const body = {
  project: {
    id: "p",
    name: "P",
    config: { igt: { documentMetadata: [{ name: "Speaker" }] } },
    textLayers: [{ id: "t", name: "Main Text", tokenLayers: [{ id: "k", overlapMode: "partitioning" }] }],
  },
  documents: [
    {
      id: "d",
      name: "D",
      freeName: true,
      metadata: { someKey: 1 },
      textLayers: [{ id: "t", text: { id: "x", body: "ab" }, tokenLayers: [{ id: "k", tokens: [] }] }],
    },
  ],
};

test("an import goes as one keyed request, its envelope re-cased and its config and metadata not", async () => {
  const client = fakeClient();
  const answer = await client.imports.ingest(body);
  assert.deepEqual(answer, { projectId: "p", documents: [{ id: "d", name: "D" }] });
  const [sent] = client.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.path, "/api/v1/imports");
  assert.deepEqual(sent.body.project.config, { igt: { documentMetadata: [{ name: "Speaker" }] } });
  assert.equal(sent.body.project["text-layers"][0]["token-layers"][0]["overlap-mode"], "partitioning");
  assert.equal(sent.body.documents[0]["free-name"], true);
  assert.deepEqual(sent.body.documents[0].metadata, { someKey: 1 });
});

test("an import is never queued on a batch", () => {
  const b = new PlaidClient("http://localhost:0", "dummy-token").batch();
  assert.rejects(() => b.imports.ingest(body), /cannot be used in a batch/);
  b.abort();
});

test("a cell's value and expected go as written, their keys never re-cased", async () => {
  const client = fakeClient();
  const cell = {
    namespace: "igt",
    key: "languages",
    value: { object: { tag: "x", iso639P3: "abc", glotto_code: "a" } },
    expected: { object: { name: "Kept", iso639P3: "" } },
  };
  await client.imports.ingest({
    project: { id: "p", setConfig: [cell], textLayers: [{ id: "t", tokenLayers: [{ id: "k", setConfig: [cell] }] }] },
  });
  const [sent] = client.requests;
  assert.deepEqual(sent.body.project["set-config"], [cell]);
  assert.deepEqual(sent.body.project["text-layers"][0]["token-layers"][0]["set-config"], [cell]);
});
