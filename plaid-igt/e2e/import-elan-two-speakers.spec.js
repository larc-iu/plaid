import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { newElanProject, chooseFiles, importAll, becomes, menus } from './elanWizard.js';

// ELAN's FLEx import shape with two speakers in one file: A_ and B_ tiers of
// sentences, words, morphemes, glosses and morpheme types (the owner,
// 2026-12-21). The gloss and type tiers under the morphemes are assigned by
// no preset and wait. Each speaker's gloss tier under that speaker's own
// morphemes may be Glosses, and each type tier Morpheme Type: both speakers'
// glosses and types are stored and make the vocabulary. A second gloss tier
// under the same morphemes is refused, saying why. Then a tier on Sentences
// under another on Sentences is named on the card, and Import stays on.
// Invented words. The projects are deleted afterwards.
//
// ELAN_TWO_SHOTS names a folder for screenshots at 1280.

const SHOTS = process.env.ELAN_TWO_SHOTS || null;

const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
// One speaker's tiers: a sentence "melo tavi", melo of mel and -o, tavi of
// one morpheme, each glossed and typed. `at` is the index of its time slots.
const speaker = (p, slot, glosses) => `
<TIER TIER_ID="${p}_phrase-txt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${p}s" TIME_SLOT_REF1="t${slot}" TIME_SLOT_REF2="t${slot + 1}"><ANNOTATION_VALUE>melo tavi</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="${p}_word-txt" LINGUISTIC_TYPE_REF="sub" PARENT_REF="${p}_phrase-txt">${ref(`${p}w1`, `${p}s`, 'melo')}${ref(`${p}w2`, `${p}s`, 'tavi', `${p}w1`)}</TIER>
<TIER TIER_ID="${p}_morph-txt" LINGUISTIC_TYPE_REF="sub" PARENT_REF="${p}_word-txt">${ref(`${p}m1`, `${p}w1`, 'mel')}${ref(`${p}m2`, `${p}w1`, '-o', `${p}m1`)}${ref(`${p}m3`, `${p}w2`, 'tavi')}</TIER>
<TIER TIER_ID="${p}_morph-gls-en" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="${p}_morph-txt">${glosses.map((g, i) => ref(`${p}g${i}`, `${p}m${i + 1}`, g)).join('')}</TIER>
<TIER TIER_ID="${p}_morph-type" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="${p}_morph-txt">${['stem', 'suffix', 'root'].map((y, i) => ref(`${p}y${i}`, `${p}m${i + 1}`, y)).join('')}</TIER>`;
const TWO = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="3000"/></TIME_ORDER>
${speaker('A', 1, ['sing', 'PST', 'bird'])}
${speaker('B', 3, ['sing', 'PST', 'egg'])}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);

// A sentence tier with a second tier of the same sentences under it.
const NESTED = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>melo tavi</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="tx2" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('c1', 's1', 'melo tavi')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 's1', 'the bird sang')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });

const projects = [];
test.afterAll(async () => {
  for (const id of projects)
    await makeClient()
      .projects.delete(id)
      .catch(() => {});
});

const pick = async (page, settings) => {
  for (const [tier, value] of settings) await becomes(page, tier).selectOption(value);
};

