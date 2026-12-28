import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';
import { resolveLayers, cpTokenize, wavBytes } from './bugbash/harness.mjs';
import { snapshotProject, stableStringify } from '../src/fidelity/snapshot.js';

// Copy project on the General settings: a project with two analysed
// documents (one with a recording), a vocabulary with entries linked from
// them, a guideline, a tagset and files of its own is copied through the
// dialog. The copy holds the same documents, analyses, entries, files and settings, its vocabulary is its
// own, the person copying is its only member, and the original is not written
// to. Whole-project fidelity is the fidelity round trip's (format `copy`).
// Strings are compared, never deepEqual (the 20GB OOM of 2026-08-31).

const made = [];

test.afterAll(async () => {
  const client = makeClient();
  for (const id of made) await client.projects.delete(id).catch(() => {});
});

const role = (l) => l?.config?.plaid?.role;
const fieldLayer = (project, name) =>
  (project.textLayers || [])
    .flatMap((tl) => tl.tokenLayers || [])
    .flatMap((tl) => tl.spanLayers || [])
    .find((sl) => sl.name === name);

// A document with a sentence, its words and one morpheme per word.
async function seedDocument(client, projectId, layers, name, body) {
  const { id } = await client.documents.create(projectId, name);
  await client.texts.create(layers.textLayerId, id, body);
  const raw = await client.documents.get(id, true);
  const textId = raw.textLayers.find((tl) => role(tl) === 'baseline').text.id;
  const words = cpTokenize(body);
  await client.tokens.bulkCreate([
    { tokenLayerId: layers.sentenceLayerId, text: textId, begin: 0, end: [...body].length },
  ]);
  const token = (tokenLayerId, w, extra = {}) => ({ tokenLayerId, text: textId, ...w, ...extra });
  await client.tokens.bulkCreate(words.map((w) => token(layers.wordLayerId, w)));
  await client.tokens.bulkCreate(
    words.map((w) => token(layers.morphemeLayerId, w, { precedence: 1 })),
  );
  return id;
}

const tokensOf = (raw, r) =>
  raw.textLayers.flatMap((tl) => tl.tokenLayers).find((tl) => role(tl) === r).tokens;

// Glosses, a part of speech per word, a translation, and a link from each
// morpheme whose form the vocabulary holds.
async function analyse(client, documentId, fields, items, translation) {
  const raw = await client.documents.get(documentId, true);
  const words = tokensOf(raw, 'word');
  const morphemes = tokensOf(raw, 'morpheme');
  const sentence = tokensOf(raw, 'sentence')[0];
  const body = [...raw.textLayers.find((tl) => role(tl) === 'baseline').text.body];
  for (const m of morphemes) {
    const form = body.slice(m.begin, m.end).join('');
    const item = items.get(form);
    await client.spans.create(fields.gloss, [m.id], item?.gloss ?? form.toUpperCase());
    if (item) await client.vocabLinks.create(item.id, [m.id]);
  }
  for (const w of words) await client.spans.create(fields.pos, [w.id], 'N');
  await client.spans.create(fields.translation, [sentence.id], translation);
}

async function buildSource(stamp) {
  const client = makeClient();
  const name = `Copy source ${stamp}`;
  const { projectId, documentId: first } = await createScratchProject({
    name,
    docName: 'Story A',
    body: 'kat sees dog',
  });
  made.push(projectId);
  const project = await client.projects.get(projectId);
  const layers = resolveLayers(project);
  const second = await seedDocument(client, projectId, layers, 'Story B', 'dog runs');

  const { id: vocabId } = await client.vocabLayers.create(projectId, `Lexicon ${stamp}`);
  const items = new Map();
  for (const [form, gloss] of [
    ['kat', 'cat'],
    ['dog', 'dog'],
    ['runs', 'run'],
  ]) {
    const { id } = await client.vocabItems.create(vocabId, form, { gloss });
    items.set(form, { id, gloss });
  }

  await client.projects.setConfig(projectId, 'igt', 'tagsets', {
    POS: { delimiters: '', mode: 'suggest', values: [{ value: 'N' }, { value: 'V' }] },
  });
  const fields = {
    gloss: fieldLayer(project, 'Gloss').id,
    pos: fieldLayer(project, 'Part of Speech').id,
    translation: fieldLayer(project, 'Translation').id,
  };
  await client.spanLayers.setConfig(fields.pos, 'igt', 'tagset', 'POS');
  await client.guidelines.create(projectId, 'Glossing', { body: 'Leipzig rules.', pinned: true });

  await analyse(client, first, fields, items, 'The cat sees the dog.');
  await analyse(client, second, fields, items, 'The dog runs.');
  await client.documents.uploadMedia(
    first,
    new File([wavBytes(1)], 'story-a.wav', { type: 'audio/wav' }),
  );
  // Two files of one name, and a recording renamed to a name with no ending.
  for (const text of ['The first notes.', 'The second notes.']) {
    await client.files.create(projectId, new Blob([text]), { name: 'Notes “é”.txt' });
  }
  const recording = (await client.files.list(projectId)).find((f) => f.document);
  await client.files.rename(recording.id, 'Interview');
  return { client, projectId, name, vocabId, documents: [first, second] };
}

