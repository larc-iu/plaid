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
} from './igt/import/flex/choices.js';
import { readCldfDataset } from './igt/import/cldf/readDataset.js';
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
  adoptBatch,
  chooseNearMiss,
  emptySession,
  partitionPicked,
  readAnnotationFile,
  sessionBuild,
  notChosenOf,
  sessionProblems,
  setName,
  setRole,
  setTextFrom,
  TEXT_FROM,
  undecidedNearMisses,
} from './igt/import/elan/session.js';
import { nodeLabel, ROLES } from './igt/import/elan/schema.js';
import { matchMediaFiles, mixesTracks } from './igt/import/elan/buildDocuments.js';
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
import { decodeText } from './ui/lib/textFile.js';
import { Answers, ChoiceError } from './choices.js';
import { configAsRead } from './planReads.js';
import { joined, message } from './messages.js';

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
    { id: 'liftEntries', count: source.liftEntries },
  ]);
  return {
    timed: chosen.documents.some((d) => d.alignments?.length),
    notes,
    notRead,
    problems: [],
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

const ROLE_LABELS = {
  [ROLES.OFF]: message('Don’t import'),
  [ROLES.UTTERANCE]: message('Sentences'),
  [ROLES.ALIGNMENT]: message('Times only'),
  [ROLES.WORD]: message('Words'),
  [ROLES.MORPHEME]: message('Morphemes'),
  [ROLES.MORPH_TYPE]: message('Morpheme type'),
  [ROLES.SENTENCE_FIELD]: message('Sentence field'),
  [ROLES.WORD_FIELD]: message('Word field'),
  [ROLES.MORPH_FIELD]: message('Morpheme field'),
  [ROLES.ORTHOGRAPHY]: message('Orthography'),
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
    label: message('Columns CLDF has no term for: place for each'),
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
    label: message('Columns CLDF has no term for: the field each becomes'),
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
    send: { via: 'cldf', dataset, build, name: name.trim() },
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

/** The row of session `s` holding the tier `ref` (schema.js refOf). */
const nodeWith = (s, ref) => s.comparison.nodes.find((n) => n.refs.includes(ref));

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
    label: message(
      'Tier names that read alike: one tier (merged under the name given) or two (separate)',
    ),
    items: s.nearMissGroups.map((g) => ({
      key: g.fold,
      label: g.names.join(' / '),
      options: [
        { value: null, label: message('Not decided') },
        { value: 'separate', label: message('Different tiers, keep both') },
        ...(g.mergeable
          ? g.names.map((n) => ({
              value: n,
              label: message('Same tier, as “{name}”', { name: n }),
            }))
          : []),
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

  const name = answers.take('name', nameChoice(ELAN_PROJECT_NAME));

  const nodes = before.comparison.nodes;
  const total = before.files.length;
  // A row in some files only names them, and a row that holds its tier in
  // some files while other rows hold it in others names those rows.
  const rows = nodes.map((n) => ({
    key: n.key,
    label: nodeLabel(n),
    about: {
      parent: n.parentKey ?? null,
      stereotype: n.stereotype ?? null,
      annotations: n.annotationCount,
      filled: n.filledCount,
      participants: n.participants,
      fileCount: n.fileCount ?? null,
      ...(n.files.length < total ? { files: n.files } : {}),
      ...(n.otherCount ? { others: n.others, otherCount: n.otherCount } : {}),
    },
  }));
  // Each tier's value is what the files' structure sets it to, null where
  // it says nothing (session.js presetRoles): nothing is suggested, and the
  // import waits for every tier not chosen.
  const rolesGiven = answers.given('roles', {
    type: 'each',
    label: message('What each tier becomes'),
    items: rows.map((r) => ({
      ...r,
      options: [
        { value: null, label: message('Not chosen') },
        ...Object.values(ROLES).map((v) => ({ value: v, label: ROLE_LABELS[v] })),
      ],
    })),
    value: before.roles,
  });
  // Not chosen is no answer: a tier given back as null is what the structure
  // then sets it to, or waits, as one left out of the answers does.
  const roles = Object.fromEntries(Object.entries(rolesGiven).filter(([, v]) => v != null));
  const names = answers.given('fieldNames', {
    type: 'each',
    label: message(
      'The field or orthography each tier becomes, and the field a sentence tier keeps its values in when its text is from its words',
    ),
    items: rows.map(({ key, label }) => ({ key, label })),
    value: before.fieldNames,
    name: true,
  });
  const tierOf = new Map(nodes.map((n) => [n.key, n.refs[0]]));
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
    const key = keyNow(n.key);
    // An answer the structure already gives is still the person's: it holds
    // whatever the rows above it are then set to.
    if (s.roles[key] !== roles[n.key] || !s.rolesChosen.has(key)) {
      s = setRole(s, key, roles[n.key]);
    }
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
  // Every tier still not chosen, named, and how to choose it.
  const open = [...notChosenOf(s)];
  if (open.length) {
    const named = s.comparison.nodes.filter((n) => open.includes(n.key));
    problems.push(
      `Choose what each of these tiers becomes, as choice "roles" by tier key, such as {"roles": {"value": {${JSON.stringify(named[0].key)}: "utterance"}}} (the values are ${Object.values(
        ROLES,
      )
        .map((v) => JSON.stringify(v))
        .join(
          ', ',
        )}): ${named.map((n) => `${JSON.stringify(nodeLabel(n))} (${JSON.stringify(n.key)})`).join(', ')}. A tier under one given the sentences may then be set by the files' structure.`,
    );
  }
  // Where the text of each tier set to the sentences comes from: its own
  // annotations, or its words joined. The fixed rule takes the words only in
  // a file whose annotations of the tier are all blank.
  const textFromSpec = (values) => ({
    type: 'each',
    label: message('Where the text of each sentence tier comes from'),
    items: s.comparison.nodes
      .filter((n) => s.roles[n.key] === ROLES.UTTERANCE)
      .map((n) => ({
        key: n.key,
        label: nodeLabel(n),
        options: [
          { value: TEXT_FROM.TIER, label: message('Text from this tier') },
          { value: TEXT_FROM.WORDS, label: message('Text from the words') },
        ],
      })),
    value: values,
  });
  const textFrom = answers.given('textFrom', textFromSpec({}));
  for (const [key, from] of Object.entries(textFrom)) s = setTextFrom(s, key, from);
  problems.push(...sessionProblems(s));

  const recordMediaName = answers.take('recordMediaName', {
    type: 'bool',
    label: message('Record each recording’s file name in its document'),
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
  if (media.unmatched?.length) {
    notes.push(`No file names these recordings: ${media.unmatched.map((f) => f.name).join(', ')}`);
  }

  const build = problems.length ? null : sessionBuild(s, { media, recordMediaName });
  answers.settle(
    'textFrom',
    Object.fromEntries(
      textFromSpec({}).items.map(({ key }) => [
        key,
        build?.textFrom[key]?.value ?? s.textFrom[key] ?? TEXT_FROM.TIER,
      ]),
    ),
  );
  // The tiers given no role, by their values, as the review screen counts them.
  const skipped = build?.stats.skipped ?? [];
  const replaced = build?.stats.keptReplaced ?? { values: 0, fields: [] };
  const notRead = counted([
    {
      id: 'tiersOff',
      count: skipped.reduce((n, t) => n + t.values, 0),
      tiers: skipped.length,
      details: skipped.map((t) => ({ label: t.label, count: t.values })),
    },
    // A sentence tier's value kept as a field that a field tier of the same
    // name has a value for too: the field tier's is imported.
    { id: 'keptReplaced', count: replaced.values, fields: replaced.fields.length },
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
