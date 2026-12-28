// The files bundle: the files a project holds. What the plain methods send is
// in fixtures/requests.json. Here: the upload's form, its progress and its
// stop, what an upload with a lost answer or a taken id answers, the bytes of
// a download, and the refusal of a recording's delete. The twin of
// plaid-client-py's tests/test_files.py.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaidClient } from "../src/index.js";
import { uuidv7 } from "../src/ids.js";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const row = (id, more = {}) => ({
  id,
  project: "p1",
  name: "guide.pdf",
  type: "application/pdf",
  size: 3,
  sha256: "ab",
  "created-by": "u@x.org",
  "created-at": "2027-01-01T00:00:00Z",
  ...more,
});

/** Run `fn` with fetch answered by `answers` in turn (a function is called
 * with the request). Resolves to the requests sent. */
async function served(answers, fn) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const request = { method: init.method, url: String(url), headers: init.headers, body: init.body };
    sent.push(request);
    const answer = answers[sent.length - 1];
    if (!answer) throw new Error(`nothing answers ${request.method} ${request.url}`);
    return typeof answer === "function" ? answer(request, init) : answer;
  };
  try {
    await fn(new PlaidClient("http://x", "tok"));
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent;
}

const lost = () => {
  throw new TypeError("Failed to fetch");
};
const pdf = () => new File(["abc"], "guide.pdf", { type: "application/pdf" });

test("an upload sends the id and the file as one form, and answers the file", async () => {
  const id = uuidv7();
  const [sent] = await served([json(201, row(id))], async (c) => {
    const made = await c.files.create("p1", pdf(), { id }, "adding the guide");
    assert.equal(made.id, id);
    assert.equal(made.createdBy, "u@x.org");
  });
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "http://x/api/v1/projects/p1/files?audit-message=adding%20the%20guide");
  assert.equal("Content-Type" in sent.headers, false);
  assert.equal("Idempotency-Key" in sent.headers, false);
  assert.equal(sent.body.get("id"), id);
  assert.equal(sent.body.get("file").name, "guide.pdf");
  assert.equal(await sent.body.get("file").text(), "abc");
});

test("an upload with no id given mints one", async () => {
  const [sent] = await served([json(201, row("f1"))], (c) => c.files.create("p1", pdf()));
  assert.match(sent.body.get("id"), /^[0-9a-f]{8}-[0-9a-f]{4}-7/);
});

test("`name` stands in for the file's own, and a Blob needs it", async () => {
  const sent = await served([json(201, row("f1")), json(201, row("f1"))], async (c) => {
    await c.files.create("p1", pdf(), { name: "other.pdf" });
    await c.files.create("p1", new Blob(["abc"]), { name: "notes.txt" });
    await assert.rejects(c.files.create("p1", new Blob(["abc"])), TypeError);
  });
  assert.deepEqual(sent.map((s) => s.body.get("file").name), ["other.pdf", "notes.txt"]);
});

test("a name goes as the server keeps it: composed, no folder, no control character", async () => {
  const names = ["cafe" + String.fromCharCode(0x301) + ".txt", "a/b/c.txt", "a" + String.fromCharCode(92) + "d.txt", "e" + String.fromCharCode(9) + "f.txt"];
  const sent = await served(names.map(() => json(201, row("f1"))), async (c) => {
    for (const name of names) await c.files.create("p1", new Blob(["abc"]), { name });
  });
  assert.deepEqual(
    sent.map((s) => s.body.get("file").name),
    ["caf" + String.fromCharCode(0xe9) + ".txt", "c.txt", "d.txt", "e_f.txt"],
  );
});

test("an upload whose answer was lost answers the file that landed, sent once", async () => {
  for (const answer of [lost, () => json(504, { error: "Gateway" })]) {
    const id = uuidv7();
    const sent = await served([answer, json(200, row(id))], async (c) => {
      assert.equal((await c.files.create("p1", pdf(), { id })).id, id);
    });
    assert.deepEqual(sent.map((s) => `${s.method} ${s.url}`), [
      "POST http://x/api/v1/projects/p1/files",
      `GET http://x/api/v1/files/${id}`,
    ]);
  }
});

test("an upload whose answer was lost and that did not land keeps its own error", async () => {
  const sent = await served([lost, json(404, { error: "Not found" })], (c) =>
    assert.rejects(c.files.create("p1", pdf()), (e) => e.status === 0));
  assert.equal(sent.length, 2);
});

test("an upload sent again under an id that landed answers that file", async () => {
  const id = uuidv7();
  const taken = json(409, { error: "id-taken", id, deleted: false });
  await served([taken, json(200, row(id))], async (c) => {
    assert.equal((await c.files.create("p1", pdf(), { id })).id, id);
  });
});

test("a double quote in a name is the same name however the form carried it", async () => {
  const id = uuidv7();
  const taken = json(409, { error: "id-taken", id, deleted: false });
  await served([taken, json(200, row(id, { name: "a %22b%22.pdf" }))], async (c) => {
    assert.equal((await c.files.create("p1", pdf(), { id, name: 'a "b".pdf' })).id, id);
  });
});

test("a taken id that is another file's, or a deleted one's, is refused", async () => {
  const id = uuidv7();
  const taken = (deleted) => json(409, { error: "id-taken", id, deleted });
  const refused = (c) =>
    assert.rejects(c.files.create("p1", pdf(), { id }), (e) => e.status === 409);
  await served([taken(false), json(200, row(id, { size: 4 }))], refused);
  await served([taken(false), json(200, row(id, { name: "other.pdf" }))], refused);
  assert.equal((await served([taken(true)], refused)).length, 1);
});