const versions = async (client, ids) =>
  JSON.stringify(
    await Promise.all(ids.map(async (id) => (await client.documents.get(id)).version)),
  );

// A vocabulary's entries as a string, without the mark the import leaves on
// each entry it makes.
const entriesOf = (snapshot) =>
  stableStringify(
    snapshot.vocabularies.map((v) => ({
      name: v.name,
      items: v.items.map((it) => {
        const metadata = { ...(it.metadata || {}) };
        delete metadata.nativeImportId;
        return { ...it, metadata };
      }),
    })),
  );

test('a project is copied whole as a new project of its own', async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const source = await buildSource(stamp);
  const { client, projectId } = source;
  const before = await snapshotProject(client, projectId);
  const versionsBefore = await versions(client, source.documents);

  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/general`);
  await page.getByRole('button', { name: 'Copy project' }).click();
  const dialog = page.getByRole('dialog');
  const nameField = dialog.getByLabel('Name for the copy');
  // The first free name, there as the dialog opens.
  await expect(nameField).toHaveValue(`${source.name} (2)`);
  const copyName = `Copy of ${stamp}`;
  await nameField.fill(copyName);
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();

  // A whole copy with nothing to say goes straight to the new project.
  await expect(page).not.toHaveURL(new RegExp(`/projects/${projectId}(/|$)`), {
    timeout: 120_000,
  });
  const copyId = page.url().match(/\/projects\/([0-9a-f-]{36})/)?.[1];
  expect(copyId).toBeTruthy();
  made.push(copyId);
  await expect(page.getByText(`Copied to “${copyName}”`)).toBeVisible();

  const copy = await client.projects.get(copyId);
  expect(copy.name).toBe(copyName);
  expect(copy.config?.igt?.import).toBeUndefined();
  // The person copying is the copy's only member: the admin, who made the
  // original and is its one maintainer.
  const sourceProject = await client.projects.get(projectId);
  expect(copy.maintainers).toHaveLength(1);
  expect(copy.maintainers[0]).toBe(sourceProject.maintainers[0]);
  expect(copy.writers ?? []).toHaveLength(0);
  expect(copy.readers ?? []).toHaveLength(0);

  // The vocabulary is the copy's own, with the same entries.
  const copyVocabs = copy.vocabs.map((v) => ({ id: v.id, name: v.name, project: v.project }));
  expect(copyVocabs).toHaveLength(1);
  expect(copyVocabs[0].id).not.toBe(source.vocabId);
  expect(copyVocabs[0].project).toBe(copyId);
  expect(copyVocabs[0].name).toBe(`Lexicon ${stamp}`);

  const after = await snapshotProject(client, copyId);
  expect(after.documents.map((d) => d.key).join(',')).toBe('Story A#1,Story B#1');
  // Texts, tokens, analyses, links and the recording, as the original holds them.
  expect(stableStringify(after.documents)).toBe(stableStringify(before.documents));
  expect(entriesOf(after)).toBe(entriesOf(before));
  // The project's files, by name, type, size and content, and the recording's name.
  expect(before.files).toHaveLength(2);
  expect(stableStringify(after.files)).toBe(stableStringify(before.files));
  expect(after.documents[0].media.name).toBe('Interview');
  // Settings: the tagset and the field it governs, the guideline.
  expect(stableStringify(copy.config.igt.tagsets)).toBe(
    stableStringify(sourceProject.config.igt.tagsets),
  );
  expect(fieldLayer(copy, 'Part of Speech').config.igt.tagset).toBe('POS');
  const guidelines = await client.guidelines.list(copyId, { includeBodies: true });
  expect(guidelines.map((g) => [g.title, g.body, g.pinned])).toEqual([
    ['Glossing', 'Leipzig rules.', true],
  ]);

  // The original was not written to.
  expect(await versions(client, source.documents)).toBe(versionsBefore);
  const original = await snapshotProject(client, projectId);
  expect(stableStringify(original)).toBe(stableStringify(before));
});

// The unfinished-import record a project read carries (igtConfig.js).
const importRecord = (project) => project.config?.igt?.import ?? null;

// The projects made since `before` (a set of ids), each kept for afterAll.
const madeSince = async (client, before) => {
  const fresh = (await client.projects.list()).filter((p) => !before.has(p.id));
  for (const p of fresh) if (!made.includes(p.id)) made.push(p.id);
  return fresh;
};

// The copy started from the General settings with `copyName`, its first
// request (the project and the first of its two documents) held back by
// `holdMs` so it can be left or stopped while the second is still to go.
async function startCopy(page, source, copyName, holdMs) {
  let imports = 0;
  await page.route(/\/api\/v1\/imports(\?|$)/, async (route) => {
    imports += 1;
    if (imports === 1) await new Promise((r) => setTimeout(r, holdMs));
    await route.fallback().catch(() => {});
  });
  await seedAuth(page);
  await page.goto('/#/projects');
  await expect(page.getByText(source.name)).toBeVisible({ timeout: 15_000 });
  await page.goto(`/#/projects/${source.projectId}/general`);
  await page.getByRole('button', { name: 'Copy project' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name for the copy').fill(copyName);
  const sending = page.waitForRequest(
    (r) => r.method() === 'POST' && /\/api\/v1\/imports(\?|$)/.test(r.url()),
  );
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await sending;
  return dialog;
}

test('a copy left by Back finishes without moving the person or saying so', async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const source = await buildSource(stamp);
  const before = new Set((await source.client.projects.list()).map((p) => p.id));
  const copyName = `Left copy ${stamp}`;
  const wanted = (await source.client.projects.listDocuments(source.projectId)).length;
  await startCopy(page, source, copyName, 4000);
  await page.goBack();
  await expect(page).toHaveURL(/#\/projects\/?$/);
  // The copy finishes on its own: its record goes.
  await expect
    .poll(
      async () => {
        const [copy] = await madeSince(source.client, before);
        if (!copy) return 'none';
        // Whole: every document made, and the record cleared after them.
        const docs = await source.client.projects.listDocuments(copy.id);
        if (docs.length < wanted) return 'running';
        const read = await source.client.projects.get(copy.id);
        return importRecord(read) ? 'running' : 'done';
      },
      { timeout: 120_000 },
    )
    .toBe('done');
  await page.waitForTimeout(2000);
  await expect(page).toHaveURL(/#\/projects\/?$/);
  await expect(page.getByText(`Copied to “${copyName}”`)).toHaveCount(0);
});

test('a copy left by Back that then fails shows in the list as an unfinished import', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const source = await buildSource(stamp);
  const before = new Set((await source.client.projects.list()).map((p) => p.id));
  const copyName = `Failed copy ${stamp}`;
  // The copy's second request (its second document) is refused, after the
  // first has made the project with the import record.
  let sent = 0;
  await page.route(/\/api\/v1\/imports(\?|$)/, (route) => {
    sent += 1;
    return sent === 2
      ? route.fulfill({ status: 500, json: { error: 'refused by the test' } })
      : route.fallback();
  });
  await startCopy(page, source, copyName, 3000);
  await page.goBack();
  await expect(page).toHaveURL(/#\/projects\/?$/);
  // The run stops at the refusal and leaves its record.
  await expect
    .poll(async () => (await madeSince(source.client, before)).length, { timeout: 60_000 })
    .toBe(1);
  const [copy] = await madeSince(source.client, before);
  await page.waitForTimeout(6000);
  expect(importRecord(await source.client.projects.get(copy.id))).toBeTruthy();
  await expect(page).toHaveURL(/#\/projects\/?$/);
  await page.reload();
  const row = page.getByRole('row').filter({ hasText: copyName });
  await expect(row).toContainText('Import did not finish', { timeout: 15_000 });
});

test('Stop part way leaves a copy that Delete takes, and the original stays', async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const source = await buildSource(stamp);
  const before = new Set((await source.client.projects.list()).map((p) => p.id));
  const snapshot = stableStringify(await snapshotProject(source.client, source.projectId));
  const copyName = `Stopped copy ${stamp}`;
  const dialog = await startCopy(page, source, copyName, 3000);
  await dialog.getByRole('button', { name: 'Stop' }).click();
  await expect(dialog.getByText('Copy stopped')).toBeVisible({ timeout: 30_000 });
  await expect(
    dialog.getByText('This copy did not finish. Delete it and copy again.'),
  ).toBeVisible();
  const left = await madeSince(source.client, before);
  expect(left).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.locator('#delete-project-confirm').fill(copyName);
  await page.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByText(`Deleted “${copyName}”`)).toBeVisible({ timeout: 15_000 });
  const ids = new Set((await source.client.projects.list()).map((p) => p.id));
  expect(ids.has(left[0].id)).toBe(false);
  expect(stableStringify(await snapshotProject(source.client, source.projectId))).toBe(snapshot);
  await expect(dialog.getByRole('button', { name: 'Copy', exact: true })).toBeEnabled();
});
