// Sentence links against a real plaid-core: what core itself does to a link
// between two sentences (domain/sentenceLinks.js) and what it refuses.
//
//   node --import ./e2e/live/aliases.mjs e2e/live/sentence-links.mjs
//
// Against the core PLAID_FIDELITY_CORE_URL names (with PLAID_FIDELITY_TOKEN,
// an admin's), else a private core started for the run (e2e/fidelity/core.mjs).
// It makes a project of its own through the setup executor and deletes it.
//
// What it checks, each a fact the app relies on and the core gives:
//   - setup makes both link layers with their rules,
//   - a relation from a sentence of one document to one of another is refused,
//   - a label off the project's list is refused, and so is a second end on one
//     sentence,
//   - a split keeps a sentence's links on its first part,
//   - a merge keeps the links of both sentences, the app moving the
//     merged-away sentence's onto the survivor's end in the merge's batch,
//   - two first links on one sentence at once: one is made, the other told
//     so in plain words, read from core's structured violations,
//   - a maintainer's first link in a project without the layers makes them,
//   - a first link from a page opened before the layers existed, and two
//     first links at once, leave one pair of layers and every link seen,
//   - renaming a label relabels its links in every document, with the list
//     and the rule, in one batch and one History entry,
//   - a sentence whose text is deleted takes its links with it,
//   - a copy of the document has the same links between its own sentences,
//   - a restore from History brings a removed link back under its id,
//   - a link carries no provenance.

import assert from 'node:assert/strict';
import { executeProjectSetup } from '../../src/components/projects/setup/executeSetup.js';
import { IgtDocument } from '../../src/domain/IgtDocument.js';
import { DEFAULT_LINK_LABELS } from '../../src/domain/sentenceLinks.js';
import { renameLinkLabel } from '../../src/domain/linkLabelRename.js';
import { getIgtLayerInfo } from '../../src/domain/layerInfo.js';
import { coreForRun } from '../fidelity/core.mjs';

const BODY = 'one a. two b. three c. four d. five e. six f.';

const core = await coreForRun();
const client = core.client;
let projectId = null;
const checks = [];
const check = async (name, fn) => {
  await fn();
  checks.push(name);
  console.log(`ok  ${name}`);
};

const load = (documentId) => IgtDocument.load(client, { projectId, documentId });
// The links of a document read from the server, as [source number, target
// number, label], sentences numbered as the grid numbers them.
const linksOf = async (documentId) => {
  const doc = await load(documentId);
  const n = new Map(doc.sentences.map((s, i) => [s.id, i + 1]));
  return doc.sentenceLinks
    .map((l) => [n.get(l.source), n.get(l.target), l.label])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
};
const must = async (doc, what, p) => {
  const ok = await p;
  if (ok === false) throw new Error(`${what}: ${doc._error}`);
  await doc.whenSaved();
};
const refusedWith = async (p, status) => {
  try {
    await p;
  } catch (err) {
    assert.equal(err.status, status, `expected ${status}, got ${err.status}: ${err.message}`);
    return err;
  }
  assert.fail(`expected a ${status} refusal`);
};

// A document of six one-word sentences, "one a." and so on.
const makeDocument = async (name) => {
  const { id } = await client.documents.create(projectId, name);
  let doc = await load(id);
  await must(doc, 'baseline', doc.saveBaselineText(BODY.split('. ').join('.\n')));
  doc = await load(id);
  await must(doc, 'tokenize', doc.tokenize());
  return id;
};

