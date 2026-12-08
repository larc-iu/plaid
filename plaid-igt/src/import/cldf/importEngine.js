// CLDF import engine — turns buildCldfDocuments() output into plaid API writes.
//
// Same division of labour as the FLEx and native engines: layer and vocabulary
// CREATION is the setup executor's job (the flow pre-fills the wizard from
// deriveSetupData and runs the normal setup), and this engine runs AFTER setup
// against the resolved project.
//
// Lexicon items are stamped with their CLDF entry id at creation, as
// provenance back to the source dataset.

import { documentProgress } from '../progress.js';
import { ImportCancelled } from '../stamps.js';
import { recordProjectLanguages } from '../projectLanguages.js';
import { createDocumentShell, finishDocument, writeBuiltDocument } from '../project.js';
import { createEntriesOnce, mergeFieldSchema, placeSenses } from '../lexicon.js';
import { sameName } from '@ui/lib/nameKey.js';
import { msg, t } from '@ui/lib/i18n.js';
import {
  CLDF_OPERATION,
  declareLexiconField,
  lexiconNames,
  planLexiconItems,
  resolveTargets,
} from './plan.js';

/**
 * Import the lexicon as vocabulary items, as planLexiconItems plans them.
 * Returns Map<cldfEntryId, itemId>.
 */
export async function importLexicon({ client, vocabId, lexicon, onProgress, shouldStop }) {
  const check = () => {
    if (shouldStop?.()) throw new ImportCancelled();
  };
  const existing = await client.vocabLayers.get(vocabId, true);
  const byEntry = new Map();
  const { items, fieldKeys } = planLexiconItems(lexicon);
  // Where each sense goes, by the keys the server's ids are recorded under.
  const keyOf = new Map(items.map((it) => [it.id, it.key]));
  const places = items
    .filter((it) => it.metadata.parent)
    .map((it) => ({
      key: it.key,
      parentKey: keyOf.get(it.metadata.parent),
      senseOrder: it.metadata.senseOrder,
    }));

  await createEntriesOnce({
    client,
    vocabId,
    // eslint-disable-next-line no-unused-vars
    entries: items.map(({ key, form, metadata: { parent, senseOrder, ...metadata } }) => ({
      key,
      form,
      metadata,
    })),
    known: byEntry,
    check,
    onProgress: (done, total) => onProgress?.({ phase: 'lexicon', done, total }),
  });

  // The tree, once every item has an id.
  await placeSenses({
    client,
    existing,
    places: places
      .filter((p) => byEntry.has(p.key) && byEntry.has(p.parentKey))
      .map((p) => ({
        id: byEntry.get(p.key),
        parent: byEntry.get(p.parentKey),
        senseOrder: p.senseOrder,
      })),
    check,
  });

  // The vocab's field schema drives the management table and the item modal.
  // Project setup puts the Status field there when it makes the vocabulary.
  await mergeFieldSchema({
    client,
    vocabId,
    existing,
    keys: fieldKeys,
    declare: declareLexiconField,
  });
  return byEntry;
}
// The steps one document goes through, in order, so progress can report how
// far into a document it is and not just which document.
const DOCUMENT_STEPS = [
  msg('Creating document'),
  msg('Creating text'),
  msg('Creating sentences'),
  msg('Creating words'),
  msg('Creating morphemes'),
  msg('Creating annotations'),
  msg('Uploading media'),
];

/** Import one document: text, sentence partition, words, morphemes, spans. */
async function importDocument({
  client,
  projectId,
  targets,
  doc,
  index = 0,
  total = 1,
  onProgress,
  shouldStop,
  warnings,
}) {
  const progress = documentProgress({
    onProgress,
    doc: doc.name,
    index,
    total,
    steps: DOCUMENT_STEPS,
  });
  const check = () => {
    if (shouldStop?.()) throw new ImportCancelled();
  };

  const {
    documentId: docId,
    textId,
    sentenceIds,
  } = await createDocumentShell({
    client,
    projectId,
    targets,
    name: doc.name,
    metadata: doc.metadata,
    body: doc.body,
    tokenEdges: doc.tokenEdges,
    sentences: doc.sentences,
    progress,
    check,
  });

  if (textId) {
    await writeBuiltDocument({ client, targets, textId, sentenceIds, doc, check, progress });
  }

  await finishDocument({
    client,
    documentId: docId,
    name: doc.name,
    media: doc.mediaBytes ? new File([doc.mediaBytes], doc.mediaName || 'media') : null,
    prepare: true,
    onProgress,
    progress,
    check,
    warnings,
  });
  return docId;
}

/**
 * Run a full import against a set-up project. The whole import is ONE logical
 * operation in the audit log; each write keeps its own description underneath.
 */
export async function runCldfImport(args) {
  return args.client.withOperation(CLDF_OPERATION.label, () => runCldfImportImpl(args), {
    kind: CLDF_OPERATION.kind,
    ref: CLDF_OPERATION.ref,
  });
}

async function runCldfImportImpl({ client, projectId, build, onProgress, shouldStop }) {
  const project = await client.projects.get(projectId);
  const targets = resolveTargets(project, build);
  const warnings = [...build.warnings];

  // The dataset's LanguageTable is where the project's language identity comes
  // from, and it knows more than a tag: a name, a Glottocode and coordinates.
  await recordProjectLanguages(client, project, build.languages);

  if (build.lexicon.length) {
    // Each vocabulary the dataset names, into the project vocabulary of that
    // name; with one lexicon and one vocabulary, whatever that vocabulary is
    // called.
    const vocabs = project.vocabs || [];
    const names = lexiconNames(build.lexicon);
    for (const name of names) {
      const vocab =
        names.length === 1 && vocabs.length === 1
          ? vocabs[0]
          : vocabs.find((v) => sameName(v.name, name));
      if (!vocab) {
        warnings.push(
          t('No project vocabulary named "{name}" was created, so its entries were skipped.', {
            name,
          }),
        );
        continue;
      }
      await importLexicon({
        client,
        vocabId: vocab.id,
        lexicon: build.lexicon.filter((e) => (e.vocabulary || 'Lexicon') === name),
        onProgress,
        shouldStop,
      });
    }
  }

  const results = { imported: 0 };
  for (let i = 0; i < build.documents.length; i += 1) {
    if (shouldStop?.()) throw new ImportCancelled();
    const doc = build.documents[i];
    onProgress?.({
      phase: 'document',
      doc: doc.name,
      index: i,
      total: build.documents.length,
      step: msg('Starting'),
    });
    await importDocument({
      client,
      projectId,
      targets,
      doc,
      index: i,
      total: build.documents.length,
      onProgress,
      shouldStop,
      warnings,
    });
    warnings.push(...doc.warnings);
    results.imported += 1;
  }
  onProgress?.({ phase: 'done', ...results });
  return { ...results, warnings };
}
