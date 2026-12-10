// The identity proof of the CLDF import, the spreadsheet import and Bulk Add
// as plans: the same input imported by the app's code at an earlier commit
// (the engine and the dialog's writes) and planned by this tree's code then
// written, into one private core, must leave the same project. For each case
// it compares the canonical native export, a snapshot with ids masked, the
// warnings, the counts and the audit operations, and fails on any difference
// not listed in EXPECTED with its reason. It is identity.mjs's method for
// the formats whose plans hold vocabularies.
//
// The new side sends each plan as its screen does: a new project through
// runPlannedImport, an addition through ingestStructure.
//
//   node plaid-convert/e2e/identityCldf.mjs --base <sha> [--only <case>] [--real] [--keep]
//
// `--real` adds the real datasets and tables under ~/.plaid_fixtures that
// are there. PLAID_FIDELITY_CORE_URL, PLAID_FIDELITY_TOKEN and
// PLAID_IDENTITY_DB point it at a core that is already up.

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};
// A warning from a tree whose messages are data (src/messages.js) is a
// message, read in English with that tree's own formatMessage. An earlier
// tree's is text already. Loaded only in a side's run, which runs under its
// tree's aliases (plaid-igt/e2e/live/aliases.mjs), so the run needs no
// install of plaid-convert.
const sideMessages = arg('--side') && join(resolve(arg('--side')), 'plaid-convert/src/messages.js');
const { formatMessage } = {
  formatMessage: (x) => x,
  ...(sideMessages && existsSync(sideMessages)
    ? { ...(await import(pathToFileURL(sideMessages).href)) }
    : {}),
};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})/g;
const mask = (s) => String(formatMessage(s)).replace(UUID, '#id').replace(TIME, '#time');

/** The differences that are known, each with why the new path is right. */
const EXPECTED = [
  {
    case: '^(cldf|real-cldf|own|sheet)',
    what: '^audit layer/(assoc|dissoc)-editor-config-pair \\| (Set|Unset) editor config igt/import ',
    why:
      "The import record and the vocabularies' mark: the old path wrote them as setup ran and cleared " +
      'them at the end, a plan of one request writes neither, and one of several writes them in its first ' +
      'request and clears them after its last.',
  },
  {
    case: '^(cldf|real-cldf|own)',
    what: '^audit vocab-item/bulk-merge \\| Update \\d+ vocab items$',
    why:
      'The old engine placed each sense under its headword with a second update once every entry had an ' +
      'id. A plan makes each sense with its parent and order, so it has no such update.',
  },
  {
    case: '^(cldf|real-cldf|own)',
    what: '^audit layer/assoc-editor-config-pair \\| Set editor config igt/fields ',
    why:
      "Setup seeded a new vocabulary's field list and the engine wrote it again merged. A plan makes the " +
      'vocabulary with the merged list, one write.',
  },
  {
    case: '^sheet-two-lexicons-into-lexicon$',
    what: '^warnings$',
    why:
      'An addition now says the project has no vocabulary of that name, where the engine said none "was ' +
      'created", which is true only of a new project (REV-PURE-CLDF nit). Same names, same entries left out.',
  },
  {
    case: '^sheet-lexicon-into-borrowed-as-writer$',
    what: '^(native|snapshot\\.layers\\.\\d+\\.config\\.igt\\.(lexiconField|orthographies)|audit layer/assoc-editor-config-pair \\| Set editor config igt/(lexiconField|orthographies) )',
    why:
      'The scripts made a missing field with its name alone and never listed an orthography. The plan adds ' +
      'a field as the app adds one to an existing project (planNewFields, the ELAN addition): a Word POS ' +
      'field gets the Lexicon field its name proposes, and the orthography the sheet fills is listed on ' +
      'the word layer, so its values show. The Lamkang sheet, all sentence fields, is identical.',
  },
];

// ---------------------------------------------------------------------------
// The cases

const FIX = join(homedir(), '.plaid_fixtures');
const DOCS = join(homedir(), '.claude/projects/-home-lgessler-plaid-main/docs');

