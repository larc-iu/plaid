import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { openTab as clickTab } from '../../plaid-ui/e2e/tabs.js';

// TEST_PLAN surrounding-workflow rows driven end to end on one throwaway
// document: Baseline save (C3-01 append without a confirm, C3-02 destructive
// edit with the confirm modal), the built-in tokenizer (C4-01), the Auto-analyze
// dialog (B15-01/02/03), Copy as IGT (C5-09), and rename/delete from the
// Metadata tab (C2-02). Lives in a project of its own with one lexicon: on
// the shared fixture, a vocabulary another spec made and deleted meanwhile
// failed Auto-analyze's link step (FLK4-3), and another spec's analysis
// service could be online there. The document is deleted by the last test,
// and the project in afterAll.

const STAMP = Date.now();
const FORMS = [`zork${STAMP}`, `blip${STAMP}`, `quux${STAMP}`];
const BODY = `${FORMS[0]} ${FORMS[1]}, ${FORMS[2]}. Adiós!`;

let client;
let projectId;
let documentId;
let glossLayerId;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await createScratchProject({
    name: `workflow ${STAMP}`,
    docName: 'other',
    body: 'otro texto',
  }));
  await client.vocabLayers.create(projectId, 'IGT Lexicon');
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  glossLayerId = textLayer.tokenLayers
    .find((l) => roleOf(l) === ROLES.MORPHEME)
    .spanLayers.find((s) => s.name === 'Gloss').id;
  const vocab = full.vocabs.find((v) => v.name === 'IGT Lexicon');
  for (const f of FORMS) await client.vocabItems.create(vocab.id, f);
  const created = await client.documents.create(projectId, `workflow ${STAMP}`);
  documentId = created.id;
});

test.afterAll(async () => {
  if (!projectId) return;
  const { vocabs = [] } = await client.projects.get(projectId).catch(() => ({}));
  await client.projects.delete(projectId).catch(() => {});
  for (const v of vocabs) await client.vocabLayers.delete(v.id).catch(() => {});
});

