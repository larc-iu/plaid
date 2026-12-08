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
//   changed  carried: 'changed'. Never wrong: the report counts it apart
//            from what is kept, since a change can take every instance away
//            (`how` may say so). What a change took away whole is listed in
//            `emptied`, for the owner of the list.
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
    from: 'fwbackup',
    to: 'cldf',
    id: 'item.multilingualValue',
    why: 'LOSS-LIST ERROR OR EXPORT BUG, for the owner: a sense under a headword keeps its gloss in a second writing system ("gloss (fr)") in no column, since the export writes such values on EntryTable rows only, so it does not come back. The list says carried.',
  },
  // The kitchen sink's. Each "kept" one lies on data another feature's loss
  // takes away, which a count cannot tell apart and the fidelity round trip,
  // comparing whole snapshots, attributes to that other feature.
  {
    nightly: true,
    from: 'native-main',
    to: 'cldf',
    id: 'document.sameFileName',
    why: 'Kept, but one of the two documents has no text (document.noText, lost), and a CLDF dataset holds no text without examples, so the pair is gone.',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'cldf',
    id: 'document.metadataLang',
    why: 'Kept, but the value lies under a name no field is switched on for (document.metadataUnconfigured, lost by ruling).',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'cldf',
    id: 'span.offTagset',
    why: 'Kept: the value comes back, but the tag list it lay outside does not (project.tagset, lost), so nothing can lie outside one.',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'cldf',
    id: 'span.delimitedValue',
    why: 'Kept: the value comes back whole, but the tag list whose delimiters split it does not (project.tagsetDelimiters, lost).',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'elan',
    id: 'document.partlyAligned',
    why: 'Kept, but the partly aligned document has sentences and no words, and its one segment does not come back. Not traced further: for the owner of the ELAN list.',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'elan',
    id: 'token.segmentedWord',
    why: 'Kept, but one word comes back with one morpheme fewer (21 morphemes, 20 back, CLDF the same), where a morpheme form was empty or absent (token.morphemeFormEmpty, token.morphemeFormAbsent, both changed). Not traced further: for the owner of the ELAN list.',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'elan',
    id: 'token.morphTypeOnMorpheme',
    why: 'Lost, and the list says why: a morpheme written after "=" comes back as an enclitic, which the count sees as a morph type come back.',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'flextext',
    id: 'span.provSource',
    why: 'Lost, and what comes back is the .flextext reader’s own: it names the import as the source of the values it reads.',
  },
  {
    nightly: true,
    from: 'native-main',
    to: 'cldf',
    id: 'layers.fieldLang',
    why: 'Lost, and what comes back is the CLDF reader’s own: it gives fields the writing system of the dataset’s languages.',
  },
  {
    nightly: true,
    from: 'native-udOnly',
    to: 'cldf',
    id: 'token.unanalyzedWord',
    why: 'Kept, but the reading import writes the default ignored-tokens rule (layers.ignoredTokens*, lost), under which a word of punctuation is skipped and no longer counts as unanalyzed.',
  },
  {
    nightly: true,
    from: 'native-udOnly',
    to: 'cldf|elan',
    id: 'token.wordEdgePunctuation',
    why: 'Kept, but the reading import writes the default ignored-tokens rule, under which the word is skipped, and a skipped word is not counted.',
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
  if (verdict === 'changed') return after === 0 ? 'emptied' : null;
  if (verdict === 'kept') {
    if (after >= before) return null;
    // A list judged on the export alone: Plaid's reader reads less than FLEx.
    if (check === 'export') return 'unread';
    return after === 0 ? 'reported kept, gone' : 'reported kept, fewer came back';
  }
  return null;
}

/**
 * Convert `files` from `from` to `to`, read the output back and compare.
 * Returns `{caseName, to, list, check, rows, disagreements, unread, emptied,
 * vanished}`: `rows` every feature of the source `{id, verdict, before,
 * after}`, `disagreements`, `unread` and `emptied` those judged so,
 * `vanished` what a format with no list lost. `{readBackFailed}` with the
 * reason when the output does not read back, and `null` when `to` is not
 * read back by anything.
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
  let again;
  try {
    again = await importFiles(core.client, {
      from: back,
      files: readBackFiles(to, converted.files),
      choices: { name: { value: `${caseName} again` } },
    });
  } catch (e) {
    // The converter's own reader refuses what its writer wrote: a finding
    // of its own, and nothing to compare.
    return { caseName, to, list: listId, readBackFailed: e.message };
  }
  const after = new Map(
    projectFeatures(await snapshotProject(core.client, again.projectId, { media: false }), {
      fromPlaid: report.fromPlaid,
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
    disagreements: judged.filter((r) => r.judged && !['unread', 'emptied'].includes(r.judged)),
    unread: judged.filter((r) => r.judged === 'unread'),
    emptied: judged.filter((r) => r.judged === 'emptied'),
    vanished: list ? [] : rows.filter((r) => r.after < r.before),
    warnings: again.warnings,
  };
}

/** A readable line for a row. */
export const rowLine = (r) =>
  `${r.id} (${r.before} before, ${r.after} after${r.judged ? `: ${r.judged}` : ''})`;