/** Real CLDF datasets, by case name, only those present. */
function realDatasets() {
  const out = {};
  const add = (name, path) => {
    if (existsSync(path)) out[name] = path;
  };
  add(
    'real-cldf-kukufia',
    join(FIX, 'demo-2026-11/lanes/IGTC/downloads/kukufia/cldf-Kukufia-cldf.zip'),
  );
  add(
    'real-cldf-komnzo',
    join(FIX, 'demo-2026-11/lanes/IGTC/downloads/project/cldf-Komnzo-cldf.zip'),
  );
  add(
    'real-cldf-natugu',
    join(FIX, 'eval-2026-11/FF/bench-data/fixtures/build/data/igt-natugu.zip'),
  );
  add(
    'real-cldf-lezgi-bench',
    join(FIX, 'eval-2026-11/FF/bench-data/fixtures/build/data/igt-lezgi.zip'),
  );
  add('real-cldf-lezgi-convscope', join(FIX, 'round-2026-12-07/CONVSCOPE/out/lezgi-cldf.zip'));
  add('real-cldf-gitksan', join(FIX, 'round-2026-12-08/CLDFFIX/scratch/gitksan.zip'));
  add('real-cldf-gitksan-plaid-ids', join(FIX, 'round-2026-12-08/REV-CLDFFIX/scratch/gk-ids.zip'));
  add(
    'real-cldf-lamkang-sheet',
    join(DOCS, 'lamkang-verb-suffix-2026-10-24/lmk-verb-suffix-sequences.cldf.zip'),
  );
  // Plaid's own exports of real FLEx projects, in the shape before the CLDF
  // fix (old) and after it (new): lezgi, two more with lexicons and texts,
  // Sena, two small ones and one with no lexicon.
  const exports = join(FIX, 'round-2026-12-08/REV-CLDFFIX/scratch');
  for (const fw of ['fw1', 'fw2', 'fw3', 'fw4', 'fw9', 'fw10', 'fw20']) {
    add(`own-old-${fw}`, join(exports, 'base', fw, 'export.zip'));
    add(`own-new-${fw}`, join(exports, 'repo', fw, 'export.zip'));
  }
  return out;
}

/** Real lexicon tables, by case name: `{table, items}`, `items` a JSON of existing entries or null. */
function realTables() {
  const out = {};
  const perf = join(FIX, 'round-2026-12-07/PERF-CLDF/scratch/real');
  const komnzo = join(FIX, 'demo-2026-11/build/files/Komnzo lexicon.tsv');
  const add = (name, table, items = null) => {
    if (existsSync(table) && (!items || existsSync(items))) out[name] = { table, items };
  };
  add('real-table-komnzo-empty', komnzo);
  add('real-table-komnzo-again', komnzo, join(perf, 'komnzo-items.json'));
  add('real-table-natugu', join(perf, 'natugu/entries.csv'), join(perf, 'natugu-items.json'));
  add('real-table-lezgi', join(perf, 'lezgi/entries.csv'), join(perf, 'lezgi-items.json'));
  add('real-table-komnzo-words', join(perf, 'komnzo-wd.csv'));
  return out;
}

// Vocabularies of several shapes, as `{config?, items}`: items name each
// other by their own keys (`parent: 'h1'`), minted on the way in.
const CLOSED_POS = {
  fields: {
    gloss: { inline: true, role: 'gloss' },
    pos: { inline: true, role: 'pos', tagset: 'POS' },
    morphType: { inline: false },
  },
  tagsets: { POS: { mode: 'closed', values: [{ value: 'n' }, { value: 'v' }] } },
};
const SHAPES = {
  empty: { items: [] },
  homonyms: {
    items: [
      { key: 'p1', form: 'pele', metadata: { gloss: 'sing', homograph: 1 } },
      { key: 'p2', form: 'pele', metadata: { gloss: 'dance', homograph: 2 } },
      { key: 'k1', form: 'kai', metadata: { gloss: 'eat' } },
    ],
  },
  senses: {
    items: [
      { key: 'n1', form: 'nima', metadata: { pos: 'n' } },
      { key: 'n2', form: 'nima', metadata: { gloss: 'hand', parent: 'n1', senseOrder: 1 } },
      { key: 'n3', form: 'nima', metadata: { gloss: 'arm', parent: 'n1', senseOrder: 2 } },
      { key: 't1', form: 'tami', metadata: { gloss: 'fish' } },
    ],
  },
  closed: {
    config: CLOSED_POS,
    items: [{ key: 'm1', form: 'moa', metadata: { gloss: 'bird', pos: 'n' } }],
  },
};
const TABLE = [
  'Form\tGloss\tPOS\tMorph type',
  'pele\tsing\tv\t',
  'pele\tsleep\t\t',
  'pele\t\t\t',
  'kai\teat\tv\troot',
  'kai\tfood\tn\t',
  'nima\thand\t\t',
  'nima\tfinger\tn\t',
  'tami\t\tn\tRoot',
  'moa\tbird\tX\t',
  'loa\twater\tn\tSuffix',
  'loa\twater\tv\t',
  '-ka\tPL\t\tSuffix',
  '\tstray\t\t',
  '',
].join('\n');
const MADE_TABLES = {
  'table-empty': { shape: 'empty' },
  'table-homonyms': { shape: 'homonyms' },
  'table-homonyms-separately': {
    shape: 'homonyms',
    strategies: { enrich: 'fill', conflict: 'new', ambiguous: 'new' },
  },
  'table-homonyms-targeted': { shape: 'homonyms', overrides: { 3: 'fill:2', 4: 'fill:1' } },
  'table-senses': { shape: 'senses' },
  'table-senses-overwrite': {
    shape: 'senses',
    strategies: { enrich: 'skip', conflict: 'overwrite', ambiguous: 'skip' },
  },
  'table-closed-tagset': { shape: 'closed' },
  'table-closed-tagset-capitals': { shape: 'closed', caseInsensitive: true },
};

