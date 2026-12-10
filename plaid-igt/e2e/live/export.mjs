// Live e2e for the export feature (scratchpad-convention: disposable).
// Imports a small slice of the Lezgi .fwbackup into a fresh project (same
// flow as import-flex.mjs), then drives runExport — plain text + FLEx
// (.flextext + .lift) at project scope, plus a single-document export — and
// verifies the archives: zip entries, XML well-formedness (saxes), spot-checked
// content, vocab TSV row count vs the lexicon.
//
//   node --import ./e2e/live/aliases.mjs e2e/live/export.mjs [--keep]
//
// The project is deleted at the end unless --keep is given.

import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';
import { makeClient } from '../bugbash/harness.mjs';
import { readFwbackup } from '../../src/import/flex/fwbackup.js';
import { parseFwdata } from '../../src/import/flex/fwdataParser.js';
import { buildDocuments } from '../../src/import/flex/buildDocuments.js';
import { runFlexImport } from '../../src/import/flex/run.js';
import { discoverExportLayers } from '../../src/export/exportLayers.js';
import { newPreset } from '../../src/export/presets.js';
import { runExport } from '../../src/export/runExport.js';
import { fixture } from '../../src/test/fixturesDir.js';
import { formatMessage } from '../../../plaid-convert/src/messages.js';

const BACKUP = fixture('lezgi.fwbackup');
const KEEP = process.argv.includes('--keep');

const failures = [];
const check = (cond, label, detail = '') => {
  console.log(`${cond ? '  ok ' : 'FAIL '} ${label}${cond ? '' : `  ${detail}`}`);
  if (!cond) failures.push(label);
};

const parseXml = (xml, label) => {
  const parser = new SaxesParser();
  let error = null;
  parser.on('error', (e) => {
    error = e;
  });
  parser.write(xml).close();
  check(!error, `${label} is well-formed XML`, String(error ?? ''));
};

const decode = (u8) => new TextDecoder().decode(u8);

const client = makeClient();
const t0 = Date.now();

// ---- import a small Lezgi slice (3 smallest texts) ----
const { xml } = readFwbackup(new Uint8Array(readFileSync(BACKUP)));
const ir = parseFwdata(xml);
const build = buildDocuments(ir);
build.documents = [...build.documents].sort((a, b) => a.words.length - b.words.length).slice(0, 3);
const projectName = `export-e2e-${Date.now() % 1e7}`;
// Planned and sent as the import screen does, an orthography renamed.
const run = await runFlexImport({
  client,
  source: { format: 'fwbackup', ir, build },
  choices: {
    projectName,
    orthographyNames: { 'lez-Qaaa-AZ-x-Tran-lat': 'Translit' },
    lexicon: { name: `${projectName} Lexicon` },
  },
});
const projectId = run.projectId;
const vocabId = run.plan.project.vocabs[0].id;

