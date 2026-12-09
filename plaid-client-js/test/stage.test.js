// The staged client (stage.mjs) is what the jar's /client/ and the npm
// tarball carry. Each of its modules imports only modules beside it, so a
// page or a consumer that loads the entry loads the whole client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stage, strayImports } from "../stage.mjs";

test("the staged client imports nothing outside itself, and Node imports its entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "plaid-client-stage-test-"));
  try {
    const src = join(stage(dir), "src");
    assert.deepEqual(strayImports(src), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an import of a file not beside the module is named, static or dynamic", () => {
  const dir = mkdtempSync(join(tmpdir(), "plaid-client-stray-"));
  try {
    writeFileSync(join(dir, "a.js"), 'import { b } from "./b.js";\nexport * from "../../plaid-convert/src/client/ids.js";\n');
    writeFileSync(join(dir, "b.js"), "export const b = 1;\nconst n = 'c';\nawait import(`./${n}.js`);\nimport('./missing.js');\n");
    assert.deepEqual(strayImports(dir), [
      "a.js: ../../plaid-convert/src/client/ids.js",
      "b.js: `./${n}.js`",
      "b.js: ./missing.js",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
