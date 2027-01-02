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

import { FEATURES } from '../src/igt/fidelity/catalog.js';
import { EXPORT_LOSS_LISTS, LOSS_LISTS, projectFeatures } from '../src/igt/fidelity/lossReport.js';
import { snapshotOfReads } from '../src/igt/fidelity/snapshotReads.js';
import {
  READ_BACK,
  convert as convertWith,
  importWithoutServer as importWithoutServerWith,
  readBackChoices,
  readBackFiles,
} from '../src/convert.js';
import { uuidv7 } from '../src/client/ids.js';
import { answered, ALL, fwbackup } from './fixtures.js';

// The package takes the ids and the time from its caller: these give
// fresh ids and one fixed time, as the converter's tool gives fresh ids
// and now.
const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const convert = (inputs, options) => convertWith(inputs, given(options));
const importWithoutServer = (inputs, options) => importWithoutServerWith(inputs, given(options));

/**
 * The import each export format is read back through: the converter's own
 * (READ_BACK in src/convert.js), and the .flextext reader for a FLEx export,
 * whose list is judged by what FieldWorks reads, so what Plaid's reader does
 * not read back is `unread` here, not a disagreement.
 */
export const CHECKED = Object.freeze({ ...READ_BACK, flextext: 'flextext' });

const BARE = new Set(FEATURES.filter((f) => f.bare).map((f) => f.key));

/**
 * The known disagreements, each `{from, to, id, why, seenIn}`: `from` and
 * `to` are regular expressions over the case's name and the export format,
 * `id` a catalog key, and `why` says what happens and whose it is to fix.
 * `seenIn` says where it is met: `fixtures` (npm test and the nightly),
 * `kitchen sink` (the nightly) or `real files` (realFiles.mjs --losses), and
 * each run fails on one it should have met and did not.
 */
export const DISAGREEMENTS = [
  {
    from: '.*',
    to: 'cldf|elan',
    id: 'token.wordsInOneRun',
    seenIn: 'fixtures',
    why: 'Kept, but a pair with no space between them where one sentence ends and the next begins ("nela.ilo") is not one run once read back: both formats rebuild the text sentence by sentence, with a space or a newline between sentences (token.sentence, changed).',
  },
  {
    from: 'native-main',
    to: 'textgrid',
    id: 'token.wordsInOneRun',
    seenIn: 'kitchen sink',
    why: 'Kept where the words are, but in a document with word times only words with a time are on the Word tier, so a word without one comes back as text (token.word, lost), and the pair it was in is gone.',
  },
  {
    from: '.*',
    to: 'cldf|elan',
    id: 'token.morphTypeOnMorpheme',
    seenIn: 'kitchen sink',
    why: 'Lost, as both lists say, and what comes back is each reader\u2019s reading of the "=" joint: a morpheme after one comes back an enclitic, its type taken from its vocabulary entry included (manipuri: 7,929 from 2 types on morphemes). No other morph type comes back.',
  },
  {
    from: '.*',
    to: 'cldf',
    id: 'token.procliticBeforeMorpheme',
    seenIn: 'kitchen sink',
    why: 'Lost with the morph types (token.morphTypeOnMorpheme), and the reader\u2019s "=" rule gives the piece before a "=" the type proclitic, so a proclitic written before one comes back as one.',
  },
  {
    from: 'native-main',
    to: 'cldf',
    id: 'document.sameFileName',
    seenIn: 'kitchen sink',
    why: 'Kept, but one of the two documents has no text (document.noText, lost), and a CLDF dataset holds no text without examples, so the pair is gone.',
  },
  {
    from: 'native-main',
    to: 'cldf',
    id: 'document.metadataLang',
    seenIn: 'kitchen sink',
    why: 'Kept, but the value lies under a name no field is switched on for (document.metadataUnconfigured, lost by ruling).',
  },
  {
    from: 'native-main',
    to: 'cldf',
    id: 'span.offTagset',
    seenIn: 'kitchen sink',
    why: 'Kept: the value comes back, but the tag list it lay outside does not (project.tagset, lost), so nothing can lie outside one.',
  },
  {
    from: 'native-main',
    to: 'cldf',
    id: 'span.delimitedValue',
    seenIn: 'kitchen sink',
    why: 'Kept: the value comes back whole, but the tag list whose delimiters split it does not (project.tagsetDelimiters, lost).',
  },
  {
    from: 'native-main',
    to: 'elan',
    id: 'document.partlyAligned',
    seenIn: 'kitchen sink',
    why: 'Kept, but the partly aligned document\u2019s one segment crosses a sentence boundary, and ELAN drops a segment that does (alignment.straddlesSentences, lost), so the document is no longer partly aligned.',
  },
  {
    from: 'native-main',
    to: 'elan',
    id: 'token.segmentedWord',
    seenIn: 'kitchen sink',
    why: 'Kept, but one word is segmented into a morpheme with an empty form and "-en", and ELAN writes no annotation for an empty form (token.morphemeFormEmpty, lost), so the word comes back with one morpheme and is no longer segmented.',
  },
  {
    from: 'native-main',
    to: 'flextext',
    id: 'span.provSource',
    seenIn: 'kitchen sink',
    why: 'Lost, and what comes back is the .flextext reader\u2019s own: it names the import as the source of the values it reads.',
  },
  {
    from: 'native-main',
    to: 'cldf',
    id: 'layers.fieldLang',
    seenIn: 'kitchen sink',
    why: 'Lost, and what comes back is the CLDF reader\u2019s own: fields take the dataset\u2019s languages.',
  },
  {
    from: 'native-main',
    to: 'elan|textgrid',
    id: 'alignment.severalInSentence',
    seenIn: 'kitchen sink',
    why: 'Kept: the export writes every segment of a sentence, but Plaid\u2019s import keeps one time range for each sentence, its own annotation\u2019s (the owner\u2019s ruling of 2026-12-20), so they come back as one.',
  },
  {
    from: 'native-main',
    to: 'textgrid',
    id: 'alignment.notSentenceExtent',
    seenIn: 'kitchen sink',
    why: 'Kept: the export writes each segment, but Plaid\u2019s import keeps one time range for each sentence, over its text (alignment.severalInSentence), so the segments short of their sentence come back as one over the whole of it.',
  },
  {
    from: 'native-udOnly',
    to: 'cldf',
    id: 'token.unanalyzedWord',
    seenIn: 'kitchen sink',
    why: 'Kept, but the reading import writes the default ignored-tokens rule (layers.ignoredTokens*, lost), under which a word of punctuation is skipped and no longer counts as unanalyzed.',
  },
  {
    from: 'native-udOnly',
    to: 'cldf|elan',
    id: 'token.wordEdgePunctuation',
    seenIn: 'kitchen sink',
    why: 'Kept, but the reading import writes the default ignored-tokens rule, under which the word is skipped, and a skipped word is not counted.',
  },
];

