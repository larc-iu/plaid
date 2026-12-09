// Each import format read and imported into a new project the way its screen
// does it. Every question the screen asks is a choice (choices.js), whose
// suggestion is what the screen suggests, computed by the function the screen
// itself calls: the formats' choices, defaults and review rules live in
// plaid-igt/src/import, beside the importers, and nothing of them is restated
// here. The run is the screens' own: `runPlannedImport` for a format that
// plans its import, `runProjectImport` for one that does not yet.
//
//   const source = await readSource('eaf', files)
//   const review = reviewSource(source, { choices, limits, mint: uuidv7 })
//     // { choices, problems, notes, targets, run }
//   const imported = await importFiles(client, { from: 'eaf', files, choices })
//     // { projectId, warnings, notes, notRead }
//
// `files` are `{name, bytes}` (or File objects). `warnings` are what the
// screen would show the person, `notes` what the conversion decided that a
// screen would have shown or asked about. `notRead` is what the files hold
// that the import leaves out, each `{id, count, ...}` with a sentence in
// plaid-igt/src/fidelity/lossCopy.js (NOT_READ_COPY): what a choice left
// out (a tier, a text, a column, a lexicon field), what the reader counts
// and never reads (FLEx pronunciations and the like), and the import's own
// warnings as `messages`.

import { uuidv7 } from '../../plaid-client-js/src/ids.js';
import { matchRecordings } from '../../plaid-igt/src/import/flex/recordings.js';
import { planFlexProject } from '../../plaid-igt/src/import/flex/plan.js';
import { runFlexImport } from '../../plaid-igt/src/import/flex/run.js';
import {
  buildFlexDocuments,
  defaultLexiconName,
  flexDefaults,
  readFlexFiles,
  selectedBuild,
} from '../../plaid-igt/src/import/flex/choices.js';
import { readCldfDataset } from '../../plaid-igt/src/import/cldf/readDataset.js';
import {
  GLOSS_SCOPES,
  READ_COMPONENTS,
  buildCldfDocuments,
  columnMapping,
  columnScopes,
  customColumnChoices,
  deriveImportOptions,
  groupingChoices,
  SINGLE_TEXT,
} from '../../plaid-igt/src/import/cldf/buildDocuments.js';
import {
  CLDF_IMPORT_KIND,
  CLDF_OPERATION,
  cldfProjectName,
  cldfSource,
  planCldfProject,
} from '../../plaid-igt/src/import/cldf/plan.js';
import {
  ELAN_IMPORT_KIND,
  ELAN_PROJECT_NAME,
  RECORD_MEDIA_NAME_BY_DEFAULT,
  adoptBatch,
  chooseNearMiss,
  emptySession,
  partitionPicked,
  readAnnotationFile,
  sessionBuild,
  sessionProblems,
  setName,
  setRole,
  undecidedNearMisses,
} from '../../plaid-igt/src/import/elan/session.js';
import { nodeLabel, ROLES } from '../../plaid-igt/src/import/elan/schema.js';
import { matchMediaFiles, mixesTracks } from '../../plaid-igt/src/import/elan/buildDocuments.js';
import { ELAN_OPERATION, planElanProject } from '../../plaid-igt/src/import/elan/plan.js';
import { ingestLimitsFor } from '../../plaid-igt/src/import/ingestParts.js';
import { readNativeArchive } from '../../plaid-igt/src/import/native/readArchive.js';
import { nativeProjectName, planNativeProject } from '../../plaid-igt/src/import/native/plan.js';
import { runArchiveImport } from '../../plaid-igt/src/import/native/run.js';
import {
  AMBIGUOUS_NEW,
  AMBIGUOUS_SKIP,
  CONFLICT_NEW,
  CONFLICT_OVERWRITE,
  CONFLICT_SKIP,
  ENRICH_FILL,
  ENRICH_SKIP,
  FORM,
  IGNORE,
  bodyStart,
  columnsAt,
  countRejected,
  parseTable,
  rejectedFields,
  withColumn,
} from '../../plaid-igt/src/import/vocabBulk.js';
import {
  bulkAddDefaults,
  bulkAddFieldNames,
  bulkAddParts,
  bulkAddTable,
  planVocabAddition,
  vocabularyTargets,
} from '../../plaid-igt/src/import/vocabBulkWrite.js';
import { planNewProject } from '../../plaid-igt/src/import/projectPlan.js';
import { humanizeFieldName } from '../../plaid-igt/src/domain/vocabFields.js';
import { setupDataFor } from '../../plaid-igt/src/import/projectSetup.js';
import { runPlannedImport, runProjectImport } from '../../plaid-igt/src/import/runProjectImport.js';
import { decodeText } from '../../plaid-ui/src/lib/textFile.js';
import { Answers, ChoiceError } from './choices.js';
import { configAsRead } from './planReads.js';

/**
 * A file as `{name, bytes}`, from a File (or any Blob with a name) or from
 * `{name, bytes}` as it is. The one place an input is read: `describe`,
 * `convert` and `importFiles` all come through `readSource`. A File is told
 * by its class, never by a `bytes` key: File.prototype.bytes is a method in
 * Node and in browsers.
 */
