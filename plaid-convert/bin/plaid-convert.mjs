#!/usr/bin/env node
// Convert language-data files with Plaid IGT's own importers and exporters,
// in plain Node, with no server:
//
//   node plaid-convert/bin/plaid-convert.mjs <from> <to> <file>... [--out <dir>] [--name <project>]
//       [--choices <file.json>]
//   node plaid-convert/bin/plaid-convert.mjs describe <from> <file>... [--choices <file.json>]
//   node plaid-convert/bin/plaid-convert.mjs losses <from> <file>... [--choices <file.json>] [--json]
//
// `describe` prints what the import would ask, as JSON: save it, change a
// choice's "value", and give the file back with --choices. A conversion
// prints its loss report after the files it wrote, and `losses` prints the
// report for every output format without converting. --json prints either
// as JSON instead.
//
// It runs the converter's Node build (dist/node/plaid-convert.mjs), which
// `npm run build` in plaid-convert makes (with plaid-igt installed).
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// PLAID_CONVERT_BUILD names another build, as the package's test does.
const BUILD =
  process.env.PLAID_CONVERT_BUILD ??
  fileURLToPath(new URL('../dist/node/plaid-convert.mjs', import.meta.url));

const usage = (formats) =>
  [
    'usage: plaid-convert <from> <to> <file>... [--out <dir>] [--name <project name>]',
    '                     [--choices <file.json>] [--force]',
    '       plaid-convert describe <from> <file>... [--choices <file.json>]',
    '       plaid-convert losses <from> <file>... [--choices <file.json>] [--json]',
    '',
    'describe prints the choices the import offers, each with the value it would use,',
    'as JSON. Change a "value" in that file and give it back with --choices.',
    'Nothing in an ELAN file or a TextGrid says which tier holds the sentences: each',
    'such tier is null in "roles" until answered, and a conversion refuses, naming',
    'each tier still to choose, until it is. There is no default.',
    'losses prints what each output format has no place for, and what the input',
    "format's reader left out, without converting. A conversion prints the same",
    'for its output format. --json prints the report (and the files written) as JSON.',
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
// Imported by URL: a Windows path (C:\...) is not one import() takes.
const { convert, describe, listFormats, losses } = await import(pathToFileURL(BUILD).href);

const args = process.argv.slice(2);
const fail = (message) => {
  console.error(`plaid-convert: ${message}`);
  process.exit(1);
};
// An option's value, null where the option is not given. One given with no
// value is refused with `wants`.
const opt = (flag, wants) => {
  const i = args.indexOf(flag);
  if (i === -1) return null;
  const [, value] = args.splice(i, 2);
  if (value === undefined || value.startsWith('--')) fail(`${flag} wants ${wants}`);
  return value;
};
const flag = (name) => {
  const on = args.includes(name);
  if (on) args.splice(args.indexOf(name), 1);
  return on;
};
const force = flag('--force');
const json = flag('--json');
const out = opt('--out', 'a folder') ?? '.';
const name = opt('--name', 'a project name');
const choicesFile = opt(
  '--choices',
  'a file: a JSON file that `describe` printed, or its choices alone',
);
const command = ['describe', 'losses'].includes(args[0]) ? args.shift() : 'convert';
const describing = command !== 'convert';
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
const unknownOption = paths.find((p) => p.startsWith('--'));
if (unknownOption) fail(`unknown option ${unknownOption} (see plaid-convert --help)`);
for (const p of [...paths, ...(choicesFile ? [choicesFile] : [])]) {
  if (!existsSync(p)) fail(`no such file: ${p}`);
}
// The choices: a file `describe` printed (its "choices"), or the choices
// alone. --name names the project over either.
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
let choices = {};
if (choicesFile) {
  let read;
  try {
    // As saved anywhere: UTF-16 with its byte order mark, as Windows
    // PowerShell 5.1 writes `>`, or UTF-8 with or without one.
    const bytes = await readFile(choicesFile);
    const encoding =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : 'utf-8';
    read = JSON.parse(new TextDecoder(encoding).decode(bytes));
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
// `describe` prints given back changes nothing. A Plaid IGT archive keeps
// the name of the project it holds.
if (!Object.hasOwn(choices, 'name') && from !== 'native') {
  choices = { ...choices, name: { value: basename(paths[0]).replace(/\.[^.]+$/, '') } };
}

// Text on stdout, waited for: through a pipe a long text is still being
// written when the next line exits.
const print = (text) => new Promise((done) => process.stdout.write(`${text}\n`, done));

const files = await Promise.all(
  paths.map(async (p) => ({ name: basename(p), bytes: new Uint8Array(await readFile(p)) })),
);
if (command === 'describe') {
  try {
    const described = await describe(files, { from, choices });
    await print(JSON.stringify(described, null, 2));
  } catch (e) {
    fail(e.message);
  }
  process.exit(0);
}

const LABELS = Object.fromEntries(formats.map((f) => [f.id, f.label]));

/**
 * A loss report as lines: what the input format's reader left out, then per
 * target its sentence (the largest losses first, then the counts), and each
 * loss and partial loss by group, largest first, with where to look.
 */
function reportLines(report) {
  const lines = [];
  const row = (count, sentence, id) => `    ${String(count).padStart(9)}  ${sentence}  [${id}]`;
  const where = (f) =>
    f.documents
      ? `               in document${f.inDocuments === 1 ? '' : 's'} ${f.documents.map((d) => d.name).join(', ')}${f.inDocuments > f.documents.length ? ` and ${f.inDocuments - f.documents.length} more` : ''}`
      : null;
  const unread = report.notRead.filter((r) => r.kind === 'unread');
  const messages = report.notRead.filter((r) => r.kind === 'message');
  if (unread.length) {
    lines.push('Not read from the input:');
    for (const r of unread) lines.push(row(r.count, r.sentence, r.id));
    lines.push('');
  }
  for (const m of messages) lines.push(`${m.sentence} (see the warnings)`, '');
  for (const target of report.targets) {
    lines.push(`${LABELS[target.to]}: ${target.sentence}`);
    if (target.leftOut) lines.push(`  ${target.leftOut.sentence}`);
    for (const g of target.groups) {
      lines.push(`  ${g.sentence}`);
      for (const f of target.lost.filter((x) => x.group === g.id)) {
        lines.push(row(f.count, f.sentence, f.id));
        if (where(f)) lines.push(where(f));
      }
    }
    for (const f of target.dropped) {
      lines.push(row(f.kept == null ? f.count : f.count - f.kept, f.sentence, f.id));
      if (where(f)) lines.push(where(f));
    }
    lines.push('');
  }
  lines.push(report.scope);
  return lines;
}

if (command === 'losses') {
  let report;
  try {
    report = await losses(files, { from, choices });
  } catch (e) {
    fail(e.message);
  }
  if (json) await print(JSON.stringify(report, null, 2));
  else {
    await print(reportLines(report).join('\n'));
    for (const w of report.warnings) console.error(`warning: ${w}`);
    for (const n of report.notes) console.error(`note: ${n}`);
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
try {
  await mkdir(out, { recursive: true });
} catch (e) {
  fail(`--out ${out}: ${['EEXIST', 'ENOTDIR'].includes(e.code) ? 'not a folder' : e.message}`);
}
for (const f of result.files) {
  if (existsSync(join(out, f.name)) && !force) {
    fail(`${join(out, f.name)} exists. Give --force to replace it, or another folder with --out.`);
  }
}
for (const f of result.files) {
  await writeFile(join(out, f.name), f.bytes);
  if (!json) console.log(join(out, f.name));
}
if (json) {
  const { warnings, notes, losses: report } = result;
  const written = result.files.map((f) => join(out, f.name));
  console.log(JSON.stringify({ files: written, warnings, notes, losses: report }, null, 2));
} else {
  for (const w of result.warnings) console.error(`warning: ${w}`);
  for (const n of result.notes) console.error(`note: ${n}`);
  console.error('');
  for (const line of reportLines(result.losses)) console.error(line);
}
console.error(`converted in ${((performance.now() - started) / 1000).toFixed(1)} s`);
