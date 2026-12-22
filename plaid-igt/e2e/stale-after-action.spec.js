import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';
import { createScratchProject, roleOf } from './fixtureProject.js';

// Two people in one document. Ben changes a word, and Ana, whose page has
// not read that, does something that brings her page the document's new
// version: a Baseline save, deleting the recording, an export. Her next edit
// of the same word never writes over Ben's unseen (H-TWO-1 to H-TWO-4,
// 2026-12-22): her page has read his work by then, or her edit is refused
// with the conflict note. Ana moves between tabs by clicks alone, since a
// reload would read the document. A throwaway project for each test.

const BODY = 'uno dos tres';

let client;
let projectId;
let documentId;
let dos;

// A document of three words, the morpheme of "dos" glossed "two". `forms`:
// each morpheme stores its form.
async function seed({ forms = false, media = false } = {}) {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `stale after action ${Date.now()}`,
    docName: 'stale',
    body: BODY,
  }));
  await client.projects.setConfig(projectId, 'igt', 'export', {
    presets: [{ id: 'x', name: 'Archive', format: 'plain-text', options: {} }],
  });
  const { morphemes, gloss } = await stored();
  dos = morphemes.find((m) => m.begin === 4).id;
  await client.spans.create(gloss.id, [dos], 'two');
  if (forms) {
    for (const m of morphemes) {
      await client.tokens.patchMetadata(m.id, [
        { op: 'set', path: ['form'], value: BODY.slice(m.begin, m.end) },
      ]);
    }
  }
  if (media) {
    const { raw } = await stored();
    const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    const segments = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
    await client.tokens.create(segments.id, tl.text.id, 0, 3, undefined, {
      timeBegin: 0,
      timeEnd: 1,
    });
    await client.documents.uploadMedia(
      documentId,
      new File([silence()], 'x.wav', { type: 'audio/wav' }),
    );
  }
}

test.afterEach(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
  projectId = null;
});

// One second of silence.
function silence() {
  const rate = 8000;
  const buf = Buffer.alloc(44 + rate * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + rate * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(rate * 2, 40);
  return buf;
}

// What the server holds.
async function stored() {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.MORPHEME);
  const gloss = layer.spanLayers.find((s) => s.name === 'Gloss');
  const morphemes = [...layer.tokens].sort(
    (a, b) => a.begin - b.begin || (a.precedence ?? 0) - (b.precedence ?? 0),
  );
  return { raw, body: tl.text.body, morphemes, gloss };
}
const glosses = async () => (await stored()).gloss.spans.map((s) => s.value);
const formsStored = async () => {
  const { body, morphemes } = await stored();
  return morphemes.map((m) => m.metadata?.form ?? body.slice(m.begin, m.end));
};

