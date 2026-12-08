// The loss report against what a conversion really loses. A conversion is
// made, its output is read back by the converter as the format it is, and
// the catalog counts what came back: whatever the report said each format
// loses should be gone, and whatever it said is kept should still be there.
// A wrong loss report is worse than none, so a disagreement fails the tests
// unless DISAGREEMENTS below names it with its reason.
//
// The comparison is by catalog feature and count, the report's own terms:
//
//   lost     the list says carried: false. Wrong if the feature comes back,
//            unless the reading import's own setup makes it (`bare`).
//   kept     carried: true. Wrong if it is gone or fewer come back.
//   changed  carried: 'changed'. Wrong only if it is gone.
//
// A list checked as an export only (FLEx) says what the file holds where
// FieldWorks reads it, and Plaid's own .flextext reader reads less (no LIFT):
// what that list keeps and the reader loses is `unread`, not a disagreement.
// TextGrid, SRT and VTT have no loss list: what they lose is only recorded.
// LaTeX and plain text are not read back by anything.
//
// Run by src/losses.test.js on the made-up fixtures, and by e2e/losses.mjs
// on those and the fidelity kitchen sink every night.

import { unzipSync } from 'fflate';
import { FEATURES } from '../../plaid-igt/src/fidelity/catalog.js';
import {
  EXPORT_LOSS_LISTS,
  LOSS_LISTS,
  projectFeatures,
} from '../../plaid-igt/src/fidelity/lossReport.js';
import { snapshotProject } from '../../plaid-igt/src/fidelity/snapshot.js';
import { convert } from '../src/convert.js';
import { importFiles } from '../src/importers.js';
import { memCore } from '../src/core/memCore.js';

/** The import each export format is read back through. */
export const READ_BACK = Object.freeze({
  flextext: 'flextext',
  cldf: 'cldf',
  elan: 'eaf',
  textgrid: 'textgrid',
  srt: 'srt',
  vtt: 'vtt',
  'plaid-igt-json': 'native',
});

const BARE = new Set(FEATURES.filter((f) => f.bare).map((f) => f.key));

/**
 * The known disagreements, each `{from, to, id, why}`: `from` and `to` are
 * regular expressions over the case's name and the export format, `id` a
 * catalog key. Each says whose it is to fix. `nightly` marks one only the
 * kitchen sink shows, which the made-up fixtures' test does not expect.
 */
export const DISAGREEMENTS = [
  {
    from: 'flextext|fwbackup',
    to: 'cldf|elan',
    id: 'project.documentMetadataFields',
    why: 'Changed, and its `how` says a field no document fills does not come back: the FLEx import switches on fields its texts leave empty. For the owner: the lists call it changed, and here every such field is gone.',
  },
  {
    from: 'flextext|fwbackup',
    to: 'cldf',
    id: 'project.languageMeta',
    why: 'Changed, and its `how` says a meta language with only a tag is not written: the FLEx import names the analysis language by its tag alone. For the owner: the list calls it changed, and here it is gone.',
  },
  {
    from: 'flextext',
    to: 'cldf',
    id: 'token.morphTypeOnMorpheme',
    why: 'Changed, and its `how` says only the joint survives: with no clitic in the text, no morph type comes back. For the owner: the list calls it changed, and here every one is gone.',
  },
  {
    from: 'fwbackup',
    to: 'cldf',
    id: 'item.multilingualValue',
    why: 'LOSS-LIST ERROR OR EXPORT BUG, for the owner: a sense under a headword keeps its gloss in a second writing system ("gloss (fr)") in no column, since the export writes such values on EntryTable rows only, so it does not come back. The list says carried.',
  },
];

/** The known disagreement that covers one, or null. */
export const knownDisagreement = (caseName, to, id) =>
  DISAGREEMENTS.find(
    (d) =>
      new RegExp(`^(${d.from})$`).test(caseName) &&
      new RegExp(`^(${d.to})$`).test(to) &&
      d.id === id,
  ) ?? null;

