import { readFileSync, writeFileSync } from 'node:fs';
import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { parseDelimited } from '../../plaid-ui/src/lib/delimited.js';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';

// Search hits out to a spreadsheet and back: search, Download CSV, fill two
// cells of a Coding column in the file, upload it in Bulk Edit's Update from
// a spreadsheet, map the column, apply, and find both values in Analyze
// after a reload, under one entry in History. Then the Frequencies view's
// download. On a project of its own, since the upload writes.

test.describe.configure({ mode: 'serial' });

let client;
let projectId;
let documentId;
let words;

const BOM = String.fromCharCode(0xfeff);

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Spreadsheet ${Date.now()}`,
    docName: 'Story one',
    body: 'kai pele kai nima',
  }));
  const project = await client.projects.get(projectId);
  const baseline = project.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const wordLayer = baseline.tokenLayers.find((l) => roleOf(l) === ROLES.WORD);
  // The field the coding pass writes, added before the upload as a person would.
  const coding = await client.spanLayers.create(wordLayer.id, 'Coding');
  await client.spanLayers.setConfig(coding.id, 'igt', 'scope', 'Word');
  const raw = await client.documents.get(documentId, true);
  words = raw.textLayers
    .flatMap((tl) => tl.tokenLayers)
    .find((l) => l.id === wordLayer.id)
    .tokens.sort((a, b) => a.begin - b.begin);
});

test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

// A search in the URL, which the tab runs on arrival.
const searchAt = (pattern) =>
  `/#/projects/${projectId}?tab=search&q=${encodeURIComponent(pattern)}`;

const download = async (page) => {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') };
};

// RFC 4180, as a spreadsheet saves it.
const toCsv = (rows) =>
  rows
    .map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(','))
    .join('\r\n');

test('hits go out to a file and come back into the words', async ({ page }, testInfo) => {
  await seedAuth(page);
  await page.goto(searchAt('w[form="kai"]'));
  await expect(page.getByText('2 hits in 1 sentence in 1 document')).toBeVisible({
    timeout: 20_000,
  });

  const out = await download(page);
  expect(out.name).toBe('hits w[form= kai ].csv');
  expect(out.text.startsWith(BOM)).toBe(true);
  const [header, ...rows] = parseDelimited(out.text, ',').map((r) => r.cells);
  expect(header.slice(-3)).toEqual(['Plaid ID', 'Document ID', 'Check']);
  const id = header.indexOf('Plaid ID');
  expect(rows.map((r) => r[id])).toEqual([words[0].id, words[2].id]);

  // Two cells filled in, as a person does it in a spreadsheet.
  const coding = header.indexOf('Coding');
  rows[0][coding] = 'TP';
  rows[1][coding] = 'FP';
  const edited = testInfo.outputPath('hits coded.csv');
  writeFileSync(edited, toCsv([header, ...rows]));

  await page.goto(`/#/projects/${projectId}?tab=bulk&op=sheet`);
  await page.locator('input[type="file"]').setInputFiles(edited);
  await expect(page.getByText('hits coded.csv · 2 rows · comma-separated')).toBeVisible();
  await page.getByRole('combobox', { name: 'Write Coding to' }).click();
  await page.getByRole('option', { name: 'Coding (word)' }).click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByRole('button', { name: 'Apply 2 changes' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('2 values written in 1 document.')).toBeVisible({ timeout: 20_000 });

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.reload();
  const cell = (w) => page.locator(`.igt-field[data-cell-key="wa:${w.id}:Coding"]`);
  await expect(cell(words[0])).toHaveValue('TP', { timeout: 20_000 });
  await expect(cell(words[2])).toHaveValue('FP');
  await expect(cell(words[1])).toHaveValue('');

  await page.getByRole('button', { name: 'History', exact: true }).click();
  const rail = page.getByRole('region', { name: 'History' });
  // One entry for the whole apply, both values under it.
  const entry = rail.locator('[data-history-item^="u:"]', {
    hasText: 'Update Coding from hits coded.csv (2 values)',
  });
  await expect(entry).toHaveCount(1, { timeout: 15_000 });
});

test('the frequency table goes out to a file', async ({ page }) => {
  await seedAuth(page);
  await page.goto(searchAt('w[form="kai"]@a count by a.form'));
  await expect(page.getByText('1 distinct value · 2 total occurrences')).toBeVisible({
    timeout: 20_000,
  });
  const out = await download(page);
  expect(out.name).toBe('frequencies w[form= kai ]@a count by a.form.csv');
  expect(out.text).toBe(`${BOM}Value,Count\r\nkai,2\r\n`);
});