// The spreadsheet route: a dataset added to a project that exists (made by
// the base dataset's import, the same code on both sides), as the Lamkang
// and Hijazi scripts ran it: the sentence fields the project lacks made
// first, then the CLDF engine into the project.
const SHEETS = {
  'sheet-lake-into-lake': { base: 'cldf-lake', add: 'cldf-lake' },
  'sheet-speaker-into-lake': { base: 'cldf-lake', add: 'cldf-lake-one-text' },
  'sheet-lexicon-into-lexicon': { base: 'cldf-own-lexicon', add: 'cldf-own-lexicon' },
  'sheet-two-lexicons-into-lexicon': { base: 'cldf-own-lexicon', add: 'cldf-own-two-lexicons' },
  // Into a project that borrows its lexicon from another, by a person who
  // maintains the project and only writes in the lexicon's home.
  'sheet-lexicon-into-borrowed-as-writer': {
    base: 'cldf-lake',
    add: 'cldf-own-lexicon',
    borrowFrom: 'cldf-own-lexicon',
    asWriter: true,
  },
};

// ---------------------------------------------------------------------------
// One side

async function runSide(tree, outDir, caseNames, real) {
  const { default: PlaidClient } = await import(`${tree}/plaid-client-js/src/index.js`);
  const fixtures = await import(`${tree}/plaid-convert/test/fixtures.js`);
  const drivers = await import(`${tree}/plaid-igt/e2e/fidelity/drivers.mjs`);
  const { canonicalExport } = await import(`${tree}/plaid-igt/e2e/fidelity/fixedPoint.mjs`);
  const { snapshotProject, stableStringify } = await import(
    `${tree}/plaid-igt/src/fidelity/snapshot.js`
  );
  const { readCldfDataset } = await import(`${tree}/plaid-igt/src/import/cldf/readDataset.js`);
  const buildMod = await import(`${tree}/plaid-igt/src/import/cldf/buildDocuments.js`);
  // The base's engine, or this tree's planner.
  const planned = existsSync(`${tree}/plaid-igt/src/import/cldf/plan.js`)
    ? await import(`${tree}/plaid-igt/src/import/cldf/plan.js`)
    : null;
  const engine = planned ? null : await import(`${tree}/plaid-igt/src/import/cldf/importEngine.js`);
  const { runProjectImport, runPlannedImport } = await import(
    `${tree}/plaid-igt/src/import/runProjectImport.js`
  );
  const ingestMod = await import(`${tree}/plaid-igt/src/import/ingest.js`);
  const { buildCldfDataset } = await import(`${tree}/plaid-igt/src/export/cldf.js`);
  const testFixtures = await import(`${tree}/plaid-igt/src/export/testFixtures.js`);
  const { parseTable } = await import(`${tree}/plaid-igt/src/import/vocabBulk.js`);
  const bulk = await import(`${tree}/plaid-igt/src/import/vocabBulkWrite.js`);
  const { zipSync, strToU8 } = await import(`${tree}/plaid-igt/node_modules/fflate/esm/index.mjs`);
  const { DatabaseSync } = await import('node:sqlite');
  const client = new PlaidClient(
    process.env.PLAID_FIDELITY_CORE_URL,
    process.env.PLAID_FIDELITY_TOKEN,
  );
  const db = new DatabaseSync(process.env.PLAID_IDENTITY_DB, { readOnly: true });

  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (url, opts) => {
    requests += 1;
    return realFetch(url, opts);
  };

  // Our own export of the shared fixture, with `vocabularies`.
  const ownExport = (vocabularies) => {
    const { files } = buildCldfDataset({
      project: { name: 'Fieldwork' },
      languages: {
        object: { name: 'Spanish', glottocode: 'stan1288', iso639P3: 'spa' },
        meta: { name: 'English', iso639P3: 'eng', tag: 'en' },
      },
      documents: [{ igtDoc: testFixtures.makeFixtureDoc() }],
      vocabularies,
      options: {
        glossField: 'Gloss',
        glossScope: 'morpheme',
        translationField: 'Translation',
        commentField: 'Note',
        extras: { sentence: [], word: ['POS'], morpheme: [], orthographies: ['Translit'] },
        speakers: false,
        dictionary: vocabularies.length > 0,
      },
    });
    return zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)])));
  };
  const simpleVocab = (id, name, forms) => ({
    id,
    name,
    config: { igt: { fields: { gloss: {}, pos: {} } } },
    items: forms.map(([form, gloss], i) => ({
      id: `${id}-${i}`,
      form,
      metadata: { gloss, pos: 'N' },
    })),
  });
  // Each made-up dataset, with the screen's options changed by `change`.
  const MADE = {
    'cldf-lake': () => ({ bytes: fixtures.cldf().bytes }),
    'cldf-lake-speaker': () => ({ bytes: fixtures.cldf('x.zip', { speaker: true }).bytes }),
    'cldf-lake-parameters': () => ({ bytes: fixtures.cldf('x.zip', { parameters: true }).bytes }),
    'cldf-lake-word-scope': () => ({
      bytes: fixtures.cldf().bytes,
      change: (o) => ({ ...o, glossScope: 'Word' }),
    }),
    'cldf-lake-per-example': () => ({
      bytes: fixtures.cldf().bytes,
      change: (o) => ({ ...o, groupBy: buildMod.PER_EXAMPLE }),
    }),
    'cldf-lake-one-text': () => ({
      bytes: fixtures.cldf('x.zip', { speaker: true }).bytes,
      change: (o) => ({
        ...o,
        groupBy: buildMod.SINGLE_TEXT,
        customColumns: {
          ...o.customColumns,
          Speaker: buildMod.columnMapping(o.customColumns.Speaker, 'Speaker', 'Sentence'),
        },
      }),
    }),
    'cldf-own-plain': () => ({ bytes: ownExport([]) }),
    'cldf-own-lexicon': () => ({
      bytes: ownExport([
        simpleVocab('v1', 'Lexicon', [
          ['perro', 'dog'],
          ['gato', 'cat'],
        ]),
      ]),
    }),
    'cldf-own-multilingual': () => ({ bytes: ownExport([testFixtures.makeMultilingualVocab()]) }),
    'cldf-own-two-lexicons': () => ({
      bytes: ownExport([
        simpleVocab('v1', 'Nouns', [['perro', 'dog']]),
        simpleVocab('v2', 'Verbs', [
          ['comer', 'eat'],
          ['comer', 'dine'],
        ]),
      ]),
    }),
  };
  const datasets = real ? realDatasets() : {};
  const tables = real ? realTables() : {};

  const record = async (out, projectId) => {
    const ex = await drivers.exportProject(client, projectId, 'native');
    out.native = [...canonicalExport(ex.bytes, ex.filename)].sort().map(mask);
    out.snapshot = JSON.parse(mask(stableStringify(await snapshotProject(client, projectId))));
    out.audit = db
      .prepare(
        `SELECT o.op_type AS type, o.description, g.kind, g.message,
                (SELECT count(*) FROM audit_writes a WHERE a.op_id = o.id) AS writes
           FROM operations o LEFT JOIN operation_groups g ON g.id = o.group_id
          WHERE o.project_id = ? ORDER BY o.ts, o.id`,
      )
      .all(projectId)
      .map((r) => ({
        ...r,
        description: mask(r.description ?? ''),
        message: mask(r.message ?? ''),
      }));
    await client.projects.delete(projectId);
  };

  // ---- CLDF: the screen's run on the base, the plan written on this tree.
  const importCldf = async (name, bytes, change) => {
    const dataset = readCldfDataset(bytes);
    const options = (change ?? ((o) => o))(buildMod.deriveImportOptions(dataset), dataset);
    const build = buildMod.buildCldfDocuments(dataset, options);
    if (!build.documents.length) throw new Error('The dataset holds no examples to import.');
    if (!planned) {
      const { projectId, result } = await runProjectImport({
        client,
        kind: engine.CLDF_IMPORT_KIND,
        source: engine.cldfSource(dataset),
        setupData: engine.deriveSetupData(build, name),
        run: ({ projectId: id, shouldStop }) =>
          engine.runCldfImport({ client, projectId: id, build, shouldStop }),
      });
      return { projectId, warnings: result.warnings, notes: [`imported ${result.imported}`] };
    }
    // As the screen sends it: one document a request, the record in the
    // first and cleared after the last.
    const { projectId, result } = await runPlannedImport({
      client,
      kind: planned.CLDF_IMPORT_KIND,
      source: planned.cldfSource(dataset),
      structure: planned.planCldfProject(build, name),
      operation: planned.CLDF_OPERATION,
      limits: ingestMod.ingestLimitsFor(await client.server.limits()),
    });
    return { projectId, warnings: result.warnings, notes: [`imported ${result.imported}`] };
  };

  // ---- Bulk Add: a project with a vocabulary of a shape, made the same way
  // on both sides, then the table added as the dialog adds it.
  const vocabularyOf = async (name, shape) => {
    const project = await client.projects.create(`identity ${name}`);
    const vocab = await client.vocabLayers.create(project.id, 'Lexicon');
    const config = shape.config ?? {
      fields: {
        gloss: { inline: true, role: 'gloss' },
        pos: { inline: true, role: 'pos' },
        definition: { inline: false, role: 'definition' },
        morphType: { inline: false },
      },
    };
    for (const [key, value] of Object.entries(config)) {
      await client.vocabLayers.setConfig(vocab.id, 'igt', key, value);
    }
    const ids = new Map();
    const { uuidv7 } = await import(`${tree}/plaid-client-js/src/index.js`);
    for (const it of shape.items) ids.set(it.key, uuidv7());
    const specs = shape.items.map((it) => ({
      id: ids.get(it.key),
      vocabLayerId: vocab.id,
      form: it.form,
      metadata: Object.fromEntries(
        Object.entries(it.metadata || {}).map(([k, v]) => [
          k,
          k === 'parent' ? (ids.get(v) ?? null) : v,
        ]),
      ),
    }));
    for (let i = 0; i < specs.length; i += 500) {
      await client.vocabItems.bulkCreate(specs.slice(i, i + 500));
    }
    return { projectId: project.id, vocabId: vocab.id };
  };
  const shapeFromItems = (path) => {
    const { items } = JSON.parse(readFileSync(path, 'utf8'));
    return { items: items.map((it) => ({ key: it.id, form: it.form, metadata: it.metadata })) };
  };
  const addTable = async (name, kase) => {
    const { projectId, vocabId } = await vocabularyOf(name, kase.shape);
    const before = requests;
    const t0 = performance.now();
    const vocabulary = await client.vocabLayers.get(vocabId, true);
    const { rows } = parseTable(kase.text, kase.fileName);
    const fieldNames = bulk.bulkAddFieldNames(bulk.vocabularyTargets(vocabulary).fields);
    const answers = {
      ...bulk.bulkAddDefaults(rows, fieldNames),
      ...(kase.strategies ? { strategies: kase.strategies } : {}),
      ...(kase.caseInsensitive ? { caseInsensitive: true } : {}),
    };
    const overrides = kase.overrides ?? {};
    // The dialog's own run on each side: its writes on the base, its plan
    // sent through the shared sending code on this tree.
    const done = await bulk.bulkAddTable(client, { vocabulary, rows, answers, overrides });
    const counts = {
      created: done.created,
      updated: done.updated,
      ...(done.plan.review?.counts ?? done.plan.counts),
    };
    return {
      projectId,
      seconds: (performance.now() - t0) / 1000,
      requests: requests - before,
      notes: [JSON.stringify(counts)],
    };
  };
  const tableCases = {
    ...Object.fromEntries(
      Object.entries(MADE_TABLES).map(([n, k]) => [
        n,
        () => ({ ...k, shape: SHAPES[k.shape], text: TABLE, fileName: 'table.tsv' }),
      ]),
    ),
    'table-converter-fixture': () => {
      const f = fixtures.lexiconTsv();
      return { shape: SHAPES.empty, text: new TextDecoder().decode(f.bytes), fileName: f.name };
    },
    ...Object.fromEntries(
      Object.entries(tables).map(([n, t]) => [
        n,
        () => ({
          shape: t.items ? shapeFromItems(t.items) : SHAPES.empty,
          text: readFileSync(t.table, 'utf8'),
          fileName: t.table,
        }),
      ]),
    ),
  };

  // ---- The spreadsheet route: a dataset added to a project that exists.
  const { missingFields } = await import(`${tree}/plaid-igt/src/import/elan/fieldTargets.js`);
  const { queueNewField } = await import(`${tree}/plaid-igt/src/domain/igtConstraints.js`);
  const {
    findSentenceTokenLayer,
    findWordTokenLayer,
    findMorphemeTokenLayer,
    findBaselineTextLayer,
  } = await import(`${tree}/plaid-igt/src/domain/igtConfig.js`);
  const sheetData = (key) => {
    if (key === 'real-cldf-lamkang-sheet') {
      // As lmk.mjs built it: every column CLDF has no term for, a sentence
      // field of its own name, and the texts by Text_ID.
      const bytes = readFileSync(datasets[key]);
      return {
        bytes,
        change: (o, dataset) => ({
          ...o,
          groupBy: 'Text_ID',
          customColumns: Object.fromEntries(
            buildMod
              .customColumnChoices(dataset)
              .filter((c) => c.name !== 'Text_ID')
              .map((c) => [c.name, { scope: 'Sentence', name: c.name, enabled: true }]),
          ),
        }),
      };
    }
    return MADE[key]();
  };
  const addSheet = async (name, kase) => {
    const baseData = sheetData(kase.base);
    const made = await importCldf(
      `identity ${name}`,
      new Uint8Array(baseData.bytes),
      baseData.change,
    );
    const projectId = made.projectId;
    // A lexicon borrowed from a project of its own, and the person who adds.
    let homeId = null;
    let as = client;
    if (kase.borrowFrom) {
      const homeData = sheetData(kase.borrowFrom);
      homeId = (
        await importCldf(`identity ${name} home`, new Uint8Array(homeData.bytes), homeData.change)
      ).projectId;
      const [vocab] = (await client.projects.get(homeId)).vocabs;
      await client.projects.linkVocab(projectId, vocab.id);
    }
    if (kase.asWriter) {
      const email = 'identity-writer@example.com';
      const exists = await client.users.get(email).then(
        () => true,
        () => false,
      );
      if (!exists) await client.users.create(email, 'identity-writer-pass', false);
      await client.projects.addMaintainer(projectId, email);
      if (homeId) await client.projects.addWriter(homeId, email);
      as = await PlaidClient.login(
        process.env.PLAID_FIDELITY_CORE_URL,
        email,
        'identity-writer-pass',
      );
    }
    const data = sheetData(kase.add);
    const dataset = readCldfDataset(new Uint8Array(data.bytes));
    const options = (data.change ?? ((o) => o))(buildMod.deriveImportOptions(dataset), dataset);
    const build = buildMod.buildCldfDocuments(dataset, options);
    const before = requests;
    const t0 = performance.now();
    let warnings;
    if (!planned?.planCldfAddition) {
      let project = await as.projects.get(projectId);
      const missing = missingFields(project, build.schema.fields);
      if (missing.length) {
        const tl = findBaselineTextLayer(project.textLayers);
        const parentOf = {
          Sentence: findSentenceTokenLayer(tl.tokenLayers).id,
          Word: findWordTokenLayer(tl.tokenLayers).id,
          Morpheme: findMorphemeTokenLayer(tl.tokenLayers).id,
        };
        await as.batched((b) => {
          for (const f of missing) {
            queueNewField(b, parentOf[f.scope], { name: f.name, scope: f.scope }, project.config);
          }
        });
        project = await as.projects.get(projectId);
      }
      engine.resolveTargets(project, build);
      const result = await engine.runCldfImport({ client: as, projectId, build });
      warnings = result.warnings;
    } else {
      const project = await as.projects.get(projectId);
      // Each vocabulary as read, for the time the plan carries.
      const vocabularies = [];
      for (const v of project.vocabs || []) vocabularies.push(await as.vocabLayers.get(v.id));
      // Fresh ids, as the app mints them. A base whose planner minted its
      // own takes the same.
      const { uuidv7 } = await import(`${tree}/plaid-client-js/src/index.js`);
      const plan = planned.planCldfAddition(build, { project, vocabularies }, { mint: uuidv7 });
      const done = await ingestMod.ingestStructure(as, plan, {
        operation: planned.CLDF_OPERATION,
      });
      warnings = [...plan.warnings.map((w) => w.text), ...done.warnings];
    }
    return {
      projectId,
      homeId,
      seconds: (performance.now() - t0) / 1000,
      requests: requests - before,
      warnings: warnings.map(mask),
      notes: [],
    };
  };
  const sheets = {
    ...SHEETS,
    ...(datasets['real-cldf-lamkang-sheet']
      ? {
          'sheet-real-lamkang-into-lake': { base: 'cldf-lake', add: 'real-cldf-lamkang-sheet' },
          'sheet-real-lamkang-again': {
            base: 'real-cldf-lamkang-sheet',
            add: 'real-cldf-lamkang-sheet',
          },
        }
      : {}),
  };

  for (const name of caseNames) {
    const out = { name };
    try {
      if (tableCases[name]) {
        const done = await addTable(name, tableCases[name]());
        Object.assign(out, done, { warnings: [] });
        await record(out, done.projectId);
      } else if (sheets[name]) {
        const { homeId, ...done } = await addSheet(name, sheets[name]);
        Object.assign(out, done);
        await record(out, done.projectId);
        // The borrowed lexicon's entries, as its home holds them.
        if (homeId) {
          const home = await client.projects.get(homeId);
          const v = await client.vocabLayers.get(home.vocabs[0].id, true);
          out.homeVocabulary = JSON.parse(
            mask(stableStringify(v.items.map((it) => ({ form: it.form, metadata: it.metadata })))),
          );
          await client.projects.delete(homeId);
        }
      } else {
        const made = MADE[name]?.() ?? (datasets[name] && { bytes: readFileSync(datasets[name]) });
        if (!made) continue;
        const before = requests;
        const t0 = performance.now();
        const imported = await importCldf(
          `identity ${name}`,
          new Uint8Array(made.bytes),
          made.change,
        );
        out.seconds = (performance.now() - t0) / 1000;
        out.requests = requests - before;
        out.warnings = imported.warnings.map(mask);
        out.notes = imported.notes;
        await record(out, imported.projectId);
      }
    } catch (e) {
      out.refused = mask(e.message);
    }
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out, null, 1));
    console.log(
      `  ${name}: ${out.refused ? `refused (${out.refused.slice(0, 120)})` : `${out.seconds?.toFixed(1)} s, ${out.requests} requests`}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Comparing the sides

const auditTally = (ops) => {
  const t = {};
  for (const o of ops || []) {
    // The group (its kind and label) is left out: a plan files every write
    // under one import operation, where the old path made the project under
    // setup's and the rest under the import's.
    const k = `${o.type} | ${o.description.replace(/"[^"]*"/g, '"…"')}`;
    t[k] = (t[k] ?? 0) + o.writes;
  }
  return t;
};