async function openTab(page, tab) {
  if (page.url() !== 'about:blank') await page.goto('about:blank');
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=${tab}`);
  await page.waitForLoadState('networkidle');
}
const rawDoc = () => client.documents.get(documentId, true);
const layerOf = async (role) =>
  (await rawDoc()).textLayers[0].tokenLayers.find((l) => roleOf(l) === role);
const wordContents = async () => {
  const r = await rawDoc();
  const body = [...r.textLayers[0].text.body];
  return (await layerOf(ROLES.WORD)).tokens
    .sort((a, b) => a.begin - b.begin)
    .map((t) => body.slice(t.begin, t.end).join(''));
};

test('C3 first save creates the sentence partition; C4-01 the built-in tokenizer separates punctuation', async ({
  page,
}) => {
  await openTab(page, 'baseline');
  // An empty document opens straight into the editor; one with text waits
  // behind Edit text.
  await page.locator('textarea#baseline-text, button:has-text("Edit text")').first().waitFor();
  const editButton = page.getByRole('button', { name: 'Edit text' });
  if (await editButton.isVisible()) await editButton.click();
  await page.getByPlaceholder('Type or paste the text').fill(BODY);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.waitForLoadState('networkidle');
  await expect.poll(async () => (await layerOf(ROLES.SENTENCE)).tokens.length).toBe(1);
  await openTab(page, 'tokenize');
  // The Tokens header opens the run dialog; the run itself is its Tokenize button.
  await page.getByRole('button', { name: 'Tokenize', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Tokenize', exact: true }).click();
  await expect
    .poll(async () => (await wordContents()).length, { timeout: 15_000 })
    .toBeGreaterThan(3);
  const words = await wordContents();
  // Punctuation is left OUT of the word tokens (it stays baseline-only text).
  expect(words).toEqual([FORMS[0], FORMS[1], FORMS[2], 'Adiós']);
  await openTab(page, 'analyze');
  await expect(page.locator('[title=",: not part of any word"]')).toHaveCount(1);
});

test('B15-01/02/03: the Auto-analyze dialog cancels cleanly, and Accept suggestions links', async ({
  page,
}) => {
  await openTab(page, 'analyze');
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  const openDialog = async () => {
    await page.getByRole('button', { name: /Auto-analyze/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Auto-analyze');
    return dialog;
  };
  const dialog = await openDialog();
  // Three step lines (translate, copy unambiguous analyses, segment and
  // gloss): with no linking service online, linking is no step. No
  // translation or analysis service is online, so those steps are disabled.
  await expect(dialog.getByRole('checkbox')).toHaveCount(3);
  await expect(dialog.getByRole('group', { name: /to lexicon entries$/ })).toHaveCount(0);
  // The footer dismiss; the corner X carries the same accessible name.
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openDialog();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.locator('button.igt-vocab__hint--machine').count()).toBe(0);
  // Each of the three forms has its one entry: suggested in gray, and
  // nothing written for them yet.
  await expect(page.locator('button.igt-vocab__hint--guess')).toHaveCount(3, { timeout: 15_000 });
  const seenToasts = new Set();
  const poll = setInterval(async () => {
    try {
      for (const t of await page.locator('[data-sonner-toast]').allInnerTexts())
        seenToasts.add(t.replace(/\s+/g, ' '));
    } catch {
      /* page gone */
    }
  }, 100);
  await page.getByRole('button', { name: 'Accept suggestions' }).click();
  await expect(page.locator('button.igt-vocab__hint--machine')).toHaveCount(3, { timeout: 15_000 });
  await expect(page.locator('button.igt-vocab__hint--guess')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept suggestions' })).toBeDisabled();
  await page.waitForTimeout(300);
  clearInterval(poll);
  const toasts = [...seenToasts];
  expect(
    toasts.some((t) => /Suggestions accepted/.test(t) && /Linked 3 /.test(t)),
    JSON.stringify(toasts),
  ).toBe(true);
});

test('C5-09: Copy as IGT puts the interlinear text on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openTab(page, 'analyze');
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  const copy = page.locator('.igt-copy__btn').first();
  await copy.click();
  await expect(copy).toHaveText(/Copied/);
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain(FORMS[1]);
  expect(text).toContain('Adiós');
});

test('C3-01/02: appending needs no confirm and extends the sentence; a mid-text edit confirms and carries its annotations', async ({
  page,
}) => {
  const morph = (await layerOf(ROLES.MORPHEME)).tokens;
  const wl = await layerOf(ROLES.WORD);
  const body = [...(await rawDoc()).textLayers[0].text.body];
  const wordAt = (form) => wl.tokens.find((t) => body.slice(t.begin, t.end).join('') === form);
  const mOf = (w) => morph.find((m) => m.begin === w.begin && m.end === w.end);
  await client.spans.create(glossLayerId, [mOf(wordAt(FORMS[0])).id], 'DET');
  await client.spans.create(glossLayerId, [mOf(wordAt(FORMS[1])).id], 'HUMAN');

  await openTab(page, 'baseline');
  await page.getByRole('button', { name: 'Edit text' }).click();
  const ta = page.getByPlaceholder('Type or paste the text');
  await ta.fill(`${BODY} equal`);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect
    .poll(async () => (await layerOf(ROLES.SENTENCE)).tokens[0]?.end, { timeout: 10_000 })
    .toBe([...`${BODY} equal`].length);

  await page.getByRole('button', { name: 'Edit text' }).click();
  await ta.fill(`a ${FORMS[1]}, ${FORMS[2]}. Adiós! equal`);
  await page.getByRole('button', { name: 'Save changes' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('Save baseline changes?');
  await confirm.getByRole('button', { name: 'Save anyway' }).click();
  await page.waitForLoadState('networkidle');
  await expect
    .poll(async () => (await rawDoc()).textLayers[0].text.body)
    .toBe(`a ${FORMS[1]}, ${FORMS[2]}. Adiós! equal`);
  const raw = await rawDoc();
  const morphemes = raw.textLayers[0].tokenLayers.find((l) => roleOf(l) === ROLES.MORPHEME);
  const spans = morphemes.spanLayers.find((s) => s.id === glossLayerId).spans;
  const newBody = [...raw.textLayers[0].text.body];
  const wordUnder = (value) => {
    const span = spans.find((s) => s.value === value);
    const token = span && morphemes.tokens.find((t) => t.id === span.tokens[0]);
    return token ? newBody.slice(token.begin, token.end).join('') : null;
  };
  expect(wordUnder('HUMAN'), 'gloss on an untouched word kept').toBe(FORMS[1]);
  // The first word was replaced outright by "a", which shares no letter with
  // it: a word all of whose letters are replaced goes with its annotations,
  // and what is typed is a new word (R42).
  expect(wordUnder('DET'), 'gloss on the replaced word goes with it').toBeNull();
});

test('C2-02: rename and delete from the Details tab', async ({ page }) => {
  await openTab(page, 'details');
  // By its label, not the first textbox on the tab: the page also draws a box
  // per configured field, and which one comes first in the DOM is the
  // project's configuration rather than this test's business.
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Renamed workflow doc');
  await name.press('Enter');
  await page.waitForLoadState('networkidle');
  await expect
    .poll(async () => (await client.documents.get(documentId)).name)
    .toBe('Renamed workflow doc');
  // The heading and the window title follow the rename, on
  // Details and on the next tab.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed workflow doc');
  await expect(page).toHaveTitle(/^Details · Renamed workflow doc · /);
  await page.getByRole('tab', { name: 'Baseline' }).click();
  await expect(page).toHaveTitle(/^Baseline · Renamed workflow doc · /);
  await clickTab(page, 'Details');
  await page.getByRole('button', { name: 'Delete document' }).click();
  const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await expect(dialog).toContainText('Renamed workflow doc');
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForURL(/#\/projects\/[^/]+$/);
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.some((d) => d.id === documentId)).toBe(false);
  documentId = null;
});
