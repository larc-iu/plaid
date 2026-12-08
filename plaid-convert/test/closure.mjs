// What each of the converter's builds holds: every file it writes with its
// size raw and gzipped, and every module whose code reaches the output (a
// module the bundler loaded and then shook out entirely is left out), with
// the modules that import it. Nothing is written to disk.
//
//   node test/closure.mjs [node|browser]...   prints JSON, both builds by default
//
// closure.test.js runs it in a child process, as convert.test.js runs the
// build: inside the test runner the config's own import.meta.url reads
// differently.
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { build } = await import(`${ROOT}../plaid-igt/node_modules/vite/dist/node/index.js`);

async function closure(mode) {
  let graph = {};
  const result = await build({
    configFile: `${ROOT}vite.config.js`,
    mode: mode === 'browser' ? 'browser' : 'production',
    logLevel: 'error',
    build: { write: false },
    plugins: [
      {
        name: 'closure-graph',
        generateBundle() {
          for (const id of this.getModuleIds()) {
            const info = this.getModuleInfo(id);
            graph[id] = [...info.importers, ...info.dynamicImporters];
          }
        },
      },
    ],
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
  const rendered = new Set();
  const files = outputs.map((o) => {
    const code = o.type === 'chunk' ? o.code : o.source;
    if (o.type === 'chunk') {
      for (const [id, m] of Object.entries(o.modules)) if (m.renderedLength > 0) rendered.add(id);
    }
    return {
      name: o.fileName,
      bytes: Buffer.byteLength(code),
      gzip: gzipSync(Buffer.from(code)).length,
    };
  });
  const rel = (id) => id.replace(fileURLToPath(new URL('../..', import.meta.url)), '');
  const modules = Object.fromEntries(
    [...rendered]
      .sort()
      .map((id) => [rel(id), (graph[id] ?? []).filter((i) => rendered.has(i)).map(rel)]),
  );
  return { files, modules };
}

const modes = process.argv.slice(2);
const out = {};
for (const mode of modes.length ? modes : ['node', 'browser']) out[mode] = await closure(mode);
process.stdout.write(JSON.stringify(out));
