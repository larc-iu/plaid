// TEST ONLY. Writes an import plan that holds a lexicon (vocabularies, items
// and links, docs PLAN-SHAPE) into a real core before `POST /imports` takes
// those parts: the project part and each document go through the import
// route by the shared sending code (ingestStructure), and the vocabulary, its
// items and each document's links through the small routes the old FLEx
// engine used, in its order (the vocabulary and its config, the items in
// chunks of 500, then each document's links after its tokens exist). Then
// the rules after the last request and the recordings, as the screen's run
// does. Nothing in the app sends a plan this way: it is the identity proof's
// way to execute a FLEx plan (plaid-convert/e2e/identity.mjs).
//
//   runFlexPlan(client, plan, {operation}) -> {projectId, warnings, results}

import { ingestStructure, splitForIngest } from '../../plaid-igt/src/import/ingest.js';
import { declareIgtRules } from '../../plaid-igt/src/domain/igtConstraints.js';

const CHUNK = 500;

/** The plan as `POST /imports` takes it today: no vocabularies, no links. */
const withoutLexicon = (plan) => {
  const { vocabs: _v, ...project } = plan.project;
  return {
    ...plan,
    project,
    documents: (plan.documents || []).map(({ vocabLinks: _l, ...d }) => d),
  };
};

async function writeVocab(client, projectId, vocab) {
  if (vocab.name) {
    await client.vocabLayers.create(projectId, vocab.name, undefined, { id: vocab.id });
    for (const [ns, cells] of Object.entries(vocab.config || {})) {
      for (const [key, value] of Object.entries(cells)) {
        await client.vocabLayers.setConfig(vocab.id, ns, key, value);
      }
    }
  } else if (vocab.link) {
    await client.projects.linkVocab(projectId, vocab.id);
  }
  for (const c of vocab.setConfig || []) {
    await client.vocabLayers.setConfig(vocab.id, c.namespace, c.key, c.value);
  }
  const items = vocab.items || [];
  for (let i = 0; i < items.length; i += CHUNK) {
    await client.vocabItems.bulkCreate(
      items.slice(i, i + CHUNK).map((it) => ({
        id: it.id,
        vocabLayerId: vocab.id,
        form: it.form,
        ...(it.metadata ? { metadata: it.metadata } : {}),
      })),
    );
  }
}

export async function runFlexPlan(client, plan, { operation, limits = undefined }) {
  const structure = withoutLexicon(plan);
  const parts = splitForIngest(structure, limits);
  const projectId = plan.project.id;
  const ingested = await ingestStructure(client, structure, {
    operation,
    parts,
    onPart: async (i) => {
      if (i === 0)
        for (const v of plan.project.vocabs || []) await writeVocab(client, projectId, v);
      const id = parts[i].documents?.[0]?.id;
      const links = plan.documents.find((d) => d.id === id)?.vocabLinks || [];
      for (let j = 0; j < links.length; j += CHUNK) {
        await client.vocabLinks.bulkCreate(links.slice(j, j + CHUNK));
      }
    },
    onWritten: async () => {
      if (plan.rulesAfter?.igt) {
        await declareIgtRules(client, projectId, { repair: plan.rulesAfter.igt.repair });
      }
    },
  });
  return {
    projectId,
    warnings: [...(plan.warnings || []).map((w) => w.text), ...ingested.warnings],
    results: plan.results,
  };
}
