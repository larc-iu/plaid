import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { chooseFiles, importAll, newElanProject, newPraatProject, toTable } from './elanWizard.js';

// The times of words from an ELAN file's own word tier: kept by the import,
// which says so, written by the exports to ELAN and to Praat, and the same
// once each export is imported into a project of its own. The projects are
// deleted afterwards.

// Ben's second word ends after its sentence does.
const TIERS = [
  ['tx@Ana', null, [['mi pa', 1000, 3000]]],
  [
    'wd@Ana',
    'tx@Ana',
    [
      ['mi', 1200, 1500],
      ['pa', 1500, 2750],
    ],
  ],
  ['tx@Ben', null, [['so ro', 2500, 3500]]],
  [
    'wd@Ben',
    'tx@Ben',
    [
      ['so', 2500, 3000],
      ['ro', 3000, 3600],
    ],
  ],
];
const slots = [];
const slot = (ms) => `t${slots.push(ms)}`;
const tiers = TIERS.map(([id, parent, anns], i) => {
  const held = anns.map(
    ([value, begin, end], j) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${i}_${j}" TIME_SLOT_REF1="${slot(begin)}" TIME_SLOT_REF2="${slot(end)}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
  );
  const type = parent ? `incl" PARENT_REF="${parent}` : 'top';
  return `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}">${held.join('')}</TIER>`;
});
const ALIGNED = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map((ms, i) => `<TIME_SLOT TIME_SLOT_ID="t${i + 1}" TIME_VALUE="${ms}"/>`).join('')}</TIME_ORDER>
${tiers.join('\n')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="incl" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
</ANNOTATION_DOCUMENT>`);

const projects = [];

test.afterAll(async () => {
  for (const id of projects)
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
});

/** Each word of the project's one document, with its time. */
const timesOf = async (projectId) => {
  const client = makeClient();
  const [{ id }] = await client.projects.listDocuments(projectId);
  const doc = await client.documents.get(id, true);
  const [text] = doc.textLayers.filter((l) => l.text).map((l) => l.text);
  return doc.textLayers
    .flatMap((l) => l.tokenLayers)
    .find((l) => l.config?.plaid?.role === 'word')
    .tokens.toSorted((a, b) => a.begin - b.begin)
    .map((t) => [[...text.body].slice(t.begin, t.end).join(''), t.metadata?.timing ?? null]);
};

/** Export the whole project in `format`, from a preset made for it. */
const exportAs = async (page, projectId, format, ending) => {
  await page.goto(`/#/projects/${projectId}/export`);
  await page.getByRole('button', { name: 'New preset' }).click();
  await page.locator('#new-preset-format').click();
  await page.getByRole('option', { name: format, exact: true }).click();
  await page.locator('#new-preset-name').fill(`times ${ending}`);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Run this export' })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  const files = unzipSync(readFileSync(await download.path()));
  const [name, bytes] = Object.entries(files).find(([n]) => n.endsWith(ending));
  return {
    name: name.split('/').pop(),
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(bytes),
  };
};

test('word times come in from ELAN and go out to ELAN and Praat and back', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const first = await newElanProject(page, `word times ${Date.now()}`);
  projects.push(first);
  await chooseFiles(page, [{ name: 'talk.eaf', mimeType: 'text/xml', buffer: ALIGNED }]);
  await toTable(page, ['tx@'], { 'wd@': 'words' });
  await page.getByText('Changes on import').first().click();
  await expect(page.getByText('3 word times kept')).toBeVisible();
  await expect(page.getByText("1 word time outside its sentence's time not kept")).toBeVisible();
  await importAll(page, 1);
  const times = [
    ['mi', { begin: 1.2, end: 1.5, of: 'mi' }],
    ['pa', { begin: 1.5, end: 2.75, of: 'pa' }],
    ['so', { begin: 2.5, end: 3, of: 'so' }],
    ['ro', null],
  ];
  expect(await timesOf(first)).toEqual(times);

  const eaf = await exportAs(page, first, 'ELAN annotation file (.eaf)', '.eaf');
  expect(eaf.buffer.toString()).toContain('TIER_ID="Word time@Ben"');
  const second = await newElanProject(page, `word times ELAN ${Date.now()}`);
  projects.push(second);
  await chooseFiles(page, [eaf]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // The tiers of times are read as times, and are no tiers to assign.
  await expect(page.locator('[data-row-name^="Word@"]').first()).toBeVisible();
  await expect(page.locator('[data-row-name^="Word time"]')).toHaveCount(0);
  await assignRest(page, { 'Sentence@': 'sentences', 'Word@': 'words' });
  await importAll(page, 1);
  expect(await timesOf(second)).toEqual(times);

  const grid = await exportAs(page, first, 'Praat TextGrid (.TextGrid)', '.TextGrid');
  const third = await newPraatProject(page, `word times Praat ${Date.now()}`);
  projects.push(third);
  await chooseFiles(page, [grid]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('[data-row-name^="Words@"]').first()).toBeVisible();
  await expect(page.locator('[data-row-name^="Word time"]')).toHaveCount(0);
  await assignRest(page, { 'Sentence@': 'sentences' });
  await page.getByText('Changes on import').first().click();
  await expect(page.getByText('3 word times kept')).toBeVisible();
  await importAll(page, 1);
  // "ro" has no time, and is a word all the same.
  expect(await timesOf(third)).toEqual(times);
});

/** Set the tiers named, and leave out the rest. */
async function assignRest(page, settings) {
  for (const [name, becomes] of Object.entries(settings)) {
    const menu = page.locator(`[data-row-name="${name}"] select[data-becomes]`).first();
    await menu.selectOption(becomes);
  }
  const rest = page.getByRole('button', { name: /^Leave out \d+ unassigned$/ });
  if (await rest.isVisible()) await rest.click();
}
