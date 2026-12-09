// The client as it ships, in a folder of its own: `node stage.mjs <dir>`.
//
// Ten of the client's helpers live in plaid-convert/src/client, and src/
// holds one-line re-exports of them. A copy of src/ alone would ship imports
// of files that are not in it, so the jar's /client/ and the npm tarball are
// made from this folder instead: src/*.js with each helper copied over its
// re-export, the declarations tsc writes beside each module, and the
// package's package.json and README. It then checks that every import of a
// staged module names a module beside it, and that Node imports the entry.
// `bb build` stages the jar's client and the tarball with it, and
// `npm run types` (`--declarations`) and the type test take their
// declarations from it.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HELPERS = join(HERE, "../plaid-convert/src/client");

const modules = (dir) =>
  readdirSync(dir).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js"));

/** Every module specifier a source names, static or dynamic. */
const specifiers = (code) =>
  [
    ...code.matchAll(
      /(?:^|\n)\s*(?:import|export)\s[^;'"`]*?\sfrom\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|import\(\s*([^)]*?)\s*\)/g,
    ),
  ].map((m) => m[1] ?? m[2] ?? (/^["']([^"'`]+)["']$/.exec(m[3])?.[1] ?? m[3]));

/** What in the staged folder imports something not in it. */
export function strayImports(src) {
  const here = new Set(modules(src));
  const out = [];
  for (const f of modules(src)) {
    for (const s of specifiers(readFileSync(join(src, f), "utf8"))) {
      const name = /^\.\/([\w.-]+\.js)$/.exec(s)?.[1];
      if (!name || !here.has(name)) out.push(`${f}: ${s}`);
    }
  }
  return out;
}

export function stage(dir) {
  const out = resolve(dir);
  const src = join(out, "src");
  mkdirSync(src, { recursive: true });
  for (const f of modules(join(HERE, "src"))) copyFileSync(join(HERE, "src", f), join(src, f));
  for (const f of modules(HELPERS)) {
    if (!existsSync(join(src, f))) throw new Error(`${f} has no re-export in plaid-client-js/src`);
    copyFileSync(join(HELPERS, f), join(src, f));
  }
  const pkg = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));
  // The staged folder is packed as it is: nothing is left to run at pack time.
  delete pkg.scripts;
  writeFileSync(join(out, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  copyFileSync(join(HERE, "README.md"), join(out, "README.md"));

  const stray = strayImports(src);
  if (stray.length) throw new Error(`the staged client imports outside itself:\n${stray.join("\n")}`);

  // The declarations, one beside each module, with the client's own options.
  const { compilerOptions } = JSON.parse(readFileSync(join(HERE, "tsconfig.json"), "utf8"));
  writeFileSync(
    join(out, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["src/*.js"] }, null, 2),
  );
  const tsc = createRequire(join(HERE, "package.json")).resolve("typescript/bin/tsc");
  execFileSync(process.execPath, [tsc, "-p", join(out, "tsconfig.json")], { stdio: "inherit" });

  // Node imports the entry, as a consumer's `import '@larc-iu/plaid-client'` does.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(pathToFileURL(join(src, "index.js")).href)});` +
        `if (typeof m.PlaidClient !== "function") throw new Error("no PlaidClient");`,
    ],
    { stdio: "inherit" },
  );
  return out;
}

/** `npm run types`: the staged declarations, written beside src/'s modules. */
function declarations() {
  const dir = mkdtempSync(join(tmpdir(), "plaid-client-stage-"));
  try {
    const src = join(stage(dir), "src");
    for (const f of readdirSync(src).filter((n) => n.endsWith(".d.ts"))) {
      copyFileSync(join(src, f), join(HERE, "src", f));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (dir === "--declarations") {
    declarations();
  } else if (dir) {
    console.log(`staged the client in ${stage(dir)}`);
  } else {
    console.error("usage: node stage.mjs <dir> | --declarations");
    process.exit(2);
  }
}