try {
  const setup = await executeProjectSetup({
    client,
    isNewProject: true,
    setupData: {
      basicInfo: { projectName: `Sentence links ${Date.now()}` },
      orthographies: { orthographies: [{ name: 'Baseline', isBaseline: true }] },
      fields: { fields: [{ name: 'Translation', scope: 'Sentence' }] },
      vocabulary: { vocabularies: [] },
      documentMetadata: { enabledFields: [] },
    },
    onProgress: () => {},
  });
  projectId = setup.projectId;
  assert.deepEqual(setup.failures, []);

  await check('setup makes both link layers with the default labels and their rules', async () => {
    const doc = await load(await makeDocument('Probe'));
    const { sentenceLinkEnds: ends, sentenceLinks: links } = doc.layerInfo;
    assert.ok(ends && links);
    const project = await client.projects.get(projectId);
    const sentLayer = project.textLayers[0].tokenLayers.find(
      (l) => l.id === doc.layerInfo.sentenceTokenLayer.id,
    );
    const endsRead = sentLayer.spanLayers.find((l) => l.id === ends.id);
    const linksRead = endsRead.relationLayers.find((l) => l.id === links.id);
    assert.deepEqual(endsRead.constraints.igt, [{ type: 'single-span' }]);
    assert.deepEqual(linksRead.config.igt.labels, [...DEFAULT_LINK_LABELS]);
    assert.deepEqual(linksRead.constraints.igt, [
      { type: 'value-set', values: [...DEFAULT_LINK_LABELS] },
    ]);
  });

  const docId = await makeDocument('Links');
  let doc = await load(docId);
  const S = (i) => doc.sentences[i - 1].id;

  await check(
    'links made through the editor read back from the server, with no provenance',
    async () => {
      await must(doc, 'link 3 to 1', doc.linkSentences(S(3), S(1), 'ungrammatical form of'));
      await must(doc, 'link 4 to 1', doc.linkSentences(S(4), S(1), 'variant of'));
      await must(doc, 'link 6 to 2', doc.linkSentences(S(6), S(2), 'paraphrase of'));
      assert.deepEqual(await linksOf(docId), [
        [3, 1, 'ungrammatical form of'],
        [4, 1, 'variant of'],
        [6, 2, 'paraphrase of'],
      ]);
      const read = await load(docId);
      for (const r of read.layerInfo.sentenceLinks.relations)
        assert.equal(r.metadata ?? null, null);
      for (const s of read.layerInfo.sentenceLinkEnds.spans) assert.equal(s.metadata ?? null, null);
    },
  );

  await check(
    'a relation from a sentence of one document to one of another is refused',
    async () => {
      const otherId = await makeDocument('Other');
      const other = await load(otherId);
      const { endsId, linksId } = {
        endsId: other.layerInfo.sentenceLinkEnds.id,
        linksId: other.layerInfo.sentenceLinks.id,
      };
      const there = await client.spans.create(endsId, [other.sentences[0].id], null);
      const here = (await load(docId)).layerInfo.sentenceLinkEnds.spans[0].id;
      await refusedWith(client.relations.create(linksId, here, there.id, 'variant of'), 400);
      await refusedWith(client.relations.create(linksId, there.id, here, 'variant of'), 400);
      // And the editor offers no such link: a sentence of another document is
      // not one of this document's.
      const fresh = await load(docId);
      assert.equal(
        await fresh.linkSentences(fresh.sentences[0].id, other.sentences[1].id, 'variant of'),
        false,
      );
    },
  );

  await check('a label off the list, and a second end on one sentence, are refused', async () => {
    const read = await load(docId);
    const [a, b] = read.layerInfo.sentenceLinkEnds.spans;
    await refusedWith(
      client.relations.create(read.layerInfo.sentenceLinks.id, a.id, b.id, 'cousin of'),
      422,
    );
    await refusedWith(
      client.relations.update(read.layerInfo.sentenceLinks.relations[0].id, 'cousin of'),
      422,
    );
    await refusedWith(
      client.spans.create(read.layerInfo.sentenceLinkEnds.id, [a.tokens[0]], null),
      422,
    );
  });

  await check('a split keeps the links on the first part', async () => {
    doc = await load(docId);
    // Sentence 1 is "one a.\n": split after "one ".
    await must(doc, 'split 1', doc.splitSentence(4));
    assert.deepEqual(await linksOf(docId), [
      [4, 1, 'ungrammatical form of'],
      [5, 1, 'variant of'],
      [7, 3, 'paraphrase of'],
    ]);
  });

  await check('a merge keeps the links of both sentences', async () => {
    doc = await load(docId);
    // 5 into 4: both link to 1, each with its own label, and both stay.
    await must(doc, 'merge 5 into 4', doc.mergeSentence(doc.sentences[4].id));
    assert.deepEqual(await linksOf(docId), [
      [4, 1, 'ungrammatical form of'],
      [4, 1, 'variant of'],
      [6, 3, 'paraphrase of'],
    ]);
    doc = await load(docId);
    // 6 (linked to 3) into 5 (no links): the server moves the end.
    await must(doc, 'merge 6 into 5', doc.mergeSentence(doc.sentences[5].id));
    assert.deepEqual(await linksOf(docId), [
      [4, 1, 'ungrammatical form of'],
      [4, 1, 'variant of'],
      [5, 3, 'paraphrase of'],
    ]);
  });

  await check(
    'a merge of two linked sentences drops the link between them, and keeps the rest',
    async () => {
      const otherId = await makeDocument('Merge pair');
      let d = await load(otherId);
      const T = (i) => d.sentences[i - 1].id;
      await must(d, 'link 2 to 1', d.linkSentences(T(2), T(1), 'paraphrase of'));
      await must(d, 'link 2 to 4', d.linkSentences(T(2), T(4), 'variant of'));
      await must(d, 'link 1 to 4', d.linkSentences(T(1), T(4), 'variant of'));
      d = await load(otherId);
      await must(d, 'merge 2 into 1', d.mergeSentence(T(2)));
      // 2→1 would join 1 to itself, 2→4 would repeat 1→4: both go.
      assert.deepEqual(await linksOf(otherId), [[1, 3, 'variant of']]);
    },
  );

  await check(
    'two first links on one sentence at once: one is made, the other told plainly',
    async () => {
      const raceId = await makeDocument('Race');
      const a = await load(raceId);
      const b = await load(raceId);
      // Either may lose the race.
      const said = [];
      a.onError = (message) => said.push(message);
      b.onError = (message) => said.push(message);
      const S2 = (d, i) => d.sentences[i - 1].id;
      await Promise.all([
        a.linkSentences(S2(a, 2), S2(a, 1), 'paraphrase of'),
        b.linkSentences(S2(b, 2), S2(b, 3), 'variant of'),
      ]);
      await Promise.all([a.whenSaved(), b.whenSaved()]);
      const links = await linksOf(raceId);
      assert.equal(links.length, 1, JSON.stringify(links));
      assert.ok(
        said.includes('Someone else just linked this sentence. Try again.'),
        said.join(' | '),
      );
    },
  );

  await check('a maintainer’s first link in a project without the layers makes them', async () => {
    const bare = await executeProjectSetup({
      client,
      isNewProject: true,
      setupData: {
        basicInfo: { projectName: `Sentence links bare ${Date.now()}` },
        orthographies: { orthographies: [{ name: 'Baseline', isBaseline: true }] },
        fields: { fields: [] },
        vocabulary: { vocabularies: [] },
        documentMetadata: { enabledFields: [] },
        sentenceLinks: false,
      },
      onProgress: () => {},
    });
    const keep = projectId;
    projectId = bare.projectId;
    try {
      const id = await makeDocument('First');
      // The run's admin, a maintainer of every project.
      const d = await IgtDocument.load(client, {
        projectId,
        documentId: id,
        user: { id: 'fidelity@example.com', isAdmin: true },
      });
      assert.equal(d.layerInfo.sentenceLinks, null);
      await must(
        d,
        'first link',
        d.linkSentences(d.sentences[1].id, d.sentences[0].id, 'variant of'),
      );
      assert.deepEqual(await linksOf(id), [[2, 1, 'variant of']]);
      const project = await client.projects.get(projectId);
      const sent = project.textLayers[0].tokenLayers.find(
        (l) => l.config?.plaid?.role === 'sentence',
      );
      const ends = sent.spanLayers.find((l) => l.config?.igt?.sentenceLinks === 'ends');
      assert.deepEqual(ends.constraints.igt, [{ type: 'single-span' }]);
      assert.deepEqual(ends.relationLayers[0].config.igt.labels, [...DEFAULT_LINK_LABELS]);
    } finally {
      await client.projects.delete(projectId).catch(() => {});
      projectId = keep;
    }
  });

  // A project made before sentence links, and the pairs of link layers it holds.
  const bareProject = async (name) =>
    (
      await executeProjectSetup({
        client,
        isNewProject: true,
        setupData: {
          basicInfo: { projectName: `${name} ${Date.now()}` },
          orthographies: { orthographies: [{ name: 'Baseline', isBaseline: true }] },
          fields: { fields: [] },
          vocabulary: { vocabularies: [] },
          documentMetadata: { enabledFields: [] },
          sentenceLinks: false,
        },
        onProgress: () => {},
      })
    ).projectId;
  const pairs = async () => {
    const project = await client.projects.get(projectId);
    const sent = project.textLayers[0].tokenLayers.find(
      (l) => l.config?.plaid?.role === 'sentence',
    );
    return sent.spanLayers.filter((l) => l.config?.igt?.sentenceLinks === 'ends').length;
  };
  const asMaintainer = (documentId) =>
    IgtDocument.load(client, {
      projectId,
      documentId,
      user: { id: 'fidelity@example.com', isAdmin: true },
    });
  const inBare = async (name, fn) => {
    const keep = projectId;
    projectId = await bareProject(name);
    try {
      await fn();
    } finally {
      await client.projects.delete(projectId).catch(() => {});
      projectId = keep;
    }
  };

  await check(
    'a first link from a page opened before the layers existed links onto them',
    async () => {
      await inBare('Stale tab', async () => {
        const a = await makeDocument('A');
        const b = await makeDocument('B');
        const docA = await asMaintainer(a);
        const docB = await asMaintainer(b);
        await must(
          docA,
          'first link in A',
          docA.linkSentences(docA.sentences[1].id, docA.sentences[0].id, 'variant of'),
        );
        // B was read before the layers existed.
        assert.equal(docB.layerInfo.sentenceLinks, null);
        await must(
          docB,
          'stale link in B',
          docB.linkSentences(docB.sentences[2].id, docB.sentences[0].id, 'variant of'),
        );
        assert.equal(await pairs(), 1);
        assert.deepEqual(await linksOf(a), [[2, 1, 'variant of']]);
        assert.deepEqual(await linksOf(b), [[3, 1, 'variant of']]);
      });
    },
  );

  await check('two first links at once leave one pair of layers and both links', async () => {
    await inBare('Two maintainers', async () => {
      const a = await makeDocument('A');
      const b = await makeDocument('B');
      const docA = await asMaintainer(a);
      const docB = await asMaintainer(b);
      await Promise.all([
        docA.linkSentences(docA.sentences[1].id, docA.sentences[0].id, 'variant of'),
        docB.linkSentences(docB.sentences[1].id, docB.sentences[0].id, 'paraphrase of'),
      ]);
      await Promise.all([docA.whenSaved(), docB.whenSaved()]);
      assert.equal(await pairs(), 1);
      assert.deepEqual(await linksOf(a), [[2, 1, 'variant of']]);
      assert.deepEqual(await linksOf(b), [[2, 1, 'paraphrase of']]);
    });
  });

  await check(
    'a label rename relabels its links in every document, the list and the rule at once',
    async () => {
      const a = await makeDocument('Rename A');
      const b = await makeDocument('Rename B');
      for (const id of [a, b]) {
        const d = await load(id);
        await must(d, 'link', d.linkSentences(d.sentences[1].id, d.sentences[0].id, 'response to'));
      }
      const links = getIgtLayerInfo(await client.projects.get(projectId)).sentenceLinks;
      const out = await renameLinkLabel(client, links, 'response to', 'answer to');
      assert.equal(out.renamed, 2);
      assert.deepEqual(await linksOf(a), [[2, 1, 'answer to']]);
      assert.deepEqual(await linksOf(b), [[2, 1, 'answer to']]);
      const after = getIgtLayerInfo(await client.projects.get(projectId)).sentenceLinks;
      assert.ok(after.config.igt.labels.includes('answer to'));
      assert.ok(!after.config.igt.labels.includes('response to'));
      assert.ok(after.constraints.igt[0].values.includes('answer to'));
      // The old label is now off the list.
      const d = await load(a);
      const [end1, end2] = d.layerInfo.sentenceLinkEnds.spans;
      await refusedWith(client.relations.create(after.id, end1.id, end2.id, 'response to'), 422);
      // One entry in each document's History.
      for (const id of [a, b]) {
        const msgs = (await client.documents.audit(id)).map((e) => e.message);
        assert.equal(
          msgs.filter((m) => m === 'Rename a sentence link label').length,
          1,
          msgs.join(' | '),
        );
      }
      // And one in the project's, naming both documents.
      const entry = (await client.projects.audit(projectId)).find(
        (e) => e.message === 'Rename a sentence link label',
      );
      assert.deepEqual(entry.documents.map((d) => d.id).sort(), [a, b].sort());
      // Onto a listed label: refused, nothing written.
      const again = await renameLinkLabel(client, after, 'answer to', 'Variant Of');
      assert.equal(again.refused, 'This label is listed already.');
      assert.deepEqual(await linksOf(a), [[2, 1, 'answer to']]);
    },
  );

  let beforeRemove = null;
  await check('a sentence whose text is deleted takes its links with it', async () => {
    doc = await load(docId);
    const sentence4 = doc.sentences[3];
    const body = [...doc.body];
    const kept = [...body.slice(0, sentence4.begin), ...body.slice(sentence4.end)].join('');
    await client.texts.update(doc.layerInfo.primaryTextLayer.text.id, kept);
    assert.deepEqual(await linksOf(docId), [[4, 3, 'paraphrase of']]);
    beforeRemove = new Date().toISOString();
  });

  await check('a copy of the document has the same links between its own sentences', async () => {
    const { id: copyId } = await client.documents.copy(docId, 'Links (copy)');
    assert.deepEqual(await linksOf(copyId), await linksOf(docId));
    const copy = await load(copyId);
    const own = new Set(copy.sentences.map((s) => s.id));
    for (const l of copy.sentenceLinks) assert.ok(own.has(l.source) && own.has(l.target));
    const source = await load(docId);
    assert.notEqual(copy.sentenceLinks[0].id, source.sentenceLinks[0].id);
  });

  await check('a restore from History brings a removed link back under its id', async () => {
    await new Promise((r) => setTimeout(r, 1100));
    doc = await load(docId);
    const [link] = doc.sentenceLinks;
    await must(doc, 'remove', doc.removeSentenceLink(link.id));
    assert.deepEqual(await linksOf(docId), []);
    await client.documents.restore(docId, beforeRemove);
    const back = await load(docId);
    assert.deepEqual(
      back.sentenceLinks.map((l) => l.id),
      [link.id],
    );
  });

  console.log(`\n${checks.length} checks passed`);
} finally {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
  await core.stop?.();
}