function compareCase(name, a, b) {
  const diffs = [];
  const add = (what, detail) => diffs.push({ name, what, detail });
  if (a.refused || b.refused) {
    if (a.refused !== b.refused)
      add('refused', `base ${a.refused ?? 'imported'} / new ${b.refused ?? 'imported'}`);
    return diffs;
  }
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const show = (x) => String(JSON.stringify(x)).slice(0, 300);
  if (!same(a.warnings, b.warnings)) {
    const sorted = (w) => [...(w || [])].sort();
    add(
      same(sorted(a.warnings), sorted(b.warnings)) ? 'warnings-order' : 'warnings',
      `base ${show(a.warnings)} / new ${show(b.warnings)}`,
    );
  }
  if (!same(a.notes, b.notes)) add('notes', `base ${show(a.notes)} / new ${show(b.notes)}`);
  if (!same(a.native, b.native)) {
    const x = new Set(a.native);
    const y = new Set(b.native);
    const only = (p, q) => [...p].filter((l) => !q.has(l)).slice(0, 5);
    add(
      'native',
      `only base ${JSON.stringify(only(x, y))} / only new ${JSON.stringify(only(y, x))}`,
    );
  }
  if (!same(a.snapshot, b.snapshot)) {
    let shown = 0;
    const walk = (p, q, path = '') => {
      if (same(p, q) || shown > 20) return;
      if (p && q && typeof p === 'object' && typeof q === 'object') {
        for (const k of new Set([...Object.keys(p), ...Object.keys(q)]))
          walk(p[k], q[k], `${path}.${k}`);
        return;
      }
      shown += 1;
      add(
        `snapshot${path}`,
        `base ${JSON.stringify(p)?.slice(0, 160)} / new ${JSON.stringify(q)?.slice(0, 160)}`,
      );
    };
    walk(a.snapshot, b.snapshot);
  }
  // Rows written per kind of write, each kind that differs its own
  // difference, so a known regrouping is listed by kind and a changed count
  // of any other kind is not.
  const ta = auditTally(a.audit);
  const tb = auditTally(b.audit);
  for (const k of [...new Set([...Object.keys(ta), ...Object.keys(tb)])].sort()) {
    if (ta[k] !== tb[k]) add(`audit ${k}`, `${ta[k] ?? 0} -> ${tb[k] ?? 0}`);
  }
  if (!same(a.homeVocabulary, b.homeVocabulary)) {
    add('home vocabulary', `base ${show(a.homeVocabulary)} / new ${show(b.homeVocabulary)}`);
  }
  return diffs;
}

