import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import {
  newElanProject,
  chooseFiles,
  toTable,
  importAll,
  becomes,
  menus,
  structureTab,
  toStructure,
} from './elanWizard.js';

// Glosses and Morpheme Type are one tier each under a tier on Morphemes, here
// mb. Set while ge
// and gl, ty and mt were in separate files, a file added afterwards with all
// four puts two of each in one pattern: Import is off and the card names
// the pattern and the tiers. With one of each assigned elsewhere it imports,
// and the morpheme type is stored. The project is deleted afterwards.

const SHOTS = process.env.ELAN_TWICE_SHOTS || null;

const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
// One sentence "a b c" with words ab and c, morphemes a, b and c, and each
// tier of `under` (name, values) on the morphemes.
const eaf = (under) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>ab c</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 's1', 'ab')}${ref('w2', 's1', 'c', 'w1')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'a-')}${ref('m2', 'w1', 'b', 'm1')}${ref('m3', 'w2', 'c')}</TIER>
${under
  .map(
    ([name, values]) =>
      `<TIER TIER_ID="${name}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${values.map((v, i) => ref(`${name}${i}`, `m${i + 1}`, v)).join('')}</TIER>`,
  )
  .join('\n')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
const GE = ['ge', ['GA', 'GB', 'GC']];
const GL = ['gl', ['LA', 'LB', 'LC']];
const TY = ['ty', ['prefix', 'root', 'root']];
const MT = ['mt', ['prefix', 'stem', 'root']];
const file = (name, under) => ({ name, mimeType: 'text/xml', buffer: eaf(under) });

const projects = [];
test.afterAll(async () => {
  for (const id of projects)
    await makeClient()
      .projects.delete(id)
      .catch(() => {});
});

test('two tiers of Glosses or of Morpheme Type in one pattern refuse Import until one is assigned elsewhere', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const pid = await newElanProject(page, `elan twice ${Date.now()}`);
  projects.push(pid);
  await chooseFiles(page, [file('g-a.eaf', [GE, TY]), file('g-c.eaf', [GL, MT])]);
  await toTable(page, ['tx'], { wd: 'words', mb: 'morphemes' });
  for (const i of [1, 2]) {
    await toStructure(page, i);
    for (const [tier, value] of [
      ['ge', 'glosses'],
      ['gl', 'glosses'],
      ['ty', 'morphType'],
      ['mt', 'morphType'],
    ])
      if (await menus(page, tier).count()) await becomes(page, tier).selectOption(value);
  }
  await expect(page.getByRole('button', { name: 'Import 2 documents', exact: true })).toBeEnabled();

  // g-b has all four: a third pattern, with two of each.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await chooser).setFiles([file('g-b.eaf', [GE, GL, TY, MT])]);
  await expect(page.getByText('g-b.eaf').first()).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Tiers', exact: true })).toBeVisible();

  const card = page.locator('section[aria-labelledby="import-card"]');
  const importButton = page.getByRole('button', { name: 'Import 3 documents', exact: true });
  await expect(card.locator('[data-twice]')).toHaveText([
    'Pattern 3: 2 tiers under mb assigned to Glosses (ge, gl). Assign one elsewhere.',
    'Pattern 3: 2 tiers under mb assigned to Morpheme Type (ty, mt). Assign one elsewhere.',
  ]);
  await expect(importButton).toBeDisabled();
  await expect(structureTab(page, 3)).not.toContainText('Done');
  // The tab names both.
  await expect(structureTab(page, 3)).toContainText('Glosses on 2 tiers, Morpheme Type on 2 tiers');
  await toStructure(page, 3);
  for (const tier of ['ge', 'gl', 'ty', 'mt']) await expect(becomes(page, tier)).toBeEnabled();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/blocked-1280.png`, fullPage: true });

  // One of each assigned elsewhere.
  await becomes(page, 'mt').selectOption('onMorpheme');
  await expect(card.locator('[data-twice]')).toHaveText([
    'Pattern 3: 2 tiers under mb assigned to Glosses (ge, gl). Assign one elsewhere.',
  ]);
  await expect(structureTab(page, 3)).toContainText('Glosses on 2 tiers');
  await expect(structureTab(page, 3)).not.toContainText('Morpheme Type');
  await expect(importButton).toBeDisabled();
  await becomes(page, 'gl').selectOption('onMorpheme');
  await expect(card.locator('[data-twice]')).toHaveCount(0);
  await expect(structureTab(page, 3)).toContainText('Done');
  await importAll(page, 3);

  const client = makeClient();
  const docs = await client.projects.listDocuments(pid);
  const gb = docs.find((d) => d.name.startsWith('g-b'));
  const raw = await client.documents.get(gb.id, true);
  const layers = raw.textLayers[0].tokenLayers;
  const morphemes = layers
    .find((l) => l.config?.plaid?.role === 'morpheme')
    .tokens.sort((x, y) => x.begin - y.begin || (x.precedence ?? 0) - (y.precedence ?? 0));
  expect(morphemes.map((t) => t.metadata?.morphType ?? null)).toEqual(['prefix', 'root', 'root']);
});
