// The generated index.d.ts, type-checked from a strict TypeScript consumer
// (typecheck/consumer.ts). The client is staged into a scratch directory as
// it ships (stage.mjs), so the check sees the declarations the package and
// the server's /client/ carry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { stage } from "../stage.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

const run = (args) => {
  try {
    execFileSync(process.execPath, [tsc, ...args], {
      cwd: root,
      encoding: "utf8",
    });
    return "";
  } catch (e) {
    return `${e.stdout || ""}${e.stderr || ""}` || e.message;
  }
};

test("a strict TypeScript consumer type-checks against the generated declarations", () => {
  const dir = mkdtempSync(join(tmpdir(), "plaid-client-types-"));
  try {
    stage(join(dir, "client"));
    writeFileSync(
      join(dir, "consumer.ts"),
      readFileSync(join(root, "typecheck", "consumer.ts"), "utf8").replace(
        '"./dts/index.js"',
        '"./client/src/index.js"',
      ),
    );
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "es2022",
          module: "nodenext",
          moduleResolution: "nodenext",
          lib: ["es2022", "dom"],
          skipLibCheck: false,
          types: [],
        },
        files: ["consumer.ts"],
      }),
    );
    assert.equal(run(["-p", join(dir, "tsconfig.json")]), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