// `hold` holds the writes the page sends until the function it answers is
// called.
async function person(browser, tab) {
  const { ctx, page, hold } = await countingTab(browser);
  const reads = [];
  page.on('request', (r) => {
    if (r.method() === 'GET' && r.url().includes(`/documents/${documentId}?include-body=true`)) {
      reads.push(r.url());
    }
  });
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=${tab}`);
  const first = {
    analyze: () => cell(page, 'gloss'),
    baseline: () => page.getByRole('button', { name: 'Edit text' }),
    media: () => rowText(page),
  };
  await first[tab]().first().waitFor();
  await page.waitForLoadState('networkidle');
  return { ctx, page, reads, hold };
}

const rowText = (page) => page.getByRole('textbox', { name: 'Segment 1 text', exact: true });
const cell = (page, what) =>
  page.locator(`.igt-field[data-cell-key="${what === 'form' ? `mf:${dos}` : `ma:${dos}:Gloss`}"]`);
const settled = (page) =>
  expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0, { timeout: 15_000 });

async function type(page, what, value) {
  await cell(page, what).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(value);
  await page.keyboard.press('Tab');
}

const goTo = async (page, name) => {
  await page.getByRole('main').getByRole('tab', { name, exact: true }).click();
};

// Ana's Baseline box, with `text` typed at the end of `after`.
async function draft(page, after, text) {
  await page.getByRole('button', { name: 'Edit text' }).click();
  const box = page.getByPlaceholder('Type or paste the text');
  await box.click();
  await box.evaluate((el, at) => el.setSelectionRange(at, at), BODY.indexOf(after) + after.length);
  await page.keyboard.type(text);
}
async function save(page) {
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Edit text' })).toBeVisible({ timeout: 15_000 });
}

const refusedFor = async (page, value) => {
  await expect(cell(page, 'gloss')).toHaveValue('two.BEN');
  await expect(page.locator('.igt-field-conflict')).toHaveText(
    `Yours: ${value} · Enter to keep yours`,
  );
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: /changed this to two\.BEN\./ }),
  ).toBeVisible();
  expect(await glosses()).toEqual(['two.BEN']);
};

test('a Baseline save shows the gloss someone else changed meanwhile', async ({ browser }) => {
  await seed();
  const ana = await person(browser, 'baseline');
  const ben = await person(browser, 'analyze');
  await draft(ana.page, 'tres', ' fin');
  await type(ben.page, 'gloss', 'two.BEN');
  await expect.poll(glosses).toEqual(['two.BEN']);
  await save(ana.page);
  await goTo(ana.page, 'Analyze');
  await expect(cell(ana.page, 'gloss')).toHaveValue('two.BEN');
  expect((await stored()).body).toBe('uno dos tres fin');
  await ana.ctx.close();
  await ben.ctx.close();
});

test('a Baseline save shows the word someone else cut meanwhile', async ({ browser }) => {
  await seed();
  const ana = await person(browser, 'baseline');
  const ben = await person(browser, 'analyze');
  await draft(ana.page, 'tres', ' fin');
  await type(ben.page, 'form', 'd-os');
  await expect.poll(formsStored).toEqual(['uno', 'd', 'os', 'tres']);
  await save(ana.page);
  await goTo(ana.page, 'Analyze');
  await expect(cell(ana.page, 'form')).toHaveValue('d');
  expect((await formsStored()).slice(0, 4)).toEqual(['uno', 'd', 'os', 'tres']);
  await ana.ctx.close();
  await ben.ctx.close();
});

test('a Baseline save leaves a morpheme someone else has just cut', async ({ browser }) => {
  await seed({ forms: true });
  const ana = await person(browser, 'baseline');
  const ben = await person(browser, 'analyze');
  await draft(ana.page, 'dos', 'x');
  await type(ben.page, 'form', 'd-os');
  await expect.poll(formsStored).toEqual(['uno', 'd', 'os', 'tres']);
  await save(ana.page);
  await settled(ana.page);
  expect((await stored()).body).toBe('uno dosx tres');
  expect(await formsStored()).toEqual(['uno', 'd', 'os', 'tres']);
  await ana.ctx.close();
  await ben.ctx.close();
});

test('deleting the recording shows the gloss someone else changed meanwhile', async ({
  browser,
}) => {
  await seed({ media: true });
  const ana = await person(browser, 'analyze');
  const ben = await person(browser, 'analyze');
  await type(ben.page, 'gloss', 'two.BEN');
  await expect.poll(glosses).toEqual(['two.BEN']);
  await goTo(ana.page, 'Media');
  await ana.page.getByRole('button', { name: 'Delete media file' }).click();
  await ana.page
    .getByRole('alertdialog')
    .getByRole('button', { name: /Delete/ })
    .click();
  await expect.poll(async () => (await stored()).raw.mediaUrl ?? null).toBeNull();
  await goTo(ana.page, 'Analyze');
  await expect(cell(ana.page, 'gloss')).toHaveValue('two.BEN');
  expect(await glosses()).toEqual(['two.BEN']);
  await ana.ctx.close();
  await ben.ctx.close();
});

test('an edit of a gloss someone else changed is refused after an export', async ({ browser }) => {
  await seed();
  const ana = await person(browser, 'analyze');
  const ben = await person(browser, 'analyze');
  await type(ben.page, 'gloss', 'two.BEN');
  await expect.poll(glosses).toEqual(['two.BEN']);
  await ana.page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click();
  await ana.page.getByRole('menuitem', { name: 'Export' }).click();
  await Promise.all([
    ana.page.waitForEvent('download'),
    ana.page.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  await goTo(ana.page, 'Analyze');
  await expect(cell(ana.page, 'gloss')).toHaveValue('two');
  await type(ana.page, 'gloss', 'two.ANA');
  await refusedFor(ana.page, 'two.ANA');
  await ana.ctx.close();
  await ben.ctx.close();
});

// The edits Ana makes while an earlier write of hers is still on its way, and
// Ben changes the same gloss before it is answered (RV-TWO M1, M2).
test('a gloss typed behind a Media row save that is made again is refused over the one someone else changed', async ({
  browser,
}) => {
  await seed({ media: true });
  const ana = await person(browser, 'media');
  const ben = await person(browser, 'analyze');
  const release = ana.hold();
  await rowText(ana.page).click();
  await ana.page.keyboard.press('End');
  await ana.page.keyboard.type('x');
  await ana.page.keyboard.press('Enter');
  await goTo(ana.page, 'Analyze');
  await type(ana.page, 'gloss', 'two.ANA');
  await type(ben.page, 'gloss', 'two.BEN');
  await expect.poll(glosses).toEqual(['two.BEN']);
  release();
  await refusedFor(ana.page, 'two.ANA');
  await settled(ana.page);
  expect((await stored()).body).toBe('unox dos tres');
  expect(await glosses()).toEqual(['two.BEN']);
  await ana.ctx.close();
  await ben.ctx.close();
});

test('a gloss typed behind one the server refused with an error is refused over the one someone else changed', async ({
  browser,
}) => {
  await seed();
  const ana = await person(browser, 'analyze');
  const ben = await person(browser, 'analyze');
  const uno = (await stored()).morphemes.find((m) => m.begin === 0).id;
  let answered = false;
  let release;
  const held = new Promise((r) => (release = r));
  await ana.page.route(/\/api\/v1\/(spans|batch)/, async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    await held;
    if (answered) return route.continue();
    answered = true;
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: '{"error":"boom"}',
    });
  });
  await ana.page.locator(`.igt-field[data-cell-key="ma:${uno}:Gloss"]`).click();
  await ana.page.keyboard.type('one.ANA');
  await ana.page.keyboard.press('Tab');
  await type(ana.page, 'gloss', 'two.ANA');
  await type(ben.page, 'gloss', 'two.BEN');
  await expect.poll(glosses).toEqual(['two.BEN']);
  release();
  await refusedFor(ana.page, 'two.ANA');
  await settled(ana.page);
  expect(await glosses()).toEqual(['two.BEN']);
  await ana.ctx.close();
  await ben.ctx.close();
});

test('a Baseline save that landed is said to be saved when the read after it fails', async ({
  browser,
}) => {
  await seed();
  const ana = await person(browser, 'baseline');
  const ben = await person(browser, 'analyze');
  await draft(ana.page, 'tres', ' fin');
  await type(ben.page, 'gloss', 'two.BEN');
  await expect.poll(glosses).toEqual(['two.BEN']);
  let failed = 0;
  await ana.page.route(/\/documents\/[^/]+\?include-body=true/, async (route) => {
    if (failed) return route.continue();
    failed += 1;
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: '{"error":"boom"}',
    });
  });
  await save(ana.page);
  const toasts = ana.page.locator('[data-sonner-toast]');
  await expect(toasts.filter({ hasText: 'Baseline text saved' })).toBeVisible();
  await expect(toasts.filter({ hasText: 'Failed' })).toHaveCount(0);
  expect(failed).toBe(1);
  expect((await stored()).body).toBe('uno dos tres fin');
  await goTo(ana.page, 'Analyze');
  await expect(cell(ana.page, 'gloss')).toHaveValue('two.BEN');
  await ana.ctx.close();
  await ben.ctx.close();
});

// One person alone: the save is shown from its answer, with no read of the
// document, and what is typed after it lands.
test('a Baseline save with nobody else writing reads nothing and the next edit lands', async ({
  browser,
}) => {
  await seed({ forms: true });
  const ana = await person(browser, 'baseline');
  const before = ana.reads.length;
  expect(before).toBeGreaterThan(0);
  await draft(ana.page, 'dos', 'x');
  await save(ana.page);
  await expect.poll(formsStored).toEqual(['uno', 'dosx', 'tres']);
  expect(ana.reads.length).toBe(before);
  await goTo(ana.page, 'Analyze');
  await type(ana.page, 'gloss', 'two.ANA');
  await expect.poll(glosses).toEqual(['two.ANA']);
  await settled(ana.page);
  await expect(ana.page.locator('.igt-field-conflict')).toHaveCount(0);
  await expect(ana.page.locator('.igt-island__error')).toHaveCount(0);
  await ana.ctx.close();
});