const asBytes = async (file) =>
  file instanceof Blob
    ? { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
    : { name: file.name, bytes: file.bytes };

/**
 * Setup's progress (a share and a sentence) as an import progress event,
 * `{phase: 'setup', pct, message}`. The engines' own events follow it:
 * `{phase: 'lexicon', done, total}`, `{phase: 'document', doc, step, index,
 * total, within}` and `{phase: 'done', ...}`, as each engine reports them.
 */
const setupProgress = (onProgress) =>
  onProgress ? (pct, message) => onProgress({ phase: 'setup', pct, message }) : undefined;

/** A File (Node has the global) for `{name, bytes}`. */
const asFile = ({ name, bytes }) => new File([bytes], name);

const nameChoice = (value) => ({
  type: 'text',
  label: 'Project name',
  value,
  required: true,
  name: true,
});

/** The warnings an import gave, as the loss report's "not read" entry. */
export const messagesOf = (warnings) =>
  warnings.length ? [{ id: 'messages', count: warnings.length, details: warnings }] : [];

/** `{id, count, ...}` for each count above zero. */
const counted = (entries) => entries.filter((e) => e.count > 0);

// ---------------------------------------------------------------------------
// FLEx: .fwbackup and .flextext (ImportFlexProject.jsx, import/flex/choices.js)

async function readFlex(format, files) {
  // The screen keeps only the recordings a browser plays, converting an
  // ADPCM WAV (readyRecordings): here each is taken as it is.
  const read = await readFlexFiles(format, files.map(asFile));
  // A FLEx export bundles its lexicon as LIFT beside the .flextext, and the
  // .flextext reader reads no LIFT: its entries are counted, not read.
  const liftEntries =
    format === 'flextext'
      ? files
          .filter((f) => /\.lift$/i.test(f.name))
          .reduce((n, f) => n + (decodeText(f.bytes, f.name).match(/<entry[\s>]/g) ?? []).length, 0)
      : 0;
  return { format, ...read, liftEntries, build: buildFlexDocuments(format, read.ir) };
}

function reviewFlex(source, answers, { limits, mint }) {
  const { format, ir, build } = source;
  const flextext = format === 'flextext';
  const defaults = flexDefaults(ir, build);
  const name = answers.take('name', nameChoice(source.projectName));
  const texts = answers.take('texts', {
    type: 'some',
    label: 'Texts',
    options: build.documents.map((d) => ({ value: d.guid, label: d.name })),
    value: defaults.texts,
    min: 1,
  });
  const analysisWss = answers.take('analysisWss', {
    type: 'some',
    label: 'Analysis writing systems',
    options: defaults.analysisWss.map((ws) => ({ value: ws, label: ws })),
    value: defaults.analysisWss,
  });
  const posWs = answers.take('posWs', {
    type: 'one',
    label: 'The writing system of the part-of-speech names',
    options: (ir.posWss?.length ? ir.posWss : [defaults.posWs]).map((ws) => ({
      value: ws,
      label: ws ?? 'none',
    })),
    value: defaults.posWs,
  });
  const lexiconFields = flextext
    ? []
    : answers.take('lexiconFields', {
        type: 'some',
        label: 'Other lexicon fields',
        // Each field with the entries and senses that hold a value in it.
        options: ir.lexiconFields.map((f) => ({
          value: f.name,
          label: `${f.name} (${f.entries + f.senses})`,
        })),
        value: defaults.lexiconFields,
      });
  const recordings = matchRecordings({
    documents: build.documents,
    selected: new Set(texts),
    mediaFiles: source.media,
    maxBytes: limits?.mediaFileBytes ?? null,
  });
  const chosen = selectedBuild(build, new Set(texts), recordings);
  const orthographyNames = answers.take('orthographyNames', {
    type: 'each',
    label: 'Orthography names',
    items: build.orthographyWss.map((ws) => ({ key: ws, label: ws })),
    value: defaults.orthographyNames,
    name: true,
  });
  const lexiconName = flextext
    ? null
    : answers.take('lexiconName', {
        type: 'text',
        label: 'Lexicon name',
        value: defaults.lexiconName,
        nullable: true,
        placeholder: defaultLexiconName(name),
        required: true,
        name: true,
      });
  const variants = flextext
    ? false
    : answers.take('variants', {
        type: 'bool',
        label: `Variants and complex forms (${ir.lexicon.filter((e) => e.entryRefs.length).length} entries)`,
        value: defaults.variants,
      });
  const vocabName = flextext ? null : (lexiconName ?? defaultLexiconName(name)).trim();
  const notes = [];
  if (recordings.missing?.length) {
    notes.push(`No file was given for these recordings: ${recordings.missing.join(', ')}`);
  }
  // The answers as a plan (import/flex/plan.js), with nothing written, its
  // warnings opened by what reading the files said.
  const planned = () =>
    planFlexProject(
      source,
      {
        projectName: name,
        texts,
        analysisWss,
        posWs,
        lexiconFields,
        orthographyNames,
        variants,
        recordings,
        lexicon: flextext ? null : { name: vocabName },
      },
      { mint },
    );
  const read = [
    ...ir.warnings.map((text) => ({ text, document: null })),
    ...build.documents.flatMap((d) =>
      d.warnings.map((w) => ({ text: `${d.name}: ${w}`, document: d.name })),
    ),
  ];
  const plan = () => {
    const made = planned();
    return { ...made, warnings: [...read, ...made.warnings] };
  };
  const fieldsOff = flextext ? [] : ir.lexiconFields.filter((f) => !lexiconFields.includes(f.name));
  const notRead = counted([
    { id: 'textsOff', count: build.documents.length - texts.length },
    {
      id: 'writingSystemsOff',
      count: defaults.analysisWss.filter((ws) => !analysisWss.includes(ws)).length,
    },
    {
      id: 'lexiconFieldsOff',
      count: fieldsOff.reduce((n, f) => n + f.entries + f.senses, 0),
      fields: fieldsOff.length,
    },
    {
      id: 'variantsOff',
      count: flextext || variants ? 0 : ir.lexicon.filter((e) => e.entryRefs.length).length,
    },
    // What the backup's reader counts and nothing imports (fwdataParser.js),
    // and what the .flextext reader counts and does not read
    // (flextextParser.js: times, speakers, items it has no place for), by
    // the label the review screen shows.
    ...(flextext
      ? (ir.unread ?? []).map(({ label, count }) => ({ id: 'flextextUnread', count, label }))
      : Object.entries(ir.unread ?? {}).map(([id, count]) => ({ id, count }))),
    { id: 'liftEntries', count: source.liftEntries },
  ]);
  return {
    timed: chosen.documents.some((d) => d.alignments?.length),
    notes,
    notRead,
    problems: [],
    // What the import makes, with nothing written: the converter reads it
    // as the project it would make, and `run` sends it to a server.
    plan,
    run: async (client, { onProgress } = {}) => {
      const { projectId, result } = await runFlexImport({
        client,
        source,
        plan: plan(),
        sourceName: source.sourceName,
        onProgress,
      });
      const warnings = result?.warnings ?? [];
      return { projectId, warnings, notRead: messagesOf(warnings) };
    },
  };
}

// ---------------------------------------------------------------------------
// CLDF (ImportCldfProject.jsx, import/cldf)

async function readCldf(files) {
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  if (zips.length !== 1) throw new ChoiceError('Choose one CLDF dataset (.zip)');
  return { fileName: zips[0].name, dataset: readCldfDataset(zips[0].bytes) };
}

function reviewCldf(source, answers, { mint }) {
  const { dataset } = source;
  const name = answers.take('name', nameChoice(cldfProjectName(dataset, source.fileName)));
  const options = deriveImportOptions(dataset);
  options.glossScope = answers.take('glossScope', {
    type: 'one',
    label: 'Gloss scope',
    options: GLOSS_SCOPES.map((s) => ({ value: s, label: s })),
    value: options.glossScope,
  });
  const groups = groupingChoices(dataset);
  if (groups.length) {
    options.groupBy = answers.take('groupBy', {
      type: 'one',
      label: 'How the examples split into texts',
      options: groups,
      value: options.groupBy ?? SINGLE_TEXT,
    });
  }
  // The column the texts are grouped by is not offered as a field.
  const columns = customColumnChoices(dataset).filter((c) => c.name !== options.groupBy);
  const OFF = 'off';
  const scopes = answers.take('columns', {
    type: 'each',
    label: 'Columns CLDF has no term for: where each goes',
    items: columns.map((c) => ({
      key: c.name,
      label: c.label,
      options: [...columnScopes(c), OFF].map((s) => ({ value: s, label: s })),
    })),
    value: Object.fromEntries(
      columns.map((c) => {
        const m = options.customColumns[c.name];
        return [c.name, m && m.enabled !== false ? m.scope : OFF];
      }),
    ),
  });
  for (const c of columns) {
    const mapping = options.customColumns[c.name];
    const was = mapping && mapping.enabled !== false ? mapping.scope : OFF;
    if (scopes[c.name] !== was) {
      options.customColumns = {
        ...options.customColumns,
        [c.name]: columnMapping(mapping, c.name, scopes[c.name] === OFF ? null : scopes[c.name]),
      };
    }
  }
  // A column's field is named only while it is imported, as on screen,
  // where the name box of a column left out is disabled.
  const on = columns.filter((c) => scopes[c.name] !== OFF);
  const names = answers.take('columnNames', {
    type: 'each',
    label: 'Columns CLDF has no term for: the field each becomes',
    items: on.map((c) => ({ key: c.name, label: c.label })),
    value: Object.fromEntries(on.map((c) => [c.name, options.customColumns[c.name].name])),
    name: true,
  });
  for (const c of on) {
    const mapping = options.customColumns[c.name];
    if (names[c.name] !== mapping.name) {
      options.customColumns = {
        ...options.customColumns,
        [c.name]: { ...mapping, name: names[c.name] },
      };
    }
  }
  const build = buildCldfDocuments(dataset, options);
  // The screen imports nothing without a document.
  const problems = build.documents.length ? [] : ['The dataset holds no examples to import.'];
  // The columns left out, by their values, and the tables no part of the
  // import reads, by their rows.
  const filled = (row, column) => String(row[column] ?? '').trim() !== '';
  const examples = dataset.components?.ExampleTable?.rows ?? [];
  const off = columns.filter((c) => scopes[c.name] === OFF);
  const unread = Object.entries(dataset.components ?? {}).filter(
    ([component]) => !READ_COMPONENTS.includes(component),
  );
  const notRead = counted([
    {
      id: 'columnsOff',
      count: off.reduce((n, c) => n + examples.filter((r) => filled(r, c.name)).length, 0),
      columns: off.length,
    },
    {
      id: 'tablesUnread',
      count: unread.reduce((n, [, table]) => n + table.rows.length, 0),
      tables: unread.length,
      details: unread.map(([component, table]) => ({ label: component, count: table.rows.length })),
    },
  ]);
  return {
    timed: false,
    notes: [],
    notRead,
    problems,
    // Planned as the screen plans it, and sent as it sends it. What reading
    // the dataset said comes before the import's own warnings.
    plan: () => planCldfProject(build, name.trim(), { mint }),
    warningsBefore: [...(dataset.warnings || []), ...(build.warnings || [])],
    run: async (client, { onProgress } = {}) => {
      const { projectId, result } = await runPlannedImport({
        client,
        kind: CLDF_IMPORT_KIND,
        source: cldfSource(dataset),
        structure: planCldfProject(build, name.trim()),
        operation: CLDF_OPERATION,
        limits: ingestLimitsFor(await client.server.limits()),
        onProgress,
      });
      const warnings = [
        ...(dataset.warnings || []),
        ...(build.warnings || []),
        ...(result?.warnings ?? []),
      ];
      return { projectId, warnings, notRead: messagesOf(warnings) };
    },
  };
}

// ---------------------------------------------------------------------------
// ELAN, TextGrid and subtitles (ImportElanProject.jsx, import/elan/session.js)

async function readElan(files) {
  // readSource has seen at least one annotation file among them.
  const { eafs, media } = partitionPicked(files.map(asFile));
  const parsed = [];
  for (const file of eafs) parsed.push(await readAnnotationFile(file));
  return { parsed, media };
}

/** The node of session `s` holding tier `id`. */
const nodeWith = (s, id) => s.comparison.nodes.find((n) => n.tierIds.includes(id));

function reviewElan(source, answers, { mint }) {
  let s = adoptBatch(emptySession(), source.parsed);
  const problems = [];
  const notes = [];
  // The tiers as first read: the roles and names are given by these keys
  // whatever else is chosen, and each is applied to the tier it names when a
  // merge or the sentences of a TextGrid read the tree again.
  const before = s;

  // Near misses, each 'separate' or the name both are merged as. The import
  // waits until each is decided, as the screen does. A pair under parents
  // that read alike can be merged once the parents are, so the answers are
  // applied parents first, in the groups' order, until none more can be,
  // and the choice is described as the session then stands.
  const givenMisses = answers.raw('nearMisses') ?? {};
  const pending = new Map(
    Object.entries(givenMisses && typeof givenMisses === 'object' ? givenMisses : {}).filter(
      ([, v]) => v !== null,
    ),
  );
  for (let progress = true; progress; ) {
    progress = false;
    for (const g of s.nearMissGroups) {
      if (!pending.has(g.fold)) continue;
      const choice = pending.get(g.fold);
      const can = choice === 'separate' || (g.mergeable && g.names.includes(choice));
      if (!can) continue;
      pending.delete(g.fold);
      if (s.nearMissChoices[g.fold] !== choice) s = chooseNearMiss(s, g.fold, choice);
      progress = true;
      break;
    }
  }
  const missSpec = {
    type: 'each',
    label: 'Tier names that read alike: one tier (merged under the name given) or two (separate)',
    items: s.nearMissGroups.map((g) => ({
      key: g.fold,
      label: g.names.join(' / '),
      options: [
        { value: null, label: 'Not decided' },
        { value: 'separate', label: 'Different tiers, keep both' },
        ...(g.mergeable ? g.names.map((n) => ({ value: n, label: `Same tier, as "${n}"` })) : []),
      ],
    })),
    value: Object.fromEntries(
      s.nearMissGroups.map((g) => [g.fold, s.nearMissChoices[g.fold] ?? null]),
    ),
  };
  // What is left was not on offer, even once every other pair was decided.
  answers.given('nearMisses', missSpec);
  answers.settle('nearMisses', missSpec.value);
  const undecided = undecidedNearMisses(s);
  if (undecided.length) {
    problems.push(
      `Decide whether these tier names name one tier or two (choice "nearMisses"): ${undecided
        .map((g) => g.names.join(' / '))
        .join('; ')}.`,
    );
  }
  if (!s.comparison.consistent) {
    problems.push(
      `These files disagree about what a tier is: ${s.comparison.differences
        .map((d) => d.tier ?? d.role)
        .join(', ')}. Convert them separately, or make the tiers match in ELAN first.`,
    );
  }

  const name = answers.take('name', nameChoice(ELAN_PROJECT_NAME));

  const nodes = before.comparison.nodes;
  const rows = nodes.map((n) => ({
    key: n.key,
    label: [nodeLabel(n), ...(n.aliases ?? [])].join(' / '),
    about: {
      parent: n.parentKey ?? null,
      stereotype: n.stereotype ?? null,
      annotations: n.annotationCount,
      filled: n.filledCount,
      participants: n.participants,
      files: n.fileCount ?? null,
    },
  }));
  const roles = answers.given('roles', {
    type: 'each',
    label: 'What each tier becomes',
    items: rows.map((r) => ({
      ...r,
      options: Object.values(ROLES).map((v) => ({ value: v, label: v })),
    })),
    value: before.roles,
  });
  const names = answers.given('fieldNames', {
    type: 'each',
    label: 'The field or orthography each tier becomes',
    items: rows.map(({ key, label }) => ({ key, label })),
    value: before.fieldNames,
    name: true,
  });
  const tierOf = new Map(nodes.map((n) => [n.key, n.tierIds[0]]));
  const keyNow = (key) => nodeWith(s, tierOf.get(key))?.key;
  // Two keys a merge made one tier take one answer.
  for (const [id, given] of [
    ['roles', roles],
    ['fieldNames', names],
  ]) {
    const byTier = new Map();
    for (const n of nodes) {
      if (!Object.hasOwn(given, n.key)) continue;
      const tier = keyNow(n.key);
      const other = byTier.get(tier);
      if (other && given[other] !== given[n.key]) {
        throw new ChoiceError(
          `Choice "${id}": "${other}" and "${n.key}" are one tier once merged, and give it ${JSON.stringify(given[other])} and ${JSON.stringify(given[n.key])}.`,
        );
      }
      byTier.set(tier, n.key);
    }
  }
  // In the tiers' order, never the answers': the sentences first, since
  // picking them reads a TextGrid's tree again, then every other role, then
  // the names. An answer the tier already holds changes nothing, so choosing
  // the sentences again for the tier that has them reads nothing again.
  const given = (map, pick) => nodes.filter((n) => Object.hasOwn(map, n.key) && pick(map[n.key]));
  const apply = (n) => {
    if (s.roles[keyNow(n.key)] !== roles[n.key]) s = setRole(s, keyNow(n.key), roles[n.key]);
  };
  given(roles, (r) => r === ROLES.UTTERANCE).forEach(apply);
  given(roles, (r) => r !== ROLES.UTTERANCE).forEach(apply);
  for (const n of given(names, () => true)) {
    if (s.fieldNames[keyNow(n.key)] !== names[n.key]) s = setName(s, keyNow(n.key), names[n.key]);
  }
  // Every answer holds, or the answers cannot all hold at once: two tiers
  // given the sentences where reading one first puts the other under it.
  const lost = given(roles, () => true).filter((n) => s.roles[keyNow(n.key)] !== roles[n.key]);
  if (lost.length) {
    throw new ChoiceError(
      `Choice "roles": ${lost.map((n) => `"${n.key}" as ${roles[n.key]}`).join(', ')} cannot hold with the other answers: giving a tier of a TextGrid the sentences reads its tree again with the tiers on its times under it. Give the sentences to one of them.`,
    );
  }
  answers.settle('roles', Object.fromEntries(nodes.map((n) => [n.key, s.roles[keyNow(n.key)]])));
  answers.settle(
    'fieldNames',
    Object.fromEntries(nodes.map((n) => [n.key, s.fieldNames[keyNow(n.key)]])),
  );
  problems.push(...sessionProblems(s));

  const recordMediaName = answers.take('recordMediaName', {
    type: 'bool',
    label: "Record each recording's file name in its document",
    value: RECORD_MEDIA_NAME_BY_DEFAULT,
  });

  // Several recordings of one file are mixed into one in the browser
  // (OfflineAudioContext), which a converter has not: one of them is kept, or
  // none.
  const media = matchMediaFiles(s.files ?? [], source.media);
  const several = [...media.tracks].filter(([, tracks]) =>
    mixesTracks(tracks.filter((t) => t.file)),
  );
  const recordings = answers.take('recordings', {
    type: 'each',
    label:
      'The recording kept for a file that names several (a browser mixes them, a converter cannot)',
    items: several.map(([fileName, tracks]) => ({
      key: fileName,
      label: fileName,
      options: [
        { value: null, label: 'none' },
        ...tracks.filter((t) => t.file).map((t) => ({ value: t.name, label: t.name })),
      ],
    })),
    value: Object.fromEntries(several.map(([fileName]) => [fileName, null])),
  });
  for (const [fileName, kept] of Object.entries(recordings)) {
    const tracks = media.tracks.get(fileName);
    media.tracks.set(
      fileName,
      tracks.map((t) => (t.name === kept ? t : { ...t, file: null })),
    );
    const own = tracks.find((t) => t.name === kept);
    if (own) media.byFile.set(fileName, own.file);
    else {
      media.byFile.delete(fileName);
      notes.push(
        `"${fileName}" names ${tracks.length} recordings, which only a browser mixes into one: it is converted with none (choice "recordings" keeps one).`,
      );
    }
  }
  if (media.unmatched?.length) {
    notes.push(`No file names these recordings: ${media.unmatched.map((f) => f.name).join(', ')}`);
  }

  const build = problems.length ? null : sessionBuild(s, { media, recordMediaName });
  // The tiers given no role, by their values, as the review screen counts them.
  const skipped = build?.stats.skipped ?? [];
  const notRead = counted([
    {
      id: 'tiersOff',
      count: skipped.reduce((n, t) => n + t.values, 0),
      tiers: skipped.length,
      details: skipped.map((t) => ({ label: t.label, count: t.values })),
    },
  ]);
  // What the import makes, with nothing written: the converter exports it as
  // it stands, and `run` sends it to a server.
  const plan = () => planElanProject(build, name.trim(), { mint });
  return {
    timed: !!build?.documents.some((d) => d.alignments?.length),
    notes,
    notRead,
    problems,
    plan,
    run: async (client, { onProgress } = {}) => {
      const { projectId, result } = await runPlannedImport({
        client,
        kind: ELAN_IMPORT_KIND,
        structure: plan(),
        operation: ELAN_OPERATION,
        limits: ingestLimitsFor(await client.server.limits()),
        onProgress,
      });
      const warnings = result?.warnings ?? [];
      return { projectId, warnings, notRead: messagesOf(warnings) };
    },
  };
}

// ---------------------------------------------------------------------------
// The Plaid IGT archive (ImportNativeProject.jsx)

async function readNative(files) {
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  if (zips.length !== 1) throw new ChoiceError('Choose one Plaid IGT archive (.zip)');
  return { fileName: zips[0].name, archive: readNativeArchive(zips[0].bytes) };
}

function reviewNative(source, answers, { mint }) {
  const { archive } = source;
  const name = answers.take(
    'name',
    nameChoice(nativeProjectName(archive.manifest, source.fileName)),
  );
  // What the import makes, with nothing written: with no server, no
  // dictionary address is taken.
  const plan = () => planNativeProject(archive, { projectName: name.trim(), mint });
  return {
    timed: archive.documents.some((d) => d.data?.alignment?.length),
    notes: [],
    notRead: [],
    problems: [],
    plan,
    run: async (client, { onProgress } = {}) => {
      const { projectId, result } = await runArchiveImport({
        client,
        archive,
        projectName: name.trim(),
        onProgress,
      });
      const warnings = result?.warnings ?? [];
      return { projectId, warnings, notRead: messagesOf(warnings) };
    },
  };
}

// ---------------------------------------------------------------------------
// A lexicon table, through Bulk Add (BulkAddDialog.jsx, import/vocabBulkWrite.js)
//
// No screen makes a project from a table: Bulk Add fills a vocabulary that
// exists. So the converter makes a project with one new vocabulary, through
// setup as an import does, and Bulk Adds the table into it as the dialog
// does. The project's name (the table's) and the vocabulary's (the project's
// and "Lexicon") are the converter's own defaults, with no screen behind them.

/** The setup of a project holding one new vocabulary. */
const lexiconSetup = (projectName, vocabName) =>
  setupDataFor({ projectName, vocabularies: [{ id: 'new-lexicon', name: vocabName }] });

/** Run a lexicon project's setup on `client`, `fill` given the new vocabulary. */
const withNewLexicon = (client, projectName, vocabName, fill, onProgress) =>
  runProjectImport({
    client,
    onSetupProgress: setupProgress(onProgress),
    // The converter's own: no screen makes such a project. Stored, and
    // cleared at the end of the run.
    kind: 'Lexicon table',
    setupData: lexiconSetup(projectName, vocabName),
    vocabId: async ({ setup }) => setup.resources.vocabularies?.[0]?.id ?? null,
    requireVocab: 'The vocabulary this import writes into is not on the project.',
    run: async ({ vocabId }) => fill(await client.vocabLayers.get(vocabId, true)),
  });

async function readLexicon(files) {
  if (files.length !== 1) throw new ChoiceError('Choose one table (.tsv, .csv or .txt).');
  const [table] = files;
  const { rows } = parseTable(decodeText(table.bytes, table.name), table.name);
  if (!rows.length) throw new ChoiceError(`${table.name} holds no rows.`);
  // The fields a new vocabulary has, as setup seeds them and core serves
  // them.
  const [vocabulary] = planNewProject(lexiconSetup('Fields', 'Fields'), {
    mint: () => 'fields',
  }).vocabs;
  const fieldNames = bulkAddFieldNames(
    vocabularyTargets({ config: configAsRead(vocabulary.config) }).fields,
  );
  return { fileName: table.name, rows, fieldNames };
}

function reviewLexicon(source, answers, { limits, mint }) {
  const { rows, fieldNames } = source;
  const name = answers.take('name', nameChoice(source.fileName.replace(/\.[^.]+$/, '')));
  const vocabName = answers.take('lexiconName', {
    type: 'text',
    label: 'Lexicon name',
    value: null,
    nullable: true,
    placeholder: defaultLexiconName(name),
    required: true,
    name: true,
  });
  const guess = bulkAddDefaults(rows, fieldNames);
  const at = { ...guess };
  // The row the table starts at reads the columns again (the dialog's start
  // row), and so does saying whether that row names them.
  at.skip = answers.take('skip', {
    type: 'number',
    label: 'Rows above the table, left out',
    min: 0,
    max: rows.length - 1,
    value: guess.skip,
  });
  if (at.skip !== guess.skip) {
    Object.assign(at, columnsAt(rows, at.skip, fieldNames, humanizeFieldName, { picked: true }));
  }
  const header = answers.take('header', {
    type: 'bool',
    label: 'The first row names the columns',
    value: at.hasHeader,
  });
  if (header !== at.hasHeader) {
    Object.assign(at, columnsAt(rows, at.skip, fieldNames, humanizeFieldName, { header }));
  }
  // Asked only when the row under the header reads as one too, as the
  // dialog asks it.
  if (at.hasHeader && at.subHeader) {
    at.subHeader = answers.take('subHeader', {
      type: 'bool',
      label: 'The row under it names them too',
      value: at.subHeader,
    });
  }
  const targets = [
    { value: FORM, label: 'the form' },
    { value: IGNORE, label: "don't import" },
    ...fieldNames.map((f) => ({ value: f, label: f })),
  ];
  const columns = answers.given('columns', {
    type: 'each',
    label: 'What each column holds, by its place from 0',
    items: at.mapping.map((m, i) => ({
      key: String(i),
      label: String(rows[at.skip]?.cells[i] ?? `column ${i + 1}`),
      options: targets,
    })),
    value: Object.fromEntries(at.mapping.map((m, i) => [String(i), m])),
  });
  // In the columns' order, never the answers'. Claiming the form releases
  // the column that had it, so two columns given the form cannot both hold.
  const answered = at.mapping.map((m, i) => String(i)).filter((i) => Object.hasOwn(columns, i));
  for (const i of answered) {
    if (at.mapping[i] !== columns[i]) at.mapping = withColumn(at.mapping, Number(i), columns[i]);
  }
  const lost = answered.filter((i) => at.mapping[i] !== columns[i]);
  if (lost.length) {
    throw new ChoiceError(
      `Choice "columns": only one column is the form, and ${lost.map((i) => `"${i}"`).join(', ')} lost it to a later one.`,
    );
  }
  answers.settle('columns', Object.fromEntries(at.mapping.map((m, i) => [String(i), m])));
  at.constants = answers.take('constants', {
    type: 'each',
    label: 'The same value on every row, by field',
    items: fieldNames.map((f) => ({ key: f, label: f })),
    value: {},
  });
  at.caseInsensitive = answers.take('caseInsensitive', {
    type: 'bool',
    label: 'Match forms ignoring capitals',
    value: guess.caseInsensitive,
  });
  const one = (id, label, values) =>
    answers.take(id, {
      type: 'one',
      label,
      options: values.map((v) => ({ value: v, label: v })),
      value: guess.strategies[id],
    });
  at.strategies = {
    enrich: one('enrich', 'A row that fills blanks of an entry', [ENRICH_FILL, ENRICH_SKIP]),
    conflict: one('conflict', 'A row that disagrees with an entry', [
      CONFLICT_SKIP,
      CONFLICT_NEW,
      CONFLICT_OVERWRITE,
    ]),
    ambiguous: one('ambiguous', 'A row that matches several entries', [
      AMBIGUOUS_SKIP,
      AMBIGUOUS_NEW,
    ]),
  };
  const lexicon = (vocabName ?? defaultLexiconName(name)).trim();
  const body = rows.slice(bodyStart(at));
  const ignored = at.mapping.map((m, i) => (m === IGNORE ? i : null)).filter((i) => i !== null);
  const filledCell = (row, i) => String(row.cells[i] ?? '').trim() !== '';
  const notRead = counted([
    {
      id: 'tableColumnsOff',
      count: ignored.reduce((n, i) => n + body.filter((r) => filledCell(r, i)).length, 0),
      columns: ignored.length,
    },
  ]);
  const problems = at.mapping.includes(FORM) ? [] : ['No column is the form (choice "columns").'];
  // What the table's rows make of the new vocabulary, the dialog's
  // decisions: what the converter says of it, whichever way it goes in.
  const outcome = (added) => {
    const reviewed = [...added.plan.review.entries, ...added.plan.review.decisions];
    const rejected = countRejected(reviewed);
    const left = added.plan.review.decisions.filter((d) => d.action === 'skip').length;
    // Each row is one decision: written, or not (already there, or left out).
    return {
      warnings: rejected
        ? [`${rejected} row(s) had values left out (${rejectedFields(reviewed).join(', ')}).`]
        : [],
      notRead: counted([
        { id: 'rowsNotWritten', count: left },
        { id: 'rowsWithValuesLeftOut', count: rejected },
      ]),
      notes: [
        `${added.created} entr${added.created === 1 ? 'y' : 'ies'} added, ${added.updated} filled in${left ? `, ${left} row(s) not written` : ''}.`,
      ],
    };
  };
  // The project setup makes, its new vocabulary holding what Bulk Add adds
  // to it, as the dialog plans it over the vocabulary as core serves it when
  // new (no entries). A table too large for one Bulk Add is refused, as
  // the dialog refuses it.
  const planned = () => {
    const project = planNewProject(lexiconSetup(name.trim(), lexicon), { mint });
    const [vocab] = project.vocabs;
    const plan = planVocabAddition(
      { rows },
      { ...at, overrides: {} },
      {
        vocabulary: {
          ...vocab,
          config: configAsRead(vocab.config),
          project: project.id,
          items: [],
        },
      },
      { mint },
    );
    bulkAddParts(plan, ingestLimitsFor(limits));
    const [added] = plan.project.vocabs;
    return {
      structure: {
        project: { ...project, vocabs: [{ ...vocab, items: added.items }] },
        documents: [],
      },
      ...plan.results,
      plan,
    };
  };
  const made = problems.length ? null : planned();
  const told = made ? outcome(made) : { warnings: [], notRead: [], notes: [] };
  return {
    timed: false,
    lexiconOnly: true,
    notes: told.notes,
    notRead: [...notRead, ...told.notRead],
    problems,
    plan: () => made.structure,
    // The rows a value was left out of are counted in `notRead` already.
    warningsBefore: told.warnings,
    warningsCounted: true,
    run: async (client, { onProgress } = {}) => {
      let added = null;
      const { projectId } = await withNewLexicon(
        client,
        name.trim(),
        lexicon,
        async (vocabulary) => {
          added = await bulkAddTable(client, { vocabulary, rows, answers: at });
          return { warnings: [] };
        },
        onProgress,
      );
      // The rows' counts and the note are the review's already, made by the
      // same plan over the same new vocabulary.
      return { projectId, warnings: outcome(added).warnings, notRead: [], notes: [] };
    },
  };
}

// ---------------------------------------------------------------------------

/** The import formats, by the id `convert` takes as `from`, with the file extensions each reads. */
export const IMPORTS = {
  fwbackup: {
    label: 'FLEx backup (.fwbackup)',
    extensions: ['.fwbackup', '.zip'],
    read: (files) => readFlex('fwbackup', files),
    review: reviewFlex,
  },
  flextext: {
    label: 'FLEx interlinear text (.flextext)',
    extensions: ['.flextext'],
    read: (files) => readFlex('flextext', files),
    review: reviewFlex,
  },
  cldf: { label: 'CLDF dataset (.zip)', extensions: ['.zip'], read: readCldf, review: reviewCldf },
  eaf: { label: 'ELAN (.eaf)', extensions: ['.eaf'], read: readElan, review: reviewElan },
  textgrid: {
    label: 'Praat TextGrid',
    extensions: ['.textgrid'],
    read: readElan,
    review: reviewElan,
  },
  srt: {
    label: 'SubRip subtitles (.srt)',
    extensions: ['.srt'],
    read: readElan,
    review: reviewElan,
  },
  vtt: {
    label: 'WebVTT subtitles (.vtt)',
    extensions: ['.vtt'],
    read: readElan,
    review: reviewElan,
  },
  native: {
    label: 'Plaid IGT archive (.zip)',
    extensions: ['.zip'],
    read: readNative,
    review: reviewNative,
  },
  lexicon: {
    label: 'Lexicon table (.tsv, .csv)',
    extensions: ['.tsv', '.csv', '.txt'],
    read: readLexicon,
    review: reviewLexicon,
  },
};

/** Read `files` as format `from`, refusing an unknown format or files it does not read. */
export async function readSource(from, files) {
  const format = IMPORTS[from];
  if (!format) {
    throw new ChoiceError(
      `Unknown input format "${from}". Input formats: ${Object.keys(IMPORTS).join(', ')}.`,
    );
  }
  // An array, or a FileList as a page's file input gives it.
  files = files && typeof files[Symbol.iterator] === 'function' ? [...files] : [];
  if (!files.length) {
    throw new ChoiceError(
      `"${from}" reads ${format.extensions.join(' or ')} files, and none was given.`,
    );
  }
  const fits = (f) => format.extensions.some((e) => f.name.toLowerCase().endsWith(e));
  if (!files.some(fits)) {
    throw new ChoiceError(
      `"${from}" reads ${format.extensions.join(' or ')} files, and none of these is one: ${files
        .map((f) => f.name)
        .join(', ')}.`,
    );
  }
  const read = await Promise.all(files.map(asBytes));
  return { from, files: read.map((f) => f.name), value: await format.read(read) };
}

/**
 * The review of a read source under `choices`: `{choices, problems, notes,
 * notRead, timed, lexiconOnly, run}`, `run(client, {onProgress})` the import,
 * which gives `{projectId, warnings, notRead, notes?}`. `limits` are the
 * server's (the largest recording it takes).
 */
export function reviewSource(source, { choices = {}, limits = null, mint } = {}) {
  // The ids the plan makes come from `mint`, which the caller passes: the
  // converter's own edge (convert.js) or the import into a server below.
  if (typeof mint !== 'function') throw new Error('reviewSource needs mint, an id source');
  const answers = new Answers(source.from, choices);
  const review = IMPORTS[source.from].review(source.value, answers, { limits, mint });
  const described = answers.finish();
  return {
    ...review,
    choices: described,
    problems: [...answers.problems, ...review.problems],
  };
}

/**
 * Import `files` as format `from` into a new project on `client`, with
 * `choices` (as `describe` gives them) over the screen's suggestions.
 * Refuses what the screen would not import.
 */
export async function importFiles(client, { from, files, choices = {} }) {
  const source = await readSource(from, files);
  const review = reviewSource(source, {
    choices,
    limits: await client.server.limits(),
    mint: uuidv7,
  });
  if (review.problems.length) throw new ChoiceError(review.problems.join('\n'));
  const imported = await review.run(client);
  return {
    projectId: imported.projectId,
    warnings: imported.warnings,
    notes: [...review.notes, ...(imported.notes ?? [])],
    notRead: [...review.notRead, ...imported.notRead],
  };
}
