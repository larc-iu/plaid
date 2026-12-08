#!/usr/bin/env node
// Convert language-data files with Plaid IGT's own importers and exporters,
// in plain Node, with no server:
//
//   node plaid-convert/bin/plaid-convert.mjs <from> <to> <file>... [--out <dir>] [--name <project>]
//
// It runs the converter's Node build (dist/plaid-convert.mjs), which
// `npm run build` in plaid-convert makes (with plaid-igt installed).
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// PLAID_CONVERT_BUILD names another build, as the package's test does.
const BUILD =
  process.env.PLAID_CONVERT_BUILD ??
  fileURLToPath(new URL('../dist/plaid-convert.mjs', import.meta.url));

const usage = (formats) =>
  [
    'usage: plaid-convert <from> <to> <file>... [--out <dir>] [--name <project name>] [--force]',
    '',
    'from: the input format, to: the output format. Input formats:',
    ...formats.filter((f) => f.direction !== 'out').map((f) => `  ${f.id.padEnd(16)}${f.label}`),
    'Output formats:',
    ...formats.filter((f) => f.direction !== 'in').map((f) => `  ${f.id.padEnd(16)}${f.label}`),
    '',
    'Give a recording beside an .eaf or a .fwbackup to carry it over. An existing',
    'output file is left as it is unless --force is given.',
  ].join('\n');

if (!existsSync(BUILD)) {
  console.error('The converter is not built. Run `npm run build` in plaid-convert first.');
  process.exit(2);
}
const { convert, listFormats } = await import(BUILD);

const args = process.argv.slice(2);
const opt = (flag) => {
  const i = args.indexOf(flag);
  if (i === -1) return null;
  const [, value] = args.splice(i, 2);
  return value;
};
const fail = (message) => {
  console.error(`plaid-convert: ${message}`);
  process.exit(1);
};
const force = args.includes('--force');
if (force) args.splice(args.indexOf('--force'), 1);
const out = opt('--out') ?? '.';
const name = opt('--name');
const [from, to, ...paths] = args;
if (!from || !to || !paths.length || args.includes('--help')) {
  console.error(usage(listFormats()));
  process.exit(from === '--help' ? 0 : 2);
}

const formats = listFormats();
const known = (id, dir) => formats.some((f) => f.id === id && f.direction !== dir);
if (!known(from, 'out')) fail(`unknown input format "${from}" (see plaid-convert --help)`);
if (!known(to, 'in')) fail(`unknown output format "${to}" (see plaid-convert --help)`);
for (const p of paths) if (!existsSync(p)) fail(`no such file: ${p}`);

const files = await Promise.all(
  paths.map(async (p) => ({ name: basename(p), bytes: new Uint8Array(await readFile(p)) })),
);
const started = performance.now();
let result;
try {
  result = await convert(files, {
    from,
    to,
    name: name ?? basename(paths[0]).replace(/\.[^.]+$/, ''),
  });
} catch (e) {
  fail(e.message);
}
await mkdir(out, { recursive: true });
for (const f of result.files) {
  if (existsSync(join(out, f.name)) && !force) {
    fail(`${join(out, f.name)} exists. Give --force to replace it.`);
  }
}
for (const f of result.files) {
  await writeFile(join(out, f.name), f.bytes);
  console.log(join(out, f.name));
}
for (const w of result.warnings) console.error(`warning: ${w}`);
for (const n of result.notes) console.error(`note: ${n}`);
console.error(`converted in ${((performance.now() - started) / 1000).toFixed(1)} s`);