/** An export's files as the import reading it back takes them. */
function readBackFiles(to, files) {
  if (to === 'cldf' || to === 'plaid-igt-json') return files;
  const out = [];
  for (const f of files) {
    const zipped = f.bytes[0] === 0x50 && f.bytes[1] === 0x4b;
    if (!zipped) {
      out.push(f);
      continue;
    }
    for (const [path, bytes] of Object.entries(unzipSync(f.bytes))) {
      if (path.endsWith('/')) continue;
      const name = path.split('/').pop();
      // The .flextext reader reads no LIFT, and says so of every other file.
      if (to === 'flextext' && !/\.flextext$/i.test(name)) continue;
      // A README beside the files is for the person, not the reader.
      if (/^readme/i.test(name)) continue;
      out.push({ name, bytes });
    }
  }
  return out;
}

/** What `verdict` (the list's) and `before`/`after` counts make of a feature, or null when they agree. */
function judge(id, verdict, before, after, check) {
  if (verdict === 'lost') return after > 0 && !BARE.has(id) ? 'reported lost, came back' : null;
  if (verdict === 'kept' || verdict === 'changed') {
    const gone = after === 0;
    const fewer = verdict === 'kept' && after < before;
    if (!gone && !fewer) return null;
    // A list judged on the export alone: Plaid's reader reads less than FLEx.
    if (check === 'export') return 'unread';
    return gone ? `reported ${verdict}, gone` : 'reported kept, fewer came back';
  }
  return null;
}

/**
 * Convert `files` from `from` to `to`, read the output back and compare.
 * Returns `{caseName, to, list, check, rows, disagreements, unread, vanished}`:
 * `rows` every feature of the source `{id, verdict, before, after}`,
 * `disagreements` and `unread` those judged so, `vanished` what a format
 * with no list lost. `null` when `to` is not read back by anything.
 */
export async function checkLosses({ caseName, from, files, choices = {}, to }) {
  const back = READ_BACK[to];
  if (!back) return null;
  const converted = await convert(files, { from, to, choices });
  const report = converted.losses;
  const [target] = report.targets;
  const listId = EXPORT_LOSS_LISTS[to];
  const list = listId ? LOSS_LISTS[listId] : null;
  const core = memCore();
  const again = await importFiles(core.client, {
    from: back,
    files: readBackFiles(to, converted.files),
    choices: { name: { value: `${caseName} again` } },
  });
  const after = new Map(
    projectFeatures(await snapshotProject(core.client, again.projectId, { media: false }), {
      settings: report.settings,
    }).map((f) => [f.id, f.count]),
  );
  const verdictOf = (id) => {
    const e = list?.features[id];
    if (!e) return null;
    return e.carried === true ? 'kept' : e.carried === 'changed' ? 'changed' : 'lost';
  };
  const rows = report.features.map((f) => ({
    id: f.id,
    verdict: verdictOf(f.id),
    before: f.count,
    after: after.get(f.id) ?? 0,
  }));
  // The report given says what this comparison reads from the list.
  const lostIds = new Set(target.lost.map((f) => f.id));
  for (const r of rows) {
    if ((r.verdict === 'lost') !== lostIds.has(r.id)) {
      throw new Error(`${caseName} to ${to}: the report and the list disagree on ${r.id}`);
    }
  }
  const judged = rows.map((r) => ({
    ...r,
    judged: judge(r.id, r.verdict, r.before, r.after, list?.check),
  }));
  return {
    caseName,
    to,
    list: listId,
    check: list?.check ?? null,
    rows,
    disagreements: judged.filter((r) => r.judged && r.judged !== 'unread'),
    unread: judged.filter((r) => r.judged === 'unread'),
    vanished: list ? [] : rows.filter((r) => r.after < r.before),
    warnings: again.warnings,
  };
}

/** A readable line for a row. */
export const rowLine = (r) =>
  `${r.id} (${r.before} before, ${r.after} after${r.judged ? `: ${r.judged}` : ''})`;
