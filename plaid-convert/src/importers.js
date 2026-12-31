// Each import format read and imported into a new project the way its screen
// does it. Every question the screen asks is a choice (choices.js), whose
// suggestion is what the screen suggests, computed by the function the screen
// itself calls: the formats' choices, defaults and review rules live in
// plaid-igt/src/import, beside the importers, and nothing of them is restated
// here. Nothing here writes to a server: a review's `send` says what the
// screens' own run takes (`runPlannedImport` for a format that plans its
// import, `runProjectImport` for one that does not yet), and sendReview in
// tool/server.js runs it.
//
//   const source = await readSource('eaf', files)
//   const review = reviewSource(source, { choices, limits, mint: uuidv7 })
//     // { choices, problems, notes, targets, plan, send }
//   const imported = await importFiles(client, { from: 'eaf', files, choices })
//     // (tool/server.js) { projectId, warnings, notes, notRead }
//
// `files` are `{name, bytes}` (or File objects). `warnings` are what the
// screen would show the person, `notes` what the conversion decided that a
// screen would have shown or asked about. `notRead` is what the files hold
// that the import leaves out, each `{id, count, ...}` with a sentence in
// plaid-igt/src/fidelity/lossCopy.js (NOT_READ_COPY): what a choice left
// out (a tier, a text, a column, a lexicon field), what the reader counts
// and never reads (FLEx pronunciations and the like), and the import's own
// warnings as `messages`.

import { matchRecordings } from './igt/import/flex/recordings.js';
import { planFlexProject } from './igt/import/flex/plan.js';
import {
  buildFlexDocuments,
  defaultLexiconName,
  flexDefaults,
  readFlexFiles,
  selectedBuild,
  isMediaFile,
} from './igt/import/flex/choices.js';
import { columnCell, readCldfDataset } from './igt/import/cldf/readDataset.js';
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
} from './igt/import/cldf/buildDocuments.js';
import { cldfProjectName, planCldfProject } from './igt/import/cldf/plan.js';
import {
  ELAN_PROJECT_NAME,
  RECORD_MEDIA_NAME_BY_DEFAULT,
  partitionPicked,
  readAnnotationFile,
} from './igt/import/elan/session.js';
import {
  BECOMES,
  KIND,
  RENAMES,
  defaultField,
  keyGroups,
  speakerChoices,
  speakerNamed,
  speakerNames,
  speakerItemKey,
  tierSummary,
  twiceOnce,
  sentencesUnderSentences,
  withPresets,
  withRename,
  withSpeaker,
} from './igt/import/elan/settings.js';
import { countsOf, filesWithoutSentences, namedFiles } from './igt/import/elan/counts.js';
import { buildFromOutcomes } from './igt/import/elan/writeDocuments.js';
import {
  headerPropertiesOf,
  matchMediaFiles,
  mixesTracks,
} from './igt/import/elan/buildDocuments.js';
import { planElanProject } from './igt/import/elan/plan.js';
import { ingestLimitsFor } from './igt/import/ingestParts.js';
import { readNativeArchive } from './igt/import/native/readArchive.js';
import { nativeProjectName, planNativeProject } from './igt/import/native/plan.js';
import {
  AMBIGUOUS_NEW,
  AMBIGUOUS_SKIP,
  CONFLICT_NEW,
  CONFLICT_OVERWRITE,
  CONFLICT_SKIP,
  ENRICH_FILL,
  ENRICH_SKIP,
  EXAMPLE,
  EXAMPLE_TRANSLATION,
  FORM,
  IGNORE,
  bodyStart,
  columnsAt,
  countRejected,
  parseTable,
  rejectedFields,
  withColumn,
} from './igt/import/vocabBulk.js';
import {
  bulkAddDefaults,
  bulkAddFieldNames,
  bulkAddParts,
  planVocabAddition,
  vocabularyTargets,
} from './igt/import/vocabBulkPlan.js';
import { planNewProject } from './igt/import/projectPlan.js';
import { humanizeFieldName } from './igt/domain/vocabFields.js';
import { setupDataFor } from './igt/import/projectSetup.js';
import { formatBytes } from './igt/utils/formatBytes.js';
import { decodeText } from './ui/lib/textFile.js';
import { Answers, ChoiceError } from './choices.js';
import { configAsRead } from './planReads.js';
import { isMessage, joined, message } from './messages.js';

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
 * A File (Node has the global) for `{name, bytes}`, dated 0: a File's date
 * is now unless given, and nothing reads it.
 */
