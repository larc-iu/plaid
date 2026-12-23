// The outside world's validators, for whatever a run has exported.
//
//   .eaf        xmllint against the EAF 2.8 schema
//   .flextext   xmllint against FieldWorks' FlexInterlinear.xsd
//   .lift       xmllint against the LIFT 0.13 RelaxNG
//   CLDF        pycldf validate, over the unpacked dataset
//   LaTeX book  compiled with LuaLaTeX (latexmk), over the unpacked bundle
//   .json       parsed
//
// The schemas are unmodified third-party copies in ./schemas (sources and
// licenses in its README). PLAID_SCHEMA_DIR names another directory. A
// validator whose schema or program is missing is reported as skipped, never
// as a pass, and as a failure when PLAID_VALIDATORS_REQUIRED is set, which the
// nightly gate does so a check it counts on cannot quietly stop running.
// pycldf comes from the base Python environment, ~/.mambaforge or ~/.miniforge3
// (PLAID_PYTHON names another interpreter).
//
// LuaLaTeX comes from a TeX Live, found on PATH or in PLAID_TEX_BIN (a
// directory). A TeX Live is a large install, so a missing one is a skip even
// under PLAID_VALIDATORS_REQUIRED, and a failure only under
// PLAID_LATEX_REQUIRED, which the nightly sets after installing one.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import { srtFaults, textGridFaults, vttFaults } from './timedText.mjs';

const run = promisify(execFile);

const SCHEMA_DIR =
  process.env.PLAID_SCHEMA_DIR || join(dirname(fileURLToPath(import.meta.url)), 'schemas');
const MISSING = process.env.PLAID_VALIDATORS_REQUIRED ? 'fail' : 'skip';
const PYTHON =
  process.env.PLAID_PYTHON ||
  [
    `${process.env.HOME}/.mambaforge/bin/python3`,
    `${process.env.HOME}/.miniforge3/bin/python3`,
  ].find((path) => existsSync(path)) ||
  'python3';

const schemaPath = (name) => {
  const path = join(SCHEMA_DIR, name);
  return existsSync(path) ? path : null;
};

/** Run a program and return { ok, output }, with a missing program reported as such. */
async function tool(program, args) {
  try {
    const { stdout, stderr } = await run(program, args, { maxBuffer: 64 * 1024 * 1024 });
    return { ok: true, output: `${stdout}${stderr}`.trim() };
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: `${program} is not installed` };
    return { ok: false, output: `${err.stdout || ''}${err.stderr || err.message}`.trim() };
  }
}

/** Every file of an export, unzipped when it is a zip, as { path, bytes }. */
function filesOf(bytes, filename) {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) return [{ path: filename, bytes }];
  return Object.entries(unzipSync(bytes))
    .filter(([path]) => !path.endsWith('/'))
    .map(([path, data]) => ({ path, bytes: data }));
}

/**
 * The text formats checked here, by their own rules: the timed ones, which no
 * installed program validates (./timedText.mjs), and plain text, whose one
 * rule is that it is UTF-8.
 */
const TEXT_CHECKS = {
  textgrid: textGridFaults,
  srt: srtFaults,
  vtt: vttFaults,
  txt: () => [],
};

