// The conversions of the outside check (outside.mjs), run in a folder
// outside the repository where the packed package is installed. It imports
// only `@larc-iu/plaid-convert`, as a consumer does, and prints JSON: one
// line per output file (the conversion, the file's name, its SHA-256 and a
// zip's entries) and what the package's exports resolve to.
//
//   node outsideRun.mjs <inputs dir>
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as plaid from '@larc-iu/plaid-convert';

const INPUTS = process.argv[2];
const now = '2026-12-10T12:00:00.000Z';
const mint = () => plaid.sequentialIds(Date.parse(now));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const zipEntries = (bytes) => {
  const names = [];
  const b = Buffer.from(bytes);
  for (let i = b.indexOf('PK\u0001\u0002'); i !== -1; i = b.indexOf('PK\u0001\u0002', i + 4)) {
    const n = b.readUInt16LE(i + 28);
    names.push(b.subarray(i + 46, i + 46 + n).toString('utf8'));
  }
  return names;
};
const inputs = (from) =>
  readdirSync(join(INPUTS, from))
    .sort()
    .map((name) => ({ name, bytes: new Uint8Array(readFileSync(join(INPUTS, from, name))) }));

// The answers the inputs need (outside.mjs inputs writes them).
const ANSWERS = JSON.parse(readFileSync(join(INPUTS, 'answers.json'), 'utf8'));

const lines = [];
const outputs = {};
async function run(from, files) {
  const { choices, targets } = await plaid.describe(files, {
    from,
    choices: ANSWERS[from] ?? {},
    mint: mint(),
  });
  for (const to of targets) {
    const out = await plaid.convert(files, { from, to, choices, mint: mint(), now });
    outputs[`${from}>${to}`] = out.files;
    for (const f of out.files) {
      const entries = f.name.endsWith('.zip') ? zipEntries(f.bytes) : [];
      lines.push(`${from} > ${to}: ${f.name} ${sha(f.bytes)} [${entries.join(', ')}]`);
    }
    lines.push(`  warnings: ${JSON.stringify(out.warnings)}`);
    lines.push(`  losses: ${out.losses.targets.map((t) => t.sentence).join(' | ')}`);
  }
}

const formats = readdirSync(INPUTS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
for (const from of formats) await run(from, inputs(from));
// The archive the package writes, read back as an input.
await run('native', outputs['srt>plaid-igt-json']);

// What the package exports: the main entry and the browser's two worker
// files, and no server entry.
const exportsSeen = {};
for (const sub of ['', '/in-worker', '/worker', '/package.json', '/server']) {
  const spec = `@larc-iu/plaid-convert${sub}`;
  try {
    const url = import.meta.resolve(spec);
    exportsSeen[spec] = existsSync(fileURLToPath(url)) ? 'resolves' : 'resolves to no file';
  } catch (e) {
    exportsSeen[spec] = e.code ?? e.message;
  }
}

process.stdout.write(
  JSON.stringify({
    lines,
    lift: lines.some((l) => /\.lift[,\]]/.test(l)),
    exports: exportsSeen,
    names: Object.keys(plaid).sort(),
  }),
);