try {
  console.log(`\nimported in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const project = await client.projects.get(projectId);
  const layers = discoverExportLayers(project);
  check(
    layers.orthographies.includes('Translit'),
    'discovered Translit orthography',
    JSON.stringify(layers),
  );
  check(
    layers.morphFields.includes('Gloss (en)'),
    'discovered morpheme Gloss field',
    JSON.stringify(layers),
  );
  check(
    layers.sentFields.some((f) => /translation/i.test(f)),
    'discovered sentence translation field',
    JSON.stringify(layers),
  );

  // ---- plain text, project scope, with vocab TSVs ----
  const plainPreset = { ...newPreset('plaintext', layers, 'e2e plain'), includeVocabularies: true };
  const plain = await runExport({
    client,
    project,
    preset: plainPreset,
    scope: { type: 'project' },
    onProgress: ({ done, total, name }) =>
      name && console.log(`  plain ${done + 1}/${total} ${name}`),
  });
  check(
    plain.warnings.length === 0,
    'plain export has no warnings',
    plain.warnings.map(formatMessage).join('; '),
  );
  check(plain.filename.endsWith('-export.zip'), 'plain export is a zip', plain.filename);
  const plainEntries = unzipSync(new Uint8Array(await plain.blob.arrayBuffer()));
  const plainDocs = Object.keys(plainEntries).filter((p) => p.startsWith('documents/'));
  const tsvs = Object.keys(plainEntries).filter((p) => p.startsWith('vocabularies/'));
  check(plainDocs.length === 3, 'zip has 3 document .txt files', JSON.stringify(plainDocs));
  check(
    plainDocs.every((p) => p.endsWith('.txt')),
    'plain entries end in .txt',
    JSON.stringify(plainDocs),
  );
  check(tsvs.length === 1, 'zip has 1 vocabulary TSV', JSON.stringify(tsvs));

  const someText = decode(plainEntries[plainDocs[0]]);
  check(/\(\d+\)/.test(someText), 'plain text has sentence numbering');
  check(/Translation \(en\): /.test(someText), 'plain text carries a translation line');

  const vocab = await client.vocabLayers.get(vocabId, true);
  const tsvLines = decode(plainEntries[tsvs[0]]).trimEnd().split('\n');
  check(
    tsvLines.length === (vocab.items?.length ?? 0) + 1,
    `vocab TSV rows = items + header (${(vocab.items?.length ?? 0) + 1})`,
    `got ${tsvLines.length}`,
  );
  check(tsvLines[0].startsWith('Form\t'), 'vocab TSV header starts with Form', tsvLines[0]);

  // ---- flextext, project scope ----
  const flexPreset = newPreset('flextext', layers, 'e2e flex');
  flexPreset.options.langs.baseline = 'lez';
  const flex = await runExport({
    client,
    project,
    preset: flexPreset,
    scope: { type: 'project' },
    onProgress: ({ done, total, name }) =>
      name && console.log(`  flex ${done + 1}/${total} ${name}`),
  });
  // The one warning is H5-7's count of untyped morphemes in longer words
  // (1761cbfdc): the slice holds one, "вушата" before the suffix "-ни" in
  // text 14, whose FLEx bundle has a form and no morph, so FLEx itself gives it
  // no type. Anything else is a fault.
  // A warning is a message (plaid-convert/src/messages.js), read in English.
  const flexSaid = flex.warnings.map(formatMessage);
  check(
    JSON.stringify(flexSaid) ===
      JSON.stringify([
        '1 morpheme in words of two or more morphemes has no type. FLEx reads it as a stem unless its entry carries a morph type.',
      ]),
    'flextext export warns only of the one untyped morpheme',
    flexSaid.join('; '),
  );
  const flexEntries = unzipSync(new Uint8Array(await flex.blob.arrayBuffer()));
  const flexPaths = Object.keys(flexEntries);
  const flexDocs = flexPaths.filter((p) => p.endsWith('.flextext'));
  check(flexDocs.length === 1, 'the whole corpus is ONE .flextext', JSON.stringify(flexPaths));
  const liftPath = flexPaths.find((p) => p.endsWith('.lift'));
  const rangesPath = flexPaths.find((p) => p.endsWith('.lift-ranges'));
  check(!!liftPath, 'zip carries the lexicon as .lift', JSON.stringify(flexPaths));
  check(!!rangesPath, 'zip carries the .lift-ranges sidecar', JSON.stringify(flexPaths));
  check(flexPaths.includes('README.txt'), 'zip carries the import-order README');
  // The .lift and its ranges have to be siblings under one stem for FLEx.
  check(
    !!liftPath && rangesPath === `${liftPath.slice(0, -'.lift'.length)}.lift-ranges`,
    'ranges sit beside the .lift under the same stem',
    `${liftPath} / ${rangesPath}`,
  );

  const allFlex = decode(flexEntries[flexDocs[0]]);
  parseXml(allFlex, flexDocs[0]);
  check(allFlex.includes('lang="lez"'), 'flextext uses the baseline lang tag');
  check(allFlex.includes('<morph type="stem">'), 'flextext has stem morph types');
  check(allFlex.includes('type="segnum"'), 'flextext has segment numbers');
  check(allFlex.includes('type="gls"'), 'flextext has glosses');
  check(allFlex.includes('type="cf"'), 'flextext has lexeme forms from vocab links');
  // FLEx compares DECORATED forms when it matches a morph to the lexicon, so
  // bound morphemes have to go out marked or they link to nothing.
  check(
    /<item type="txt" lang="lez">[-=]/.test(allFlex),
    'bound morphemes carry their affix marker in txt',
  );
  check(
    /<item type="cf" lang="lez">[-=]/.test(allFlex),
    'bound entries carry their affix marker in cf',
  );
  check(allFlex.includes('vernacular="true"'), 'flextext declares vernacular languages');
  check(
    (allFlex.match(/<interlinear-text>/g) || []).length === 3,
    'the one .flextext holds all 3 texts',
  );

  // ---- the LIFT lexicon, straight back out of a FLEx import ----
  const lift = decode(flexEntries[liftPath]);
  parseXml(lift, liftPath);
  parseXml(decode(flexEntries[rangesPath]), rangesPath);
  const liftEntries = (lift.match(/<entry /g) || []).length;
  const liftSenses = (lift.match(/<sense /g) || []).length;
  check(liftEntries > 0, `lift has entries (${liftEntries}) and senses (${liftSenses})`);
  check(
    liftSenses <= (vocab.items?.length ?? 0),
    'a lift sense per vocab item that has anything to say',
    `${liftSenses} senses vs ${vocab.items?.length} items`,
  );
  check(
    liftEntries < liftSenses,
    'multi-sense FLEx entries rejoined (fewer entries than senses)',
    `${liftEntries} entries / ${liftSenses} senses`,
  );
  check(
    /<entry [^>]*guid="/.test(lift),
    'lift entries keep their FLEx guid, so a re-import merges',
  );
  check(lift.includes('<trait name="morph-type"'), 'lift carries morph types');
  check(lift.includes('<lexical-unit>'), 'lift has headwords');
  check(lift.includes('<gloss lang='), 'lift has glosses');
  check(
    decode(flexEntries[rangesPath]).includes('<range id="grammatical-info">'),
    'ranges declare the grammatical categories',
  );

  // ---- single document scope, lexicon off → bare file ----
  const docs = await client.projects.listDocuments(projectId);
  const barePreset = { ...flexPreset, options: { ...flexPreset.options, lexicon: false } };
  const single = await runExport({
    client,
    project,
    preset: barePreset,
    scope: { type: 'document', id: docs[0].id },
  });
  check(
    single.filename.endsWith('.flextext'),
    'single-doc export without the lexicon is a bare .flextext',
    single.filename,
  );
  parseXml(await single.blob.text(), single.filename);

  // ---- single document scope, lexicon on → zip ----
  const singleZip = await runExport({
    client,
    project,
    preset: flexPreset,
    scope: { type: 'document', id: docs[0].id },
  });
  check(
    singleZip.filename.endsWith('-flex.zip'),
    'single-doc export with the lexicon is a zip',
    singleZip.filename,
  );

  // ---- native Plaid IGT JSON, project scope ----
  const nativePreset = newPreset('plaid-igt-json', layers, 'e2e native');
  const native = await runExport({
    client,
    project,
    preset: nativePreset,
    scope: { type: 'project' },
    onProgress: ({ done, total, name }) =>
      name && console.log(`  native ${done + 1}/${total} ${name}`),
  });
  check(
    native.warnings.length === 0,
    'native export has no warnings',
    native.warnings.map(formatMessage).join('; '),
  );
  const nativeEntries = unzipSync(new Uint8Array(await native.blob.arrayBuffer()));
  const nativeJson = {};
  let parseFailed = null;
  for (const [path, bytes] of Object.entries(nativeEntries)) {
    if (!path.endsWith('.json')) continue;
    try {
      nativeJson[path] = JSON.parse(decode(bytes));
    } catch (e) {
      parseFailed = `${path}: ${e.message}`;
    }
  }
  check(!parseFailed, 'every native .json entry parses', parseFailed ?? '');

  const manifest = nativeJson['project.json'];
  check(
    manifest?.format === 'plaid-igt' && manifest?.formatVersion === 1,
    'manifest format/version',
    JSON.stringify({ format: manifest?.format, formatVersion: manifest?.formatVersion }),
  );
  check(
    manifest.documents.length === 3,
    'manifest lists 3 documents',
    String(manifest.documents.length),
  );
  check(
    manifest.documents.every((d) => nativeJson[d.file]),
    'manifest files all exist in the zip',
  );
  check(
    manifest.schema.orthographies.some((o) => o.name === 'Translit'),
    'schema lists Translit',
    JSON.stringify(manifest.schema.orthographies),
  );
  check(
    manifest.schema.fields.morpheme.some((f) => f.name === 'Gloss (en)'),
    'schema lists morpheme Gloss',
  );

  const vocabJson = nativeJson[manifest.vocabularies[0]?.file];
  check(
    vocabJson?.items?.length === (vocab.items?.length ?? 0),
    `native vocab has ${vocab.items?.length} items`,
    String(vocabJson?.items?.length),
  );
  const idsAscending = vocabJson.items.every(
    (it, i) => i === 0 || vocabJson.items[i - 1].id < it.id,
  );
  check(idsAscending, 'native vocab items sorted by id (creation order)');

  const docJson = nativeJson[manifest.documents[0].file];
  const someWord = docJson.sentences.flatMap((s) => s.words).find((w) => w.morphemes.length);
  check(!!someWord, 'native doc has words with morphemes');
  check(
    someWord.morphemes.every((m, i) => m.precedence === i + 1),
    'morpheme precedence is 1-based in order',
    JSON.stringify(someWord.morphemes.map((m) => m.precedence)),
  );
  const itemIds = new Set(vocabJson.items.map((it) => it.id));
  const linkedMorph = docJson.sentences
    .flatMap((s) => s.words)
    .flatMap((w) => w.morphemes)
    .find((m) => m.vocab);
  check(
    !!linkedMorph && itemIds.has(linkedMorph.vocab.itemId),
    'a morpheme vocab link resolves to a vocab item',
    JSON.stringify(linkedMorph?.vocab),
  );
  check(
    typeof docJson.baseline.body === 'string' && docJson.baseline.body.length > 0,
    'native doc carries the baseline body',
  );
  check(
    docJson.metadata && typeof docJson.metadata === 'object',
    'native doc carries raw metadata',
  );

  console.log(`\ntotal ${((Date.now() - t0) / 1000).toFixed(1)}s; ${failures.length} failure(s)`);
} finally {
  if (!KEEP) {
    await deleteProject(projectId);
    console.log('project + its vocabs deleted (use --keep to keep it)');
  } else {
    console.log(`kept project ${projectId} (${projectName})`);
  }
}

if (failures.length) {
  console.error('FAILURES:', failures);
  process.exit(1);
}

// Delete a project. Its own vocabularies go with it.
async function deleteProject(id) {
  await client.projects.delete(id).catch((e) => console.log('cleanup failed:', e.message));
}