// ---------------------------------------------------------------------------
// The runner

const NODE = process.execPath;

function linkModules(from, to) {
  for (const pkg of ['plaid-igt', 'plaid-client-js', 'plaid-ui', 'plaid-convert', 'plaid-ud']) {
    const src = join(from, pkg, 'node_modules');
    const dst = join(to, pkg, 'node_modules');
    if (!existsSync(src) || existsSync(dst) || !existsSync(join(to, pkg))) continue;
    mkdirSync(dst);
    for (const e of readdirSync(src)) {
      if (e === '@larc-iu') continue;
      symlinkSync(join(src, e), join(dst, e));
    }
    if (existsSync(join(src, '@larc-iu'))) {
      mkdirSync(join(dst, '@larc-iu'));
      symlinkSync('../../../plaid-client-js', join(dst, '@larc-iu', 'plaid-client'));
      symlinkSync('../../../plaid-ui', join(dst, '@larc-iu', 'plaid-ui'));
    }
  }
}

function side(tree, outDir, cases, real) {
  mkdirSync(outDir, { recursive: true });
  const r = spawnSync(
    NODE,
    [
      '--max-old-space-size=6144',
      '--no-warnings',
      '--import',
      join(tree, 'plaid-igt/e2e/live/aliases.mjs'),
      fileURLToPath(import.meta.url),
      '--side',
      tree,
      '--out',
      outDir,
      '--cases',
      JSON.stringify(cases),
      ...(real ? ['--real'] : []),
    ],
    { stdio: 'inherit', env: process.env, cwd: join(tree, 'plaid-igt') },
  );
  if (r.status !== 0) throw new Error(`the side in ${tree} failed`);
}

