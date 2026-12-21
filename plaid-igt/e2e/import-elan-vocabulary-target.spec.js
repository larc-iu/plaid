import path from 'node:path';
import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import {
  newElanProject,
  openWizard,
  chooseFiles,
  toTable,
  importAll,
  becomes,
} from './elanWizard.js';
import { buildItemNumbers } from '../../plaid-convert/src/igt/domain/vocabDictionary.js';

// The ELAN import into a project with two vocabularies of its own: the
// Import card's vocabulary line has a menu of them, on the first (the fixed
// rule's pick), and Entries, folded, lists the entries the import would
// make. The person chooses the second: the entries go into it and nowhere
// else, and are the entries the list showed, numbered as the vocabulary page
// numbers them (lo beside the lo already there). The same file again makes
// no entry and links to them. The project is deleted afterwards.
//
// ELAN_VOCAB_TARGET_SHOTS names a folder for screenshots, at 1280 and 1000
// wide, of the card with Entries folded, open with a dozen entries, open with
// the list's limit reached, and the menu.

const shots = process.env.ELAN_VOCAB_TARGET_SHOTS || null;

// One sentence: `words` are `[word, [[morpheme, gloss, pos]...]]`, the part
// of speech in a tier `pos`.
const eaf = (words) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wd = words.map(([w], i) => ref(`w${i}`, 'a1', w, i ? `w${i - 1}` : null)).join('');
  const morphs = words.flatMap(([, ms], i) =>
    ms.map(([m, g, ps], j) => ({
      id: `m${i}_${j}`,
      word: `w${i}`,
      m,
      g,
      ps,
      prev: j ? `m${i}_${j - 1}` : null,
    })),
  );
  const mb = morphs.map((x) => ref(x.id, x.word, x.m, x.prev)).join('');
  const gl = morphs.map((x) => ref(`g${x.id}`, x.id, x.g)).join('');
  const ps = morphs
    .filter((x) => x.ps)
    .map((x) => ref(`p${x.id}`, x.id, x.ps))
    .join('');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${words.map(([w]) => w).join(' ')}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${wd}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${mb}</TIER>
<TIER TIER_ID="ge" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${gl}</TIER>
<TIER TIER_ID="pos" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ps}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};
const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });

// A dozen entries: lo, -s, perro, ladr, -an, and seven more.
const STORY = eaf([
  [
    'los',
    [
      ['lo', 'the', 'det'],
      ['-s', 'PL'],
    ],
  ],
  [
    'perros',
    [
      ['perro', 'dog', 'n'],
      ['-s', 'PL'],
    ],
  ],
  [
    'ladran',
    [
      ['ladr', 'bark', 'v'],
      ['-an', '3PL'],
    ],
  ],
  ['y', [['y', 'and', 'conj']]],
  ['el', [['el', 'the', 'det']]],
  ['gato', [['gato', 'cat', 'n']]],
  [
    'come',
    [
      ['com', 'eat', 'v'],
      ['-e', '3SG'],
    ],
  ],
  ['mucho', [['mucho', 'much', 'adv']]],
  ['en', [['en', 'in', 'p']]],
  ['casa', [['casa', 'house', 'n']]],
]);
// More than the list holds: 64 entries.
const LONG = eaf(Array.from({ length: 64 }, (_, i) => [`p${i}`, [[`p${i}`, `g${i}`, 'n']]]));

let projectId = null;
test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const card = (page) => page.getByRole('region', { name: 'Import', exact: true });
const menu = (page) => page.locator('select[data-vocabulary-target]');
const fold = (page) => page.getByRole('button', { name: 'Entries', exact: true });

// The list's rows as they read: `[form, number, gloss, uses]`.
const previewRows = (page) =>
  page.locator('[data-preview-entry]').evaluateAll((lis) =>
    lis.map((li) => {
      const [label, gloss, uses] = li.querySelectorAll(':scope > div > *');
      const sub = label.querySelector('sub');
      return [
        label.firstChild.textContent,
        sub ? sub.textContent : '',
        gloss.textContent,
        Number(uses.textContent),
      ];
    }),
  );

