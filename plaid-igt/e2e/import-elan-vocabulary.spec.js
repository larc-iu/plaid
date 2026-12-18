import path from 'node:path';
import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { newElanProject, openWizard, chooseFiles, toReview, importAll } from './elanWizard.js';

// An .eaf with glossed morphemes through the ELAN wizard, its gloss tier
// answered Gloss and Create vocabulary left ticked: the project gets a
// vocabulary of one entry per form, morpheme type and gloss, each morpheme
// linked to its entry, all in the one import operation. A second file into
// the same project adds to that vocabulary, linking to the entries already
// there and making none twice. The project is deleted afterwards.
//
// ELAN_VOCAB_SHOTS names a folder for screenshots at 1400x800 of the gloss
// step, the review with the box, the vocabulary and the document.

const shots = process.env.ELAN_VOCAB_SHOTS || null;
const shoot = async (page, name) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
};

// One sentence: `words` are `[word, [[morpheme, gloss]...]]`.
const eaf = (words, translation) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wd = words.map(([w], i) => ref(`w${i}`, 'a1', w, i ? `w${i - 1}` : null)).join('');
  const morphs = words.flatMap(([, ms], i) =>
    ms.map(([m, g], j) => ({
      id: `m${i}_${j}`,
      word: `w${i}`,
      m,
      g,
      prev: j ? `m${i}_${j - 1}` : null,
    })),
  );
  const mb = morphs.map((x) => ref(x.id, x.word, x.m, x.prev)).join('');
  const gl = morphs.map((x) => ref(`g${x.id}`, x.id, x.g)).join('');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${words.map(([w]) => w).join(' ')}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${wd}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${mb}</TIER>
<TIER TIER_ID="ge" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${gl}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 'a1', translation)}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });

const FIRST = eaf(
  [
    [
      'los',
      [
        ['lo', 'the'],
        ['-s', 'PL'],
      ],
    ],
    [
      'perros',
      [
        ['perro', 'dog'],
        ['-s', 'PL'],
      ],
    ],
    [
      'ladran',
      [
        ['ladr', 'bark'],
        ['-an', '3PL'],
      ],
    ],
  ],
  'the dogs bark',
);
// "Lo" in capitals is "lo"; only gato "cat" is new.
const SECOND = eaf(
  [
    [
      'Los',
      [
        ['Lo', 'the'],
        ['-s', 'PL'],
      ],
    ],
    [
      'gatos',
      [
        ['gato', 'cat'],
        ['-s', 'PL'],
      ],
    ],
  ],
  'the cats',
);

let projectId = null;

test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

// Every morpheme of a document with the entry it links to, as `form gloss`.
const linked = async (client, documentId, vocab) => {
  const doc = await client.documents.get(documentId, true);
  const layers = doc.textLayers.flatMap((t) => t.tokenLayers);
  const morphemes = layers.find((l) => roleOf(l) === 'morpheme').tokens;
  const links = layers.flatMap((l) => l.vocabs || []).flatMap((v) => v.vocabLinks || []);
  const items = new Map(vocab.items.map((it) => [it.id, it]));
  return morphemes.map((m) => {
    const link = links.find((l) => l.tokens.includes(m.id));
    const item = link && items.get(link.vocabItem?.id ?? link.vocabItem);
    return item ? `${item.form} ${item.metadata.gloss}` : null;
  });
};

const answerGloss = (page) => async (title) => {
  if (title === 'Other tiers') {
    // Asked, never preselected.
    const gloss = page.getByRole('group', { name: 'Which tier is the gloss?' });
    await expect(gloss.getByRole('radio', { checked: true })).toHaveCount(0);
    await gloss.getByRole('radio', { name: 'ge', exact: true }).check();
    await expect(page.getByLabel('What ge becomes', { exact: true })).toHaveValue('__gloss__');
    await shoot(page, '1-gloss-step');
  }
};