async function runAll() {
  const base = arg('--base');
  if (!base) throw new Error('--base <commit> is required');
  const only = arg('--only');
  const real = process.argv.includes('--real');
  const keep = process.argv.includes('--keep');
  const scratch = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'plaid-identity-cldf-'));
  const baseTree = join(scratch, 'base');
  const git = (...a) => {
    const r = spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  git('worktree', 'add', '--detach', baseTree, base);
  linkModules(REPO, baseTree);
  let core = null;
  try {
    if (!process.env.PLAID_FIDELITY_CORE_URL) {
      const { coreForRun } = await import('../../plaid-igt/e2e/fidelity/core.mjs');
      core = await coreForRun({});
      process.env.PLAID_FIDELITY_CORE_URL = core.url;
      process.env.PLAID_FIDELITY_TOKEN = core.client.token;
      process.env.PLAID_IDENTITY_DB = join(core.dir, 'plaid.db');
    }
    const names = [
      'cldf-lake',
      'cldf-lake-speaker',
      'cldf-lake-parameters',
      'cldf-lake-word-scope',
      'cldf-lake-per-example',
      'cldf-lake-one-text',
      'cldf-own-plain',
      'cldf-own-lexicon',
      'cldf-own-multilingual',
      'cldf-own-two-lexicons',
      ...Object.keys(MADE_TABLES),
      'table-converter-fixture',
      ...Object.keys(SHEETS),
      ...(real ? [...Object.keys(realDatasets()), ...Object.keys(realTables())] : []),
      ...(real && realDatasets()['real-cldf-lamkang-sheet']
        ? ['sheet-real-lamkang-into-lake', 'sheet-real-lamkang-again']
        : []),
    ].filter((n) => !only || new RegExp(only).test(n));
    console.log(`base ${base}`);
    side(baseTree, join(scratch, 'out-base'), names, real);
    console.log('new');
    side(REPO, join(scratch, 'out-new'), names, real);
    const all = [];
    const timings = [];
    for (const n of names) {
      const fa = join(scratch, 'out-base', `${n}.json`);
      const fb = join(scratch, 'out-new', `${n}.json`);
      if (!existsSync(fa) || !existsSync(fb)) continue;
      const a = JSON.parse(readFileSync(fa, 'utf8'));
      const b = JSON.parse(readFileSync(fb, 'utf8'));
      timings.push({ name: n, base: [a.seconds, a.requests], new: [b.seconds, b.requests] });
      all.push(...compareCase(n, a, b));
    }
    let unlisted = 0;
    for (const d of all) {
      const known = EXPECTED.find(
        (e) => new RegExp(e.case).test(d.name) && new RegExp(e.what).test(d.what),
      );
      if (!known) unlisted += 1;
      console.log(`${known ? 'KNOWN' : 'DIFF '} ${d.name} ${d.what}: ${d.detail}`);
    }
    for (const t of timings) {
      console.log(
        `time ${t.name}: base ${t.base[0]?.toFixed(1)} s ${t.base[1]} requests, new ${t.new[0]?.toFixed(1)} s ${t.new[1]} requests`,
      );
    }
    console.log(
      `identity (CLDF, tables): ${timings.length} cases, ${unlisted} unlisted differences (${scratch})`,
    );
    process.exitCode = unlisted ? 1 : 0;
  } finally {
    if (core) await core.stop();
    git('worktree', 'remove', '--force', baseTree);
    if (!keep) rmSync(scratch, { recursive: true, force: true });
  }
}

if (arg('--side')) {
  await runSide(
    arg('--side'),
    arg('--out'),
    JSON.parse(arg('--cases')),
    process.argv.includes('--real'),
  );
} else {
  await runAll();
}