function validateText(at, extension, bytes) {
  let faults;
  try {
    faults = TEXT_CHECKS[extension](new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    faults = ['is not UTF-8'];
  }
  return faults.length
    ? { label: at, state: 'fail', detail: clip(faults.join('\n')) }
    : { label: at, state: 'ok', detail: '' };
}

/** The schema for one file, or null when none checks it. */
const validatorFor = (path) => {
  if (/\.eaf$/i.test(path)) return { name: 'EAF 2.8', schema: 'EAFv2.8.xsd', flag: '--schema' };
  if (/\.flextext$/i.test(path)) {
    return { name: 'FlexInterlinear', schema: 'FlexInterlinear.xsd', flag: '--schema' };
  }
  if (/\.lift$/i.test(path)) {
    return { name: 'LIFT 0.13', schema: 'lift-0.13.rng', flag: '--relaxng' };
  }
  return null;
};

const clip = (output) => output.split('\n').slice(0, 8).join('\n        ');

/**
 * Validate one export. `dir` is scratch space the files are written into. An
 * export none of whose files has a check is a failure: a new format needs one
 * here before the gate can say anything about it.
 *
 * @returns {Promise<Array<{label, state: 'ok'|'fail'|'skip', detail}>>}
 */
export async function validateExport(dir, label, format, exported) {
  const out = [];
  const files = filesOf(exported.bytes, exported.filename);
  const scratch = join(dir, label.replace(/[^a-z0-9]+/gi, '-'));
  await mkdir(scratch, { recursive: true });
  if (format === 'cldf') out.push(await validateCldf(scratch, label, files));
  if (format === 'latex') {
    out.push(await validateLatex(scratch, label, files));
    return out.filter(Boolean);
  }
  for (const file of files) {
    const one = await validateFile(scratch, label, file);
    if (one) out.push(one);
  }
  if (!out.length) out.push({ label, state: 'fail', detail: `nothing here checks ${format}` });
  return out;
}

async function validateFile(dir, label, file) {
  const path = join(dir, file.path.replace(/\//g, '_'));
  await writeFile(path, file.bytes);
  if (/\.json$/i.test(file.path)) {
    try {
      JSON.parse(new TextDecoder().decode(file.bytes));
      return { label: `${label} ${file.path}`, state: 'ok', detail: 'parses as JSON' };
    } catch (err) {
      return { label: `${label} ${file.path}`, state: 'fail', detail: err.message };
    }
  }
  const extension = file.path.split('.').pop().toLowerCase();
  if (TEXT_CHECKS[extension]) return validateText(`${label} ${file.path}`, extension, file.bytes);
  const v = validatorFor(file.path);
  if (!v) return null;
  const schema = schemaPath(v.schema);
  if (!schema) {
    return {
      label: `${label} ${file.path}`,
      state: MISSING,
      detail: `${v.schema} is not in ${SCHEMA_DIR}`,
    };
  }
  const result = await tool('xmllint', ['--noout', v.flag, schema, path]);
  const at = `${label} ${file.path} (${v.name})`;
  if (result.missing) return { label: at, state: MISSING, detail: result.missing };
  if (!result.ok) return { label: at, state: 'fail', detail: clip(result.output) };
  if (/\.flextext$/i.test(file.path)) {
    const faults = flextextMarkerFaults(new TextDecoder().decode(file.bytes));
    if (faults.length) return { label: at, state: 'fail', detail: clip(faults.join('\n')) };
  }
  return { label: at, state: 'ok', detail: '' };
}

/**
 * What the schema cannot see in a .flextext's morphs (REV-CLITIC CL-10): a
 * boundary written twice (a txt ending in "=" before one starting with it),
 * and a linked morph whose txt and cf disagree about a leading "=", which
 * FLEx then matches to no allomorph.
 */
function flextextMarkerFaults(xml) {
  const faults = [];
  const itemOf = (block, type) =>
    new RegExp(`<item type="${type}"[^>]*>([^<]*)</item>`).exec(block)?.[1] ?? null;
  // Only the typed "=" is checked here: a cf may carry its entry's own affix
  // markers where the morph's txt does not.
  const edges = (t) => t.startsWith('=');
  for (const word of xml.split(/<word[\s>]/).slice(1)) {
    const morphs = [...word.matchAll(/<morph[\s>][\s\S]*?<\/morph>/g)].map((m) => m[0]);
    let prev = null;
    for (const m of morphs) {
      const txt = itemOf(m, 'txt');
      const cf = itemOf(m, 'cf');
      if (txt != null && prev != null && prev.endsWith('=') && txt.startsWith('=')) {
        faults.push(`"=" written twice: ${prev} ${txt}`);
      }
      if (txt != null && cf != null && edges(txt) !== edges(cf)) {
        faults.push(`txt ${txt} and cf ${cf} disagree about a leading "="`);
      }
      prev = txt;
    }
  }
  return faults;
}

/**
 * A CLDF dataset unpacked into its own directory and handed to pycldf, keeping
 * the paths the zip has: the metadata names its media by path, so flattening
 * the tree makes pycldf report files as missing that are there.
 */
async function validateCldf(dir, label, files) {
  const datasetDir = join(dir, 'cldf');
  await mkdir(datasetDir, { recursive: true });
  let metadata = null;
  for (const f of files) {
    const path = join(datasetDir, f.path);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, f.bytes);
    if (/metadata\.json$/i.test(f.path)) metadata = path;
  }
  const at = `${label} CLDF (pycldf)`;
  if (!metadata) return { label: at, state: 'fail', detail: 'the dataset has no metadata.json' };
  // A Python without pycldf is a missing validator, as a missing Python is:
  // asked by an import of its own, since the validate run would fail either way.
  const has = await tool(PYTHON, ['-c', 'import pycldf']);
  if (has.missing || !has.ok) {
    return { label: at, state: MISSING, detail: has.missing || 'pycldf is not installed' };
  }
  const result = await tool(PYTHON, ['-m', 'pycldf', 'validate', metadata]);
  if (result.missing) return { label: at, state: MISSING, detail: result.missing };
  // pycldf leaves with 0 and a warning for some findings, so anything it says
  // at all is a finding: a clean dataset validates silently.
  return result.ok && !result.output
    ? { label: at, state: 'ok', detail: '' }
    : { label: at, state: 'fail', detail: clip(result.output) };
}

const TEX_BIN = process.env.PLAID_TEX_BIN || null;
const TEX_MISSING = process.env.PLAID_LATEX_REQUIRED ? 'fail' : 'skip';

/**
 * A LaTeX book unpacked with its paths and compiled the way its README says,
 * `latexmk -lualatex main.tex`, stopping at the first error. Any error is a
 * failure. A missing font is not: the fallback list names Noto fonts for
 * every script the texts use, and a machine without one still compiles.
 */
async function validateLatex(dir, label, files) {
  const bookDir = join(dir, 'latex');
  for (const f of files) {
    const path = join(bookDir, f.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, f.bytes);
  }
  const at = `${label} LaTeX (lualatex)`;
  if (!files.some((f) => f.path === 'main.tex')) {
    return { label: at, state: 'fail', detail: 'the bundle has no main.tex' };
  }
  const latexmk = TEX_BIN ? join(TEX_BIN, 'latexmk') : 'latexmk';
  const env = TEX_BIN ? { ...process.env, PATH: `${TEX_BIN}:${process.env.PATH}` } : process.env;
  try {
    await run(
      latexmk,
      ['-lualatex', '-interaction=nonstopmode', '-halt-on-error', '-cd', join(bookDir, 'main.tex')],
      { maxBuffer: 64 * 1024 * 1024, env, timeout: 10 * 60 * 1000 },
    );
    return existsSync(join(bookDir, 'main.pdf'))
      ? { label: at, state: 'ok', detail: '' }
      : { label: at, state: 'fail', detail: 'no main.pdf' };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { label: at, state: TEX_MISSING, detail: 'latexmk (TeX Live) is not installed' };
    }
    const log = `${err.stdout || ''}`
      .split('\n')
      .filter((l) => l.startsWith('!') || /^l\.\d+/.test(l))
      .slice(0, 8)
      .join('\n        ');
    return { label: at, state: 'fail', detail: log || clip(`${err.stderr || err.message}`) };
  }
}