/**
 * The made-up cases, `{caseName, from, files}`: every fixture by its format,
 * and a FLEx backup with the shapes real ones have (fixtures.js realShapes).
 */
export const fixtureCases = () => [
  ...Object.entries(ALL()).map(([from, files]) => ({ caseName: from, from, files })),
  {
    caseName: 'fwbackup-shapes',
    from: 'fwbackup',
    files: [fwbackup('Shore.fwbackup', { realShapes: true, unread: true })],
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
  const back = CHECKED[to];
  if (!back) return null;
  // The report as the loss list makes it: a measured one agrees with what
  // came back by construction.
  const converted = await convert(files, {
    from,
    to,
    choices: answered(from, choices),
    measure: false,
  });
  const report = converted.losses;
  const [target] = report.targets;
  const listId = EXPORT_LOSS_LISTS[to];
  const list = listId ? LOSS_LISTS[listId] : null;
  let again;
  try {
    const backFiles = readBackFiles(to, converted.files);
    again = await importWithoutServer(backFiles, {
      from: back,
      choices: await readBackChoices(
        back,
        backFiles,
        { name: { value: `${caseName} again` } },
        uuidv7,
      ),
    });
  } catch (e) {
    // The converter's own reader refuses what its writer wrote: a finding
    // of its own, and nothing to compare.
    return { caseName, to, list: listId, readBackFailed: e.message };
  }
  const after = new Map(
    projectFeatures(await snapshotOfReads(again.reads, { media: false }), {
      fromPlaid: report.fromPlaid,
    }).map((f) => [f.id, f.count]),
  );
  const verdictOf = (id) => {
    const e = list?.features[id];
    if (!e || e.kind === 'undecided') return null;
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

/**
 * The check on real files (plaid-igt/e2e/fidelity/realFiles.mjs --losses):
 * each `{from, name, bytes}` converted to every format read back, printed,
 * and true when a disagreement is not listed.
 */
export async function lossesOnRealFiles(inputs) {
  let unlisted = 0;
  for (const input of inputs) {
    const files = [{ name: input.name, bytes: input.bytes }];
    for (const to of Object.keys(CHECKED)) {
      let r;
      try {
        r = await checkLosses({ caseName: input.name, from: input.from, files, to });
      } catch (e) {
        console.log(`${input.name} to ${to}: not converted: ${e.message.split('\n')[0]}`);
        continue;
      }
      if (!r) continue;
      if (r.readBackFailed) {
        console.log(`${input.name} to ${to}: does not read back: ${r.readBackFailed}`);
        continue;
      }
      for (const d of r.disagreements) {
        const known = knownDisagreement(input.name, to, d.id);
        if (!known) unlisted += 1;
        console.log(`${input.name} to ${to}: ${known ? 'listed' : 'DISAGREE'} ${rowLine(d)}`);
      }
      for (const d of r.emptied)
        console.log(`${input.name} to ${to}: changed to none ${rowLine(d)}`);
      for (const d of r.vanished)
        console.log(`${input.name} to ${to}: no list, lost ${rowLine(d)}`);
      console.log(
        `${input.name} to ${to}: ${r.rows.length} features, ${r.disagreements.length} disagreements`,
      );
    }
  }
  console.log(`real files: ${unlisted} unlisted disagreements`);
  return unlisted > 0;
}
