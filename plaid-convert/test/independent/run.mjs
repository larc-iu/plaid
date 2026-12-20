// Run the independent check over the real corpora, printing counts and tier
// names only, never a value or a file name.
//
//   node run.mjs <module> [--export outcomesOf] [--becomes <module>]
//                [--corpus <part of an id>] [--files <n per corpus>]
//
// <module> exports the import's function `outcomesOf(files, settings,
// options)` (REBUILD-DESIGN.md A5). `--becomes` names a module whose default
// export maps the checker's setting words (expect.js BECOMES) to the
// import's own, when they differ. Exit code 0 when every file is clean.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The readers import `saxes`, installed in plaid-igt only.
const IGT = new URL('../../../plaid-igt/package.json', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^(\.|\/|file:|node:)/.test(spec)) throw e;
      return next(spec, { ...ctx, parentURL: IGT });
    }
  },
});

const { readEaf } = await import('../../src/igt/import/elan/readEaf.js');
const { readTextGrid } = await import('../../src/igt/import/elan/readTextGrid.js');
const { expectOutcomes, FIELD_LIMIT } = await import('./expect.js');
const { checkFile, clean } = await import('./check.js');
const { corpora, naturalSettings } = await import('./naturalSettings.js');

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const modulePath = args[0];
if (!modulePath || modulePath.startsWith('--')) {
  console.error(
    'usage: node run.mjs <module> [--export outcomesOf] [--becomes <module>] [--corpus <id>] [--files <n>]',
  );
  process.exit(2);
}
const imported = await import(pathToFileURL(resolve(modulePath)).href);
const fn = imported[flag('--export', 'outcomesOf')];
if (typeof fn !== 'function') {
  console.error(`${modulePath} exports no function ${flag('--export', 'outcomesOf')}`);
  process.exit(2);
}
const becomesPath = flag('--becomes', null);
const becomesMap = becomesPath
  ? (await import(pathToFileURL(resolve(becomesPath)).href)).default
  : null;
const only = flag('--corpus', null);
const perCorpus = Number(flag('--files', Infinity));
const options = { fieldLimit: FIELD_LIMIT, glossField: 'Gloss' };

const translate = (settings) => {
  if (!becomesMap) return settings;
  const out = new Map();
  for (const [name, s] of settings)
    out.set(name, { ...s, becomes: becomesMap[s.becomes] ?? s.becomes });
  return out;
};

const total = {
  corpora: 0,
  files: 0,
  unreadable: 0,
  annotations: 0,
  compared: 0,
  undecided: 0,
  differences: 0,
  missing: 0,
  doubled: 0,
  unknown: 0,
  malformed: 0,
  tiersNotAdding: 0,
  text: 0,
  ownTimes: 0,
  blankDifferences: 0,
  threw: 0,
  cleanFiles: 0,
};
const categories = new Map();
const undecidedWhy = new Map();
const bump = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

console.log(
  'corpus | files | annotations | compared | undecided | differ | missing | doubled | unknown | malformed | tiers not adding',
);
for (const corpus of corpora()) {
  if (only && !corpus.id.includes(only)) continue;
  const parsed = [];
  for (const p of corpus.files.slice(0, perCorpus)) {
    try {
      const text = readFileSync(p, 'utf8');
      parsed.push(
        /\.eaf$/i.test(p)
          ? readEaf(text, p.split('/').pop())
          : readTextGrid(text, p.split('/').pop()),
      );
    } catch {
      total.unreadable += 1;
    }
  }
  if (!parsed.length) continue;
  const settings = naturalSettings(corpus.id, parsed);
  const theirSettings = translate(settings);
  const row = {
    files: 0,
    annotations: 0,
    compared: 0,
    undecided: 0,
    differences: 0,
    missing: 0,
    doubled: 0,
    unknown: 0,
    malformed: 0,
    tiersNotAdding: 0,
  };
  for (const f of parsed) {
    const ours = expectOutcomes(f, settings, options);
    for (const o of ours)
      if (o.undecided && !o.blank)
        bump(undecidedWhy, `${o.undecided} | ${corpus.id.split(' ')[0]} | ${o.name}`);
    let theirs;
    try {
      theirs = fn([f], theirSettings, options);
    } catch (e) {
      total.threw += 1;
      bump(categories, `threw: ${String(e?.message ?? e).slice(0, 80)}`);
      continue;
    }
    const r = checkFile(f, theirs, ours);
    row.files += 1;
    row.annotations += r.annotations;
    row.compared += r.compared;
    row.undecided += r.undecided;
    row.differences += r.differences.length;
    row.missing += r.missing.length;
    row.doubled += r.doubled.length;
    row.unknown += r.unknown.length;
    row.malformed += r.malformed.length;
    row.tiersNotAdding += r.tiers.filter((t) => !t.adds).length;
    total.text += r.soft.text;
    total.ownTimes += r.soft.ownTimes;
    total.blankDifferences += r.blankDifferences.length;
    if (clean(r)) total.cleanFiles += 1;
    for (const d of r.differences) {
      const say = (x) => (x.to ? x.to : x.why);
      const unitOnly = d.expected.to && d.expected.to === d.got.to ? ' (another unit)' : '';
      bump(categories, `${d.name}: expected ${say(d.expected)}, got ${say(d.got)}${unitOnly}`);
    }
  }
  total.corpora += 1;
  for (const k of Object.keys(row)) total[k] += row[k];
  console.log(
    `${corpus.id} | ${row.files} | ${row.annotations} | ${row.compared} | ${row.undecided} | ${row.differences} | ${row.missing} | ${row.doubled} | ${row.unknown} | ${row.malformed} | ${row.tiersNotAdding}`,
  );
}
console.log('\ntotal', JSON.stringify(total));
if (categories.size) {
  console.log('\ndifferences by tier name and kind (most first):');
  for (const [k, n] of [...categories].sort((a, b) => b[1] - a[1]).slice(0, 60))
    console.log(`  ${n}  ${k}`);
}
if (undecidedWhy.size) {
  console.log('\nundecided by the checker (not compared), by kind:');
  const kinds = new Map();
  for (const [k, n] of undecidedWhy) bump(kinds, k.split(' | ')[0], n);
  for (const [k, n] of [...kinds].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${k}`);
  console.log('\nundecided, by kind, corpus and tier name (most first):');
  for (const [k, n] of [...undecidedWhy].sort((a, b) => b[1] - a[1]).slice(0, 40))
    console.log(`  ${n}  ${k}`);
}
const allClean = total.cleanFiles === total.files && total.threw === 0;
console.log(allClean ? '\nclean' : '\nNOT clean');
process.exit(allClean ? 0 : 1);
