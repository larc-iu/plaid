// TEST ONLY. Writes an import plan that holds vocabularies into a real core,
// for the identity proof of the CLDF, spreadsheet and Bulk Add planners
// (identityCldf.mjs), until `POST /imports` takes vocabularies itself. Never
// imported by product code: the app's one sending path is
// plaid-igt/src/import/ingest.js.
//
// The project part, less its vocabularies, goes through `imports.ingest`.
// Each vocabulary goes through the small routes the old engines used (a
// vocabulary made with its config cells, `vocab-items/bulk` for its new
// entries and for values set on existing ones), an existing one only while
// its `timeModified` is the one the plan read, its cells compared and set.
// Then each document through
// `imports.ingest`, one a request, then the rules after the last
// (`rulesAfter.igt`), then the recordings, made playable first when the plan
// says so (`prepare`), all under the plan's operation.
//
//   executePlan(client, plan, {operation, message?}) -> {projectId, warnings}

import { metadataOps } from '../../plaid-client-js/src/index.js';
import { CHUNK } from '../../plaid-igt/src/domain/bulk.js';
import { declareIgtRules } from '../../plaid-igt/src/domain/igtConstraints.js';
import { finishDocument } from '../../plaid-igt/src/import/project.js';
import { notInForceText } from '../../plaid-igt/src/components/projects/settings/refusedValues.js';

const slices = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

/** The plan's vocabulary refused for having changed since it was read. */
class VocabularyChanged extends Error {
  constructor(id) {
    super(`The vocabulary ${id} changed since it was read.`);
    this.name = 'VocabularyChanged';
  }
}

async function writeVocabulary(client, projectId, v) {
  if (v.name) {
    await client.vocabLayers.create(projectId, v.name, undefined, { id: v.id });
    for (const [ns, cells] of Object.entries(v.config || {})) {
      for (const [key, value] of Object.entries(cells)) {
        await client.vocabLayers.setConfig(v.id, ns, key, value);
      }
    }
  } else if (v.expected) {
    const head = await client.vocabLayers.get(v.id);
    if ((head?.timeModified ?? null) !== v.expected.timeModified) throw new VocabularyChanged(v.id);
  }
  // Cells on an existing one, compared and set.
  for (const c of v.setConfig || []) {
    await client.vocabLayers.setConfig(v.id, c.namespace, c.key, c.value, undefined, {
      expected: c.expected,
    });
  }
  for (const part of slices(v.items || [])) {
    await client.vocabItems.bulkCreate(
      part.map((it) => ({
        id: it.id,
        vocabLayerId: v.id,
        form: it.form,
        ...(it.metadata ? { metadata: it.metadata } : {}),
      })),
    );
  }
  for (const part of slices(v.setItemMetadata || [])) {
    await client.vocabItems.bulkUpdate(
      part.map((u) => ({ id: u.id, metadata: metadataOps(u.metadata) })),
    );
  }
}

export async function executePlan(client, plan, { operation, message = null }) {
  const { vocabs = [], ...project } = plan.project;
  const warnings = [];
  await client.withOperation(
    operation.label,
    async (setMessage) => {
      const writesProject =
        project.name ||
        project.setConfig?.length ||
        project.textLayers?.length ||
        plan.deletedDocuments?.length;
      if (writesProject) {
        await client.imports.ingest({
          project,
          ...(plan.deletedDocuments?.length ? { deletedDocuments: plan.deletedDocuments } : {}),
        });
      }
      for (const v of vocabs) await writeVocabulary(client, project.id, v);
      for (const document of plan.documents || []) {
        await client.imports.ingest({ project: { id: project.id }, documents: [document] });
      }
      if (plan.rulesAfter?.igt) {
        const { notInForce } = await declareIgtRules(client, project.id, plan.rulesAfter.igt);
        warnings.push(...notInForce.map((f) => notInForceText([f])));
      }
      for (const m of plan.media || []) {
        await finishDocument({
          client,
          documentId: m.documentId,
          name: m.name,
          media: m.file,
          prepare: !!m.prepare,
          warnings,
        });
      }
      if (message) setMessage(message(plan));
    },
    { kind: operation.kind, ref: operation.ref },
  );
  return { projectId: project.id, warnings };
}