test('two speakers’ gloss and type tiers, each under its own morphemes, import as glosses and types', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const name = `elan two speakers ${Date.now()}`;
  const pid = await newElanProject(page, name);
  projects.push(pid);
  await chooseFiles(page, [file('two.eaf', TWO)]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Tiers', exact: true })).toBeVisible();

  await pick(page, [
    ['A_phrase-txt', 'sentences'],
    ['B_phrase-txt', 'sentences'],
    ['A_word-txt', 'words'],
    ['B_word-txt', 'words'],
    ['A_morph-txt', 'morphemes'],
    ['B_morph-txt', 'morphemes'],
  ]);
  // No preset under the morphemes: the four wait, and so does Import.
  const importButton = page.getByRole('button', { name: 'Import 1 document', exact: true });
  for (const tier of ['A_morph-gls-en', 'A_morph-type', 'B_morph-gls-en', 'B_morph-type'])
    await expect(becomes(page, tier)).toHaveValue('');
  await expect(page.getByText('4 tiers unassigned', { exact: true })).toBeVisible();
  await expect(importButton).toBeDisabled();

  await pick(page, [
    ['A_morph-gls-en', 'glosses'],
    ['A_morph-type', 'morphType'],
  ]);
  // B's tiers lie under B's morphemes: Glosses and Morpheme Type stay open.
  for (const [tier, value] of [
    ['B_morph-gls-en', 'glosses'],
    ['B_morph-type', 'morphType'],
  ])
    await expect(becomes(page, tier).locator(`option[value="${value}"]`)).toBeEnabled();
  // A second tier under A's morphemes: closed, saying why.
  await expect(becomes(page, 'A_morph-type').locator('option[value="glosses"]')).toBeDisabled();
  await expect(becomes(page, 'A_morph-type').locator('option[value="glosses"]')).toHaveAttribute(
    'title',
    'A_morph-gls-en under A_morph-txt is already assigned to Glosses',
  );
  await pick(page, [
    ['B_morph-gls-en', 'glosses'],
    ['B_morph-type', 'morphType'],
  ]);
  const card = page.locator('section[aria-labelledby="import-card"]');
  await expect(card.locator('[data-twice]')).toHaveCount(0);
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0);
  await expect(page.getByText('4 entries', { exact: true })).toBeVisible();
  await expect(importButton).toBeEnabled();
  if (SHOTS) {
    await expect(page.locator('[data-building]')).toHaveCount(0);
    await page.getByRole('heading', { level: 1 }).click();
    await page.screenshot({ path: `${SHOTS}/two-speakers-1280.png`, fullPage: true });
  }
  await importAll(page, 1);

  const client = makeClient();
  const [doc] = await client.projects.listDocuments(pid);
  const raw = await client.documents.get(doc.id, true);
  const layers = raw.textLayers.flatMap((t) => t.tokenLayers);
  const morphLayer = layers.find((l) => roleOf(l) === 'morpheme');
  const morphemes = [...morphLayer.tokens].sort(
    (x, y) => x.begin - y.begin || (x.precedence ?? 0) - (y.precedence ?? 0),
  );
  const gloss = morphLayer.spanLayers.find((l) => l.name === 'Gloss');
  const glossOf = (m) => gloss.spans.find((s) => s.tokens.includes(m.id))?.value ?? null;
  expect(morphemes.map((m) => [glossOf(m), m.metadata?.morphType ?? null])).toEqual([
    ['sing', 'stem'],
    ['PST', 'suffix'],
    ['bird', 'root'],
    ['sing', 'stem'],
    ['PST', 'suffix'],
    ['egg', 'root'],
  ]);
  // The vocabulary: one entry per form, type and gloss, both speakers'.
  const project = await client.projects.get(pid);
  const vocab = await client.vocabLayers.get(project.vocabs[0].id, true);
  expect(vocab.items.map((it) => `${it.form} ${it.metadata.gloss}`).sort()).toEqual([
    'mel sing',
    'o PST',
    'tavi bird',
    'tavi egg',
  ]);
});

test('a tier on Sentences under another on Sentences is named on the card, and Import stays on', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const pid = await newElanProject(page, `elan nested sentences ${Date.now()}`);
  projects.push(pid);
  await chooseFiles(page, [file('nested.eaf', NESTED)]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Tiers', exact: true })).toBeVisible();
  await pick(page, [['tx', 'sentences']]);
  const card = page.locator('section[aria-labelledby="import-card"]');
  await expect(card.locator('[data-doubled]')).toHaveCount(0);
  // tx2 and ft were preset to Sentence Field: tx2 set to Sentences.
  await expect(menus(page, 'tx2')).toHaveValue('onSentence');
  await becomes(page, 'tx2').selectOption('sentences');
  await expect(card.locator('[data-doubled]')).toHaveText([
    'tx2 is under tx, and both are assigned to Sentences. Each sentence will be imported twice.',
  ]);
  const importButton = page.getByRole('button', { name: 'Import 1 document', exact: true });
  await expect(importButton).toBeEnabled();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/doubled-sentences-1280.png`, fullPage: true });
  await importAll(page, 1);
  const [doc] = await makeClient().projects.listDocuments(pid);
  const raw = await makeClient().documents.get(doc.id, true);
  expect(raw.textLayers[0].text.body).toBe('melo tavi\nmelo tavi');
});