test('glossed morphemes make a vocabulary in the same import, and a second import adds to it without duplicates', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  const name = `elan vocabulary ${Date.now()}`;
  projectId = await newElanProject(page, name);
  const before = new Date().toISOString();
  await chooseFiles(page, [file('first.eaf', FIRST)]);
  await toReview(page, answerGloss(page));
  const box = page.getByRole('checkbox', { name: 'Create vocabulary' });
  await expect(box).toBeChecked();
  // lo, s, perro, ladr, an: the two -s "PL" are one entry.
  await expect(page.getByText('5 entries', { exact: true })).toBeVisible();
  await expect(page.getByLabel('What ge becomes', { exact: true })).toHaveValue('__gloss__');
  await shoot(page, '2-review-box');
  await importAll(page, 1);

  let project = await client.projects.get(projectId);
  expect(project.vocabs.map((v) => v.name)).toEqual([name]);
  let vocab = await client.vocabLayers.get(project.vocabs[0].id, true);
  const entries = (v) => v.items.map((it) => `${it.form} ${it.metadata.gloss}`).sort();
  expect(entries(vocab)).toEqual(['an 3PL', 'ladr bark', 'lo the', 'perro dog', 's PL']);
  // The gloss field is tied to the entries' gloss.
  const ge = project.textLayers
    .flatMap((t) => t.tokenLayers)
    .flatMap((l) => l.spanLayers)
    .find((l) => l.name === 'ge');
  expect(ge.config.igt.lexiconField).toBe('gloss');
  const [first] = await client.projects.listDocuments(projectId);
  expect(await linked(client, first.id, vocab)).toEqual([
    'lo the',
    's PL',
    'perro dog',
    's PL',
    'ladr bark',
    'an 3PL',
  ]);
  // One import in the audit log: the entries and links in the same entry as
  // the document.
  const types = [
    'document/create',
    'vocab-item/bulk-create',
    'vocab-link/bulk-create',
    'vocab/create',
  ];
  const audit = await client.audit.list({ startTime: before, opTypes: types });
  expect(audit.map((e) => e.message)).toEqual(['Import ELAN corpus']);
  expect([...new Set(audit[0].ops.map((o) => o.type))].sort()).toEqual(types);

  await page.goto(`/#/vocabularies/${vocab.id}`);
  await expect(page.getByText('perro', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await shoot(page, '3-vocabulary');
  await page.goto(`/#/projects/${projectId}/documents/${first.id}`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await shoot(page, '4-document');

  // The same project again: the gloss is the field the first import made,
  // offered as that field alone and chosen to start, and the entries already
  // there are linked to.
  await openWizard(page, projectId);
  await chooseFiles(page, [file('second.eaf', SECOND)]);
  await toReview(page, async (title) => {
    if (title !== 'Other tiers') return;
    // Asked here too: ge, placed in the project's own gloss field, is it.
    const gloss = page.getByRole('group', { name: 'Which tier is the gloss?' });
    await expect(gloss.getByRole('radio', { name: 'ge', exact: true })).toBeChecked();
    // The project's own gloss field, marked as the gloss.
    const field = page.getByLabel('Field for ge', { exact: true });
    await expect(field).toHaveValue('ge');
    await expect(field.locator('option:checked')).toHaveText('ge, the gloss');
  });
  await expect(page.getByRole('checkbox', { name: `Add to “${name}”` })).toBeChecked();
  await expect(
    page.getByText('1 new entry, 3 morphemes linked to entries already there', { exact: true }),
  ).toBeVisible();
  await shoot(page, '5-review-existing');
  await importAll(page, 1);

  project = await client.projects.get(projectId);
  expect(project.vocabs).toHaveLength(1);
  vocab = await client.vocabLayers.get(project.vocabs[0].id, true);
  expect(entries(vocab)).toEqual([
    'an 3PL',
    'gato cat',
    'ladr bark',
    'lo the',
    'perro dog',
    's PL',
  ]);
  const second = (await client.projects.listDocuments(projectId)).find((d) => d.name === 'second');
  expect(await linked(client, second.id, vocab)).toEqual(['lo the', 's PL', 'gato cat', 's PL']);
});