const asFile = ({ name, bytes }) => new File([bytes], name, { lastModified: 0 });

const nameChoice = (value) => ({
  type: 'text',
  label: message('Project name'),
  value,
  required: true,
  name: true,
});

/** The warnings an import gave, as the loss report's "not read" entry. */
export const messagesOf = (warnings) =>
  warnings.length ? [{ id: 'messages', count: warnings.length, details: warnings }] : [];

// Whether `text` names `name`: a message by one of its values, text by itself.
const names = (text, name) =>
  isMessage(text)
    ? Object.values(text.values).some((v) => (isMessage(v) ? names(v, name) : v === name))
    : String(text).includes(name);

/**
 * The warnings of `structure`, a plan, as the converter says them: where it
 * makes several documents, each under the names of the documents it is of,
 * as the app heads them, unless it names them itself.
 */
export const planWarnings = ({ documents = [], warnings = [] }) =>
  warnings.map((w) => {
    const of = w.documents?.length ? w.documents : w.document ? [w.document] : [];
    if (documents.length < 2 || !of.length || of.every((d) => names(w.text, d))) return w.text;
    return joined([namedFiles(of), w.text], ': ');
  });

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
  const { format } = source;
  const flextext = format === 'flextext';
  const name = answers.take('name', nameChoice(source.projectName));
  // Texts whose paragraphs are in several writing systems: which is the main
  // one has no suggestion, and nothing is converted until it is given.
  const { mainWss } = flexDefaults(source.ir, source.build);
  const baselineWs = !mainWss.length
    ? null
    : answers.take('baselineWs', {
        type: 'one',
        label: message('Main writing system'),
        options: [
          { value: null, label: message('Not chosen') },
          ...mainWss.map(({ ws, paragraphs, sentence, headword }) => ({
            value: ws,
            label:
              headword == null
                ? message(
                    '{ws}, {n, plural, one {# paragraph} other {# paragraphs}}: “{sentence}”',
                    { ws, n: paragraphs, sentence },
                  )
                : message(
                    '{ws}, {n, plural, one {# paragraph} other {# paragraphs}}: “{sentence}”, headword “{headword}”',
                    { ws, n: paragraphs, sentence, headword },
                  ),
          })),
        ],
        value: null,
      });
  const build =
    baselineWs === null ? source.build : buildFlexDocuments(format, source.ir, baselineWs);
  const { ir } = build;
  const defaults = flexDefaults(ir, build);
  const texts = answers.take('texts', {
    type: 'some',
    label: message('Texts'),
    options: build.documents.map((d) => ({ value: d.guid, label: d.name })),
    value: defaults.texts,
    min: 1,
  });
  const analysisWss = answers.take('analysisWss', {
    type: 'some',
    label: message('Analysis writing systems'),
    options: defaults.analysisWss.map((ws) => ({ value: ws, label: ws })),
    value: defaults.analysisWss,
  });
  const posWs = answers.take('posWs', {
    type: 'one',
    label: message('The writing system of the part-of-speech names'),
    options: (ir.posWss?.length ? ir.posWss : [defaults.posWs]).map((ws) => ({
      value: ws,
      label: ws ?? message('none'),
    })),
    value: defaults.posWs,
  });
  const lexiconFields = flextext
    ? []
    : answers.take('lexiconFields', {
        type: 'some',
        label: message('Other lexicon fields'),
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
    label: message('Orthography names'),
    items: build.orthographyWss.map((ws) => ({ key: ws, label: ws })),
    value: defaults.orthographyNames,
    name: true,
  });
  const lexiconName = flextext
    ? null
    : answers.take('lexiconName', {
        type: 'text',
        label: message('Lexicon name'),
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
        label: message(
          'Variants and complex forms ({n, plural, one {# entry} other {# entries}})',
          {
            n: ir.lexicon.filter((e) => e.entryRefs.length).length,
          },
        ),
        value: defaults.variants,
      });
  const vocabName = flextext ? null : (lexiconName ?? defaultLexiconName(name)).trim();
  const notes = [];
  if (recordings.missing?.length) {
    notes.push(`No file was given for these recordings: ${recordings.missing.join(', ')}`);
  }
  if (recordings.tooLarge.length) {
    notes.push(
      `Over the ${formatBytes(recordings.maxBytes)} limit, and left out: ${recordings.tooLarge.map((f) => f.name).join(', ')}`,
    );
  }
  if (recordings.unmatched.length) {
    notes.push(
      `No file names these recordings: ${recordings.unmatched.map((f) => f.name).join(', ')}`,
    );
  }
  // The answers as a plan (import/flex/plan.js), with nothing written, its
  // warnings opened by what reading the files said.
  const planned = () =>
    planFlexProject(
      { ...source, ir, build },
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
      d.warnings.map((w) => ({ text: joined([d.name, w], ': '), document: d.name })),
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
    ...(build.spellingsLeftOut ?? []).map(({ ws, count }) => ({ id: 'spellings', count, ws })),
    { id: 'liftEntries', count: source.liftEntries },
  ]);
  return {
    timed: chosen.documents.some((d) => d.alignments?.length),
    notes,
    notRead,
    problems: [
      ...(mainWss.length && baselineWs === null
        ? [
            `Paragraphs are in ${mainWss.map(({ ws }) => ws).join(', ')}. Choose the main writing system (choice "baselineWs").`,
          ]
        : []),
      ...build.orthographyWss
        .map((ws) => orthographyNames[ws]?.trim() || ws)
        .filter((n, i, all) => all.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== i)
        .map((n) => `Two orthographies are named "${n}" (choice "orthographyNames").`),
    ],
    // What the import makes, with nothing written: the converter reads it
    // as the project it would make, and `send` is what sends it to a server
    // (sendReview in tool/server.js).
    plan,
    send: { via: 'flex', source, plan },
  };
}