test("a refused upload is not looked up", async () => {
  const sent = await served([json(413, { error: "File too large", "max-bytes": 2 })], (c) =>
    assert.rejects(
      c.files.create("p1", pdf()),
      (e) => e.status === 413 && e.responseData["max-bytes"] === 2,
    ));
  assert.equal(sent.length, 1);
});

test("an upload the project has no room for says how much is used, and is not sent again", async () => {
  const full = { error: "Over", "project-full": true, "project-max-bytes": 10, "project-used-bytes": 9, size: 3 };
  const sent = await served([json(413, full)], (c) =>
    assert.rejects(c.files.create("p1", pdf()), (e) => {
      assert.equal(e.status, 413);
      assert.deepEqual(e.responseData, full);
      return true;
    }));
  assert.equal(sent.length, 1);
});

test("aborting `signal` stops the upload and nothing more is sent", async () => {
  const abort = new AbortController();
  const hung = (_request, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
      abort.abort();
    });
  const sent = await served([hung], (c) =>
    assert.rejects(
      c.files.create("p1", pdf(), { signal: abort.signal }),
      (e) => e.name === "AbortError",
    ));
  assert.equal(sent.length, 1);
});

test("aborting while a lost upload is looked up rejects with the abort", async () => {
  const abort = new AbortController();
  const hung = (_request, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
      abort.abort();
    });
  await served([lost, hung], (c) =>
    assert.rejects(
      c.files.create("p1", pdf(), { signal: abort.signal }),
      (e) => e.name === "AbortError",
    ));
});

test("an upload with onProgress goes by XMLHttpRequest and reports the bytes", async () => {
  const realXhr = globalThis.XMLHttpRequest;
  let sent = null;
  globalThis.XMLHttpRequest = class {
    upload = {};
    open(method, url) {
      sent = { method, url };
    }
    setRequestHeader() {}
    getAllResponseHeaders() {
      return "content-type: application/json\r\n";
    }
    send() {
      this.upload.onprogress({ loaded: 5, total: 10, lengthComputable: true });
      this.status = 201;
      this.statusText = "Created";
      this.response = new TextEncoder().encode(JSON.stringify(row("f1"))).buffer;
      this.onload();
    }
  };
  const heard = [];
  try {
    const made = await new PlaidClient("http://x", "tok").files.create("p1", pdf(), {
      onProgress: (p) => heard.push(p),
    });
    assert.equal(made.id, "f1");
  } finally {
    globalThis.XMLHttpRequest = realXhr;
  }
  assert.deepEqual(sent, { method: "POST", url: "http://x/api/v1/projects/p1/files" });
  assert.deepEqual(heard, [{ loaded: 5, total: 10 }]);
});

test("list follows the pages", async () => {
  const pages = [
    json(200, { entries: [row("f1")], "next-cursor": "k" }),
    json(200, {
      entries: [row("f2", { document: { id: "d1", name: "Story" }, duration: 1.5 })],
      "next-cursor": null,
    }),
  ];
  const sent = await served(pages, async (c) => {
    const files = await c.files.list("p1");
    assert.deepEqual(files.map((f) => f.id), ["f1", "f2"]);
    assert.equal("document" in files[0], false);
    assert.deepEqual(files[1].document, { id: "d1", name: "Story" });
    assert.equal(files[1].duration, 1.5);
  });
  assert.equal(new URL(sent[1].url).searchParams.get("cursor"), "k");
});

test("download answers a Blob of the bytes, typed as served, and says how far in it is", async () => {
  const body = new Response("abcdef", {
    headers: { "content-type": "application/pdf", "content-length": "6" },
  });
  const heard = [];
  const [sent] = await served([body], async (c) => {
    const blob = await c.files.download("f1", { onProgress: (p) => heard.push(p) });
    assert.ok(blob instanceof Blob);
    assert.equal(blob.type, "application/pdf");
    assert.equal(await blob.text(), "abcdef");
  });
  assert.equal(sent.url, "http://x/api/v1/files/f1/content");
  assert.deepEqual(heard.at(-1), { loaded: 6, total: 6 });
});

test("the delete of a recording is refused with the document that uses it", async () => {
  const refusal = json(409, { "in-use": true, document: { id: "d1", name: "Story" } });
  await served([refusal], (c) =>
    assert.rejects(c.files.delete("f1"), (e) => {
      assert.equal(e.status, 409);
      assert.equal(e.responseData["in-use"], true);
      assert.deepEqual(e.responseData.document, { id: "d1", name: "Story" });
      return true;
    }));
});

test("rename and delete queue on a batch, an upload is refused, a read goes out", async () => {
  const sent = await served([json(200, row("f1"))], async (c) => {
    const batch = c.batch();
    await batch.files.rename("f1", "new.pdf");
    await batch.files.delete("f2");
    await assert.rejects(batch.files.create("p1", pdf()), /cannot be used in a batch/);
    await batch.files.get("f1");
    assert.deepEqual(
      batch.operations.map((o) => `${o.method} ${o.path}`),
      ["PATCH /api/v1/files/f1", "DELETE /api/v1/files/f2"],
    );
    batch.abort();
  });
  assert.deepEqual(sent.map((s) => s.method), ["GET"]);
});