// `end`: the list scrolled to its last line.
const shoot = async (page, name, { end = false } = {}) => {
  if (!shots) return;
  for (const width of [1280, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    await card(page).scrollIntoViewIfNeeded();
    if (end) {
      await page
        .locator('[data-vocabulary-preview] .overflow-y-auto')
        .evaluate((el) => el.scrollTo(0, el.scrollHeight));
    }
    await card(page).screenshot({ path: path.join(shots, `${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
};

const setTiers = async (page) => {
  await toTable(page);
  await becomes(page, 'ge').selectOption('glosses');
  await becomes(page, 'pos').selectOption('entry');
};

test('the entries go into the vocabulary chosen, as the list showed them', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  projectId = await newElanProject(page, `elan vocabulary target ${Date.now()}`);
  const a = await client.vocabLayers.create(projectId, 'Lexicon A');
  const b = await client.vocabLayers.create(projectId, 'Lexicon B');
  // A lo of another gloss: the new lo is told apart from it.
  await client.vocabItems.create(b.id, 'lo', { gloss: 'it' });
  await openWizard(page, projectId);
  await chooseFiles(page, [file('story.eaf', STORY)]);
  await setTiers(page);

  // The menu, on the rule's pick, the first.
  await expect(menu(page)).toHaveValue(a.id);
  await expect(menu(page).locator('option')).toHaveText(['Lexicon A', 'Lexicon B']);
  await expect(page.getByRole('checkbox', { name: 'Add to “Lexicon A”' })).toBeChecked();
  await expect(
    card(page).getByText('13 new entries, 0 morphemes linked to existing entries'),
  ).toBeVisible();
  await expect(page.locator('[data-preview-entry]')).toHaveCount(0);
  await shoot(page, '1-folded');
  await menu(page).focus();
  await shoot(page, '4-menu');

  await menu(page).selectOption(b.id);
  await expect(page.getByRole('checkbox', { name: 'Add to “Lexicon B”' })).toBeChecked();
  await expect(
    card(page).getByText('13 new entries, 0 morphemes linked to existing entries'),
  ).toBeVisible();
  await fold(page).click();
  const shown = await previewRows(page);
  expect(shown).toHaveLength(13);
  // The lo the import makes is the second of its spelling.
  expect(shown.find(([form, , gloss]) => form === 'lo' && gloss === 'the')).toEqual([
    'lo',
    '2',
    'the',
    1,
  ]);
  expect(shown.find(([form]) => form === 's')).toEqual(['s', '', 'PL', 2]);
  await expect(
    page.locator('[data-preview-entry]').filter({ hasText: 'POS: n' }).first(),
  ).toBeVisible();
  await shoot(page, '2-open');
  await shoot(page, '2-open-end', { end: true });

  await importAll(page, 1);
  const stored = await client.vocabLayers.get(b.id, true);
  const numbers = buildItemNumbers(stored.items);
  const made = stored.items.filter((it) => it.form !== 'lo' || it.metadata.gloss !== 'it');
  // The entries made are the rows shown, in their order, numbered as the
  // vocabulary page numbers them.
  expect(made.map((it) => [it.form, numbers.get(it.id) || '', it.metadata.gloss])).toEqual(
    shown.map(([form, number, gloss]) => [form, number, gloss]),
  );
  expect(made.find((it) => it.form === 'perro').metadata.pos).toBe('n');
  // Nowhere else: Lexicon A has none, and no vocabulary was made.
  expect((await client.vocabLayers.get(a.id, true)).items).toEqual([]);
  expect((await client.projects.get(projectId)).vocabs.map((v) => v.name).sort()).toEqual([
    'Lexicon A',
    'Lexicon B',
  ]);

  // The same file again into Lexicon B: no entry, every morpheme linked.
  await openWizard(page, projectId);
  await chooseFiles(page, [file('story.eaf', STORY)]);
  await setTiers(page);
  await menu(page).selectOption(b.id);
  await expect(
    card(page).getByText('0 new entries, 14 morphemes linked to existing entries'),
  ).toBeVisible();
  await fold(page).click();
  await expect(card(page).getByRole('heading', { name: 'Existing entries' })).toBeVisible();
  await expect(page.locator('[data-preview-entry]')).toHaveCount(10);
  await expect(card(page).getByText('and 3 more', { exact: true })).toBeVisible();
  await importAll(page, 1);
  expect((await client.vocabLayers.get(b.id, true)).items).toHaveLength(stored.items.length);
  expect((await client.vocabLayers.get(a.id, true)).items).toEqual([]);

  if (shots) {
    await openWizard(page, projectId);
    await chooseFiles(page, [file('long.eaf', LONG)]);
    await setTiers(page);
    await fold(page).click();
    await expect(page.locator('[data-preview-entry]')).toHaveCount(50);
    await expect(card(page).getByText('and 14 more', { exact: true })).toBeVisible();
    await shoot(page, '3-limit', { end: true });
  }
});
