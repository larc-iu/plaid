#!/usr/bin/env node
// Convert language-data files with Plaid IGT's own importers and exporters,
// in plain Node, with no server:
//
//   node plaid-convert/bin/plaid-convert.mjs <from> <to> <file>... [--out <dir>] [--name <project>]
//       [--choices <file.json>]
//   node plaid-convert/bin/plaid-convert.mjs describe <from> <file>... [--choices <file.json>]
//
// `describe` prints what the import would ask, as JSON: save it, change a
// choice's "value", and give the file back with --choices.
//
// It runs the converter's Node build (dist/node/plaid-convert.mjs), which
// `npm run build` in plaid-convert makes (with plaid-igt installed).
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// PLAID_CONVERT_BUILD names another build, as the package's test does.
const BUILD =
  process.env.PLAID_CONVERT_BUILD ??
  fileURLToPath(new URL('../dist/node/plaid-convert.mjs', import.meta.url));

const usage = (formats) =>
  [
    'usage: plaid-convert <from> <to> <file>... [--out <dir>] [--name <project name>]',
    '                     [--choices <file.json>] [--lang en|fr] [--force]',
    '       plaid-convert describe <from> <file>... [--choices <file.json>] [--lang en|fr]',
    '',
    'describe prints the choices the import offers, each with the value it would use,',
    'as JSON. Change a "value" in that file and give it back with --choices.',
    '',
    'from: the input format, to: the output format. Input formats:',
    ...formats.filter((f) => f.direction !== 'out').map((f) => `  ${f.id.padEnd(16)}${f.label}`),
    'Output formats:',
    ...formats.filter((f) => f.direction !== 'in').map((f) => `  ${f.id.padEnd(16)}${f.label}`),
    '',
    'Give a recording beside an .eaf or a .fwbackup to carry it over. An existing',
    'output file is left as it is unless --force is given. Warnings are in English',
    'unless --lang fr asks for French.',
  ].join('\n');

if (!existsSync(BUILD)) {
  console.error('The converter is not built. Run `npm run build` in plaid-convert first.');
  process.exit(2);
}
const { convert, describe, listFormats, setMessageLanguage, MESSAGE_LANGUAGES } = await import(
  BUILD
);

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
const lang = opt('--lang') ?? 'en';
const choicesFile = opt('--choices');
if (choicesFile === undefined || choicesFile?.startsWith('--')) {
  fail('--choices wants a file: a JSON file that `describe` printed, or its choices alone');
}
const describing = args[0] === 'describe';
if (describing) args.shift();
const [from, ...rest] = args;
const to = describing ? null : rest.shift();
const paths = rest;
if (!from || (!describing && !to) || !paths.length || args.includes('--help')) {
  console.error(usage(listFormats()));
  process.exit(from === '--help' ? 0 : 2);
}

const formats = listFormats();
const known = (id, dir) => formats.some((f) => f.id === id && f.direction !== dir);
if (!known(from, 'out')) fail(`unknown input format "${from}" (see plaid-convert --help)`);
if (!describing && !known(to, 'in')) {
  fail(`unknown output format "${to}" (see plaid-convert --help)`);
}
for (const p of [...paths, ...(choicesFile ? [choicesFile] : [])]) {
  if (!existsSync(p)) fail(`no such file: ${p}`);
}
// The language first, so that what `describe` prints is in it too.
if (!MESSAGE_LANGUAGES.includes(lang)) {
  fail(`unknown language "${lang}", use one of ${MESSAGE_LANGUAGES.join(', ')}`);
}
await setMessageLanguage(lang);

// The choices: a file `describe` printed (its "choices"), or the choices
// alone. --name names the project over either.
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
let choices = {};
if (choicesFile) {
  let read;
  try {
    read = JSON.parse(await readFile(choicesFile, 'utf8'));
  } catch (e) {
    fail(`${choicesFile} is not JSON: ${e.message}`);
  }
  choices = isObject(read) && Object.hasOwn(read, 'choices') ? read.choices : read;
  if (!isObject(choices)) {
    fail(
      `${choicesFile} holds no choices: give a file \`describe\` printed, or an object of choices by name`,
    );
  }
}
if (name !== null) choices = { ...choices, name: { value: name } };
// Named after the first file unless the choices or --name name it: the
// command line's own default, where a screen suggests its own. It is laid
// over the choices before `describe` as before a conversion, so what
// `describe` prints given back changes nothing.
if (!Object.hasOwn(choices, 'name')) {
  choices = { ...choices, name: { value: basename(paths[0]).replace(/\.[^.]+$/, '') } };
}

const files = await Promise.all(
  paths.map(async (p) => ({ name: basename(p), bytes: new Uint8Array(await readFile(p)) })),
);
if (describing) {
  try {
    console.log(JSON.stringify(await describe(files, { from, choices }), null, 2));
  } catch (e) {
    fail(e.message);
  }
  process.exit(0);
}
const started = performance.now();
let result;
try {
  result = await convert(files, { from, to, choices });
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