// ---------------------------------------------------------------------------
// The words for the options whose values are the code's own, as the app's
// import screens show them (ImportCldfProject.jsx, ElanTierReview.jsx and
// BulkAddDialog.jsx). An option whose value is the files' own data (a tier,
// a column, a writing system) is shown as it is.

const GLOSS_SCOPE_LABELS = {
  Morpheme: message('Morpheme (segmented)'),
  Word: message('Word (whole)'),
};

const COLUMN_SCOPE_LABELS = {
  Sentence: message('Sentence'),
  Word: message('Word'),
  Morpheme: message('Morpheme'),
  Orthography: message('Orthography'),
};

// A lexicon table's three policies share their values ('skip' is each's).
// "Expand" is the dialog's word for filling an entry's blanks.
const STRATEGY_LABELS = {
  [ENRICH_FILL]: message('Expand'),
  [ENRICH_SKIP]: message('Skip'),
  [CONFLICT_NEW]: message('Add'),
  [CONFLICT_OVERWRITE]: message('Replace existing'),
  [AMBIGUOUS_SKIP]: message('Skip'),
  [AMBIGUOUS_NEW]: message('Add'),
};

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
    label: message('Gloss scope'),
    options: GLOSS_SCOPES.map((s) => ({ value: s, label: GLOSS_SCOPE_LABELS[s] })),
    value: options.glossScope,
  });
  const groups = groupingChoices(dataset);
  if (groups.length) {
    options.groupBy = answers.take('groupBy', {
      type: 'one',
      label: message('Grouping of examples into texts'),
      options: groups,
      value: options.groupBy ?? SINGLE_TEXT,
    });
  }
  // The column the texts are grouped by is not offered as a field.
  const columns = customColumnChoices(dataset).filter((c) => c.name !== options.groupBy);
  const OFF = 'off';
  const scopes = answers.take('columns', {
    type: 'each',
    label: message('Other columns: place for each'),
    items: columns.map((c) => ({
      key: c.name,
      label: c.label,
      options: [
        ...columnScopes(c).map((s) => ({ value: s, label: COLUMN_SCOPE_LABELS[s] })),
        { value: OFF, label: message('Don’t import') },
      ],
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
    label: message('Other columns: the field each becomes'),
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
  const table = dataset.components?.ExampleTable;
  const examples = table?.rows ?? [];
  const filled = (row, column) => columnCell(table, row, column).trim() !== '';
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
    // the dataset said comes before the import's own warnings, which the
    // build's are among.
    plan: () => planCldfProject(build, name.trim(), { mint }),
    warningsBefore: [...(dataset.warnings || [])],
    send: { via: 'cldf', dataset, build, name: name.trim() },
  };
}

// ---------------------------------------------------------------------------
// ELAN, TextGrid and subtitles (elan/ElanImport.jsx, import/elan/outcomes.js)

async function readElan(files) {
  // readSource has seen at least one annotation file among them.
  const { eafs, media } = partitionPicked(files.map(asFile));
  // A document is known by its file's name, so two of one name are refused.
  const names = eafs.map((f) => f.name);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length)
    throw new ChoiceError(
      message('Two annotation files are named {names}. Rename one to convert both.', {
        names: [...new Set(twice)].join(', '),
      }),
    );
  const parsed = [];
  for (const file of eafs) parsed.push(await readAnnotationFile(file));
  // Another file beside them, such as the .pfsx ELAN writes, is no recording.
  return {
    parsed,
    media: media.filter(isMediaFile),
    notRead: media.filter((f) => !isMediaFile(f)).map((f) => f.name),
  };
}

// The labels of the twelve settings, as the screen names them.
const BECOMES_LABELS = {
  [BECOMES.SENTENCES]: message('Sentences'),
  [BECOMES.WORDS]: message('Words'),
  [BECOMES.MORPHEMES]: message('Morphemes'),
  [BECOMES.GLOSSES]: message('Glosses'),
  [BECOMES.ENTRY]: message('Vocabulary Field'),
  [BECOMES.ON_MORPHEME]: message('Morpheme Field'),
  [BECOMES.ON_WORD]: message('Word Field'),
  [BECOMES.ON_SENTENCE]: message('Sentence Field'),
  [BECOMES.SPELLING]: message('Orthography'),
  [BECOMES.MORPH_TYPE]: message('Morpheme Type'),
  [BECOMES.ON_DOCUMENT]: message('Document Field'),
  [BECOMES.OUT]: message('Leave out'),
};

function reviewElan(source, answers, { mint }) {
  const files = source.parsed;
  const problems = [];
  const notes = [];
  const name = answers.take('name', nameChoice(ELAN_PROJECT_NAME));
  // Each tier by its key (settings.js tierKeys): its row names from the
  // root, then its link type. A tier's bare name is taken for it where the
  // upload has one tier of that name, and refused, naming their keys, where
  // it has several.
  const summary = tierSummary(files);
  const items = summary.map((n) => ({
    key: n.key,
    label: n.key,
    // name-ok: a tier's name is the file's own identifier, read for the tier it names
    ...(n.name !== n.key ? { also: [n.name] } : {}),
    about: {
      name: n.name,
      above: n.above,
      parent: n.parent,
      parentKey: n.parentKey,
      stereotype: n.stereotype,
      annotations: n.annotations,
      filled: n.filled,
      speakers: n.speakers,
      fileCount: n.files.length,
    },
  }));
  // Every tier has one setting for all the files. A tier given none is
  // preset where the files say what it is, else not chosen.
  const roles = answers.given('roles', {
    type: 'each',
    label: message('Each tier’s destination, by tier'),
    items: items.map((r) => ({
      ...r,
      options: [
        { value: null, label: message('Unassigned') },
        ...Object.values(BECOMES).map((v) => ({ value: v, label: BECOMES_LABELS[v] })),
      ],
    })),
  });
  const fieldNames = answers.given('fieldNames', {
    type: 'each',
    label: message('The field or orthography each tier fills, by tier'),
    items: items.map(({ key, label, also }) => ({ key, label, ...(also ? { also } : {}) })),
    name: true,
  });
  const chosen = new Map();
  for (const [key, becomes] of Object.entries(roles)) {
    if (becomes != null)
      chosen.set(key, { becomes, field: fieldNames[key]?.trim() || defaultField(files, key) });
  }
  const preset = withPresets(files, chosen);
  const settings = new Map(
    [...preset].map(([key, s]) => [
      key,
      fieldNames[key]?.trim() ? { ...s, field: fieldNames[key].trim() } : s,
    ]),
  );
  // A setting with a field of its own name: every field but Glosses, which
  // fill the gloss field, and Sentences, whose line is kept in it where the
  // sentence is made of its words.
  const named = (s) =>
    s?.becomes === BECOMES.SENTENCES ||
    (s && s.becomes !== BECOMES.GLOSSES && /Field$|^document$/.test(KIND[s.becomes]?.to ?? ''));
  // A field name given for a tier whose setting takes none is refused,
  // unless it is the name the tier has anyway, as describe printed it
  // before the setting changed.
  for (const [key, given] of Object.entries(fieldNames)) {
    const s = settings.get(key);
    if (!given?.trim() || named(s) || given.trim() === defaultField(files, key)) continue;
    throw new ChoiceError(
      `Choice "fieldNames": ${JSON.stringify(key)} is ${s ? JSON.stringify(s.becomes) : 'unassigned'}, which takes no field name.`,
    );
  }
  answers.settle(
    'roles',
    Object.fromEntries(items.map(({ key }) => [key, settings.get(key)?.becomes ?? null])),
  );
  answers.settle(
    'fieldNames',
    Object.fromEntries(
      items
        .filter(({ key }) => named(settings.get(key)))
        .map(({ key }) => [key, settings.get(key).field || defaultField(files, key)]),
    ),
  );
  // The speakers, where a tier's setting gives a speaker a meaning
  // (speakerChoices): each speaker of the files' own rule by its name, its
  // value the name it is imported under, a rename in every file, blank for
  // the files' own. Then each tier with no speaker of its own, "<tier> in
  // <path>" (its path alone where nothing else has that name), its value the
  // speaker given to it, blank for none.
  const voices = speakerChoices(files, settings);
  const bareItem = (key) => speakerItemKey(key, summary.find((n) => n.key === key).name);
  const valueOf = ({ names, bare }) => ({
    ...names,
    ...Object.fromEntries(Object.entries(bare).map(([k, v]) => [bareItem(k), v])),
  });
  const speakerItems = [
    ...Object.keys(voices.names).map((from) => ({ key: from, label: from })),
    ...Object.keys(voices.bare).map((key) => ({ key: bareItem(key), label: key, also: [key] })),
  ];
  // An answer for an item no longer offered that changes nothing, as
  // describe printed it before its tiers were left out, says nothing: a
  // blank one, or a speaker's own name for that speaker.
  const givenSpeakers = answers.raw('speakers');
  if (givenSpeakers && typeof givenSpeakers === 'object' && !Array.isArray(givenSpeakers)) {
    const offered = new Set(speakerItems.flatMap((i) => [i.key, ...(i.also ?? [])]));
    const kept = Object.entries(givenSpeakers).filter(
      ([k, v]) => offered.has(k) || !(typeof v === 'string' && (!v.trim() || v.trim() === k)),
    );
    answers.input = { ...answers.input, speakers: { value: Object.fromEntries(kept) } };
  }
  const speakers = answers.take('speakers', {
    type: 'each',
    label: message('Each speaker’s name, and the speaker of each tier with none'),
    items: speakerItems,
    value: valueOf(voices),
  });
  const renamed = Object.keys(voices.names).reduce(
    (m, from) => withRename(m, from, speakers[from]),
    new Map(),
  );
  if (renamed.has(RENAMES)) settings.set(RENAMES, renamed.get(RENAMES));
  // A tier's speaker by the name it is imported under, after the renames
  // (speakerNamed), as on the screen.
  const all = speakerNames(files, settings);
  for (const key of Object.keys(voices.bare)) {
    const typed = speakers[bareItem(key)];
    if (typed === voices.bare[key]) continue;
    settings.set(key, withSpeaker(settings.get(key), speakerNamed(all, typed)));
  }
  // As applied: an emptied name is the files' own again.
  answers.settle('speakers', valueOf(speakerChoices(files, settings)));
  const open = items.filter(({ key }) => !settings.has(key)).map(({ key }) => key);
  if (open.length) {
    problems.push(
      `Assign each of these tiers, as choice "roles" by tier, {"roles": {"value": {"<tier>": "<setting>"}}}, a tier by its path as below (its bare name where the upload has one tier of that name), the setting one of ${Object.values(
        BECOMES,
      )
        .map((v) => JSON.stringify(v))
        .join(', ')}. Unassigned:\n${open.map((k) => `  ${JSON.stringify(k)}`).join('\n')}`,
    );
  }

  const recordMediaName = answers.take('recordMediaName', {
    type: 'bool',
    label: message('Record each recording’s file name in its document'),
    value: RECORD_MEDIA_NAME_BY_DEFAULT,
  });
  const properties = headerPropertiesOf(files);
  const keepProperties = properties.length
    ? answers.take('keepProperties', {
        type: 'bool',
        label: message('Keep the files’ header properties as document fields: {names}', {
          names: properties.join(', '),
        }),
        value: true,
      })
    : true;

  // Several recordings of one file are mixed into one in the browser
  // (OfflineAudioContext), which a converter has not: one of them is kept, or
  // none.
  const media = matchMediaFiles(files, source.media, { shared: true });
  const several = [...media.tracks].filter(([, tracks]) =>
    mixesTracks(tracks.filter((t) => t.file)),
  );
  const recordings = answers.take('recordings', {
    type: 'each',
    label: message(
      'The recording kept for a file that names several (a browser mixes them, a converter cannot)',
    ),
    items: several.map(([fileName, tracks]) => ({
      key: fileName,
      label: fileName,
      options: [
        { value: null, label: message('none') },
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
  if (source.notRead.length) notes.push(`Not read: ${source.notRead.join(', ')}`);
  if (media.unmatched?.length) {
    notes.push(`No file names these recordings: ${media.unmatched.map((f) => f.name).join(', ')}`);
  }

  // Glosses and Morpheme Type each fill one field of a morpheme: one tier
  // under each tier on Morphemes each (twiceOnce).
  const clashes = twiceOnce(keyGroups(files), settings);
  const twice = [...new Set(clashes.flatMap((x) => x.keys))];
  if (twice.length) {
    problems.push(
      `At most one tier under each tier on "morphemes" may be "glosses", and one "morphType", as choice "roles": each fills one field of the morphemes. A tier under no tier on "morphemes" allows no other in its file. Assign all but one of each group otherwise, or only the tiers under no tier on "morphemes" where a group has others:\n${clashes
        .map(
          (x) =>
            `  ${x.under ? `under ${JSON.stringify(x.under)}` : `${x.loose.map((k) => JSON.stringify(k)).join(', ')} under no tier on "morphemes"`}:\n${x.keys.map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(x.becomes)}`).join('\n')}`,
        )
        .join('\n')}`,
    );
  }
  // A tier on Sentences under another: allowed, said as the screen says it.
  for (const { key, over } of sentencesUnderSentences(files, settings))
    notes.push(
      `${JSON.stringify(key)} is under ${over.map((k) => JSON.stringify(k)).join(' and ')}, and ${over.length > 1 ? `all ${over.length + 1}` : 'both'} are assigned to Sentences. Each sentence will be converted ${over.length > 1 ? `${over.length + 1} times` : 'twice'}.`,
    );
  // A file with no tiers is said as the screen says it, never as one with
  // no tier assigned to Sentences.
  const empty = files.filter((f) => !f.tiers.length);
  for (const f of empty) problems.push(`${f.fileName}: This file has no tiers.`);
  const without = open.length
    ? []
    : filesWithoutSentences(
        files.filter((f) => f.tiers.length),
        settings,
      );
  if (without.length)
    problems.push(`No tier is assigned to Sentences in these files: ${without.join(', ')}`);
  // What every annotation becomes, and the documents written from that.
  const build =
    open.length || without.length || twice.length || empty.length
      ? null
      : buildFromOutcomes(files, settings, {
          mediaByFile: media.byFile,
          mediaTracks: media.tracks,
          recordMediaName,
          keepProperties,
        });
  // The values not read, by tier: those left out, then those not
  // imported, one line for each reason as the screen's rows say them, so
  // no value is counted twice (RP39 M1).
  const { byKey } = build ? countsOf(build.outcomes) : { byKey: new Map() };
  const line = (id, whys) => {
    const of = (c) => whys.reduce((n, why) => n + (c.why[why] ?? 0), 0);
    const rows = [...byKey].filter(([, c]) => of(c));
    return {
      id,
      count: rows.reduce((n, [, c]) => n + of(c), 0),
      tiers: rows.length,
      names: rows.map(([key]) => key).join(', '),
      details: rows.map(([key, c]) => ({ label: key, count: of(c) })),
    };
  };
  const notRead = counted([
    line('tiersOff', ['leftOut', 'notChosen']),
    line('notPlaced', ['noUnit']),
    line('overUnits', ['over']),
    line('otherSpeaker', ['otherSpeaker']),
    line('tooLongValues', ['tooLong']),
    line('notTypes', ['notAType']),
  ]);
  // What the import makes, with nothing written: the converter exports it as
  // it stands, and `send` is what sends it to a server.
  const plan = () => planElanProject(build, name.trim(), { mint });
  return {
    timed: !!build?.documents.some((d) => d.alignments?.length),
    notes,
    notRead,
    problems,
    plan,
    send: { via: 'elan', plan },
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
    send: { via: 'native', archive, name: name.trim() },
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
export const lexiconSetup = (projectName, vocabName) =>
  setupDataFor({ projectName, vocabularies: [{ id: 'new-lexicon', name: vocabName }] });

async function readLexicon(files) {
  if (files.length !== 1) throw new ChoiceError('Choose one word list (.tsv, .csv or .txt).');
  const [table] = files;
  const { rows } = parseTable(decodeText(table.bytes, table.name), table.name);
  if (!rows.length) throw new ChoiceError(`${table.name} holds no rows.`);
  // A .txt is a table only when some row has a separator in it. Running
  // prose or interlinear lines have none, and would read as a list of whole
  // lines, so they are refused. A .tsv or .csv of one column is a list of
  // forms and is read.
  if (/\.txt$/i.test(table.name) && rows.every((r) => r.cells.length === 1)) {
    throw new ChoiceError(
      `${table.name} is not a table: no row has a tab, comma or semicolon. A text file is read only as a word list. Interlinear text is read from FLEx, ELAN, Praat TextGrid, subtitles, CLDF or a Plaid IGT archive.`,
    );
  }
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
    label: message('Lexicon name'),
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
    label: message('Rows above the table, left out'),
    min: 0,
    max: rows.length - 1,
    value: guess.skip,
  });
  if (at.skip !== guess.skip) {
    Object.assign(at, columnsAt(rows, at.skip, fieldNames, humanizeFieldName, { picked: true }));
  }
  const header = answers.take('header', {
    type: 'bool',
    label: message('The first row names the columns'),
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
      label: message('The row under it names them too'),
      value: at.subHeader,
    });
  }
  const targets = [
    { value: FORM, label: message('the form') },
    { value: IGNORE, label: message('don’t import') },
    ...fieldNames.map((f) => ({ value: f, label: f })),
    { value: EXAMPLE, label: message('an example of the entry') },
    { value: EXAMPLE_TRANSLATION, label: message('the translation of the example') },
  ];
  const columns = answers.given('columns', {
    type: 'each',
    label: message('Column contents, by place from 0'),
    items: at.mapping.map((m, i) => ({
      key: String(i),
      label:
        rows[at.skip]?.cells[i] == null
          ? message('Column {n}', { n: i + 1 })
          : String(rows[at.skip].cells[i]),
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
    label: message('The same value on every row, by field'),
    items: fieldNames.map((f) => ({ key: f, label: f })),
    value: {},
  });
  at.caseInsensitive = answers.take('caseInsensitive', {
    type: 'bool',
    label: message('Match forms ignoring capitals'),
    value: guess.caseInsensitive,
  });
  const one = (id, label, values) =>
    answers.take(id, {
      type: 'one',
      label,
      options: values.map((v) => ({ value: v, label: STRATEGY_LABELS[v] })),
      value: guess.strategies[id],
    });
  at.strategies = {
    enrich: one('enrich', message('A row that fills blanks of an entry'), [
      ENRICH_FILL,
      ENRICH_SKIP,
    ]),
    conflict: one('conflict', message('A row that disagrees with an entry'), [
      CONFLICT_SKIP,
      CONFLICT_NEW,
      CONFLICT_OVERWRITE,
    ]),
    ambiguous: one('ambiguous', message('A row that matches several entries'), [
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
    send: { via: 'lexicon', name: name.trim(), lexicon, rows, answers: at, outcome },
  };
}

// ---------------------------------------------------------------------------

/**
 * The import formats, by the id `convert` takes as `from`, with the file
 * extensions each reads. `about`, where a format has it, is a line a page
 * shows under the format's name.
 */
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
    label: 'Word list (.tsv, .csv, .txt), into a vocabulary',
    about:
      'Each row is one word or morpheme with its gloss. The result is a vocabulary in a Plaid IGT archive, not texts.',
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
 * notRead, timed, lexiconOnly, plan, send}`, `send` what the import
 * into a server takes (sendReview in tool/server.js),
 * which gives `{projectId, warnings, notRead, notes?}`. `limits` are the
 * server's (the largest recording it takes).
 */
export function reviewSource(source, { choices = {}, limits = null, mint } = {}) {
  // The ids the plan makes come from `mint`, which the caller passes: the
  // converter's own edge (convert.js) or the import into a server (importFiles
  // in tool/server.js).
  if (typeof mint !== 'function') throw new TypeError('reviewSource needs mint, an id source');
  const answers = new Answers(source.from, choices);
  const review = IMPORTS[source.from].review(source.value, answers, { limits, mint });
  const described = answers.finish();
  return {
    ...review,
    choices: described,
    problems: [...answers.problems, ...review.problems],
  };
}
