import PlaidClient, { cpLength, PRODUCTS, TASKS } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, openAnalyzeTab, CORE } from './fixtures.js';
import { makeClient, initLayers, resolveLayers } from './fixtureProject.js';

// The check mark that accepts a word (Luke, 2026-12-29): at the word's far
// edge, after its comment badge, on the word pointed at or worked in, while
// something of it is a machine's. A user had
// accepted the glosses of a word with Enter and found no way to accept its
// morphemes and part of speech. The same mark is on a sentence field's value.
//
// PLAID_E2E_SCREENS, when set, is a directory pictures are saved to.

const SHOTS = process.env.PLAID_E2E_SCREENS;
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const MACHINE = { prov: 'inferred', provSource: 'service:test' };
const ACCEPTED = { ...MACHINE, provConfirmed: true };
const LATIN = [
  'islat wekari temmen a kelamu no sivareta menolu pikata ruvesi taloni gemmaro hesivu kolomera dafu merisanolu tikaro velum',
  'uno velamo',
  'a Ébénẹ i kelamu “o” wekari, (temmen) u sivareta bhdlk pikata fÅÊl taloni gemmaro hesivu kolomera dafu',
];
const ARABIC = [
  'قرأ الولد الكتاب و ذهب الى المدرسة القريبة من البيت الكبير في المدينة القديمة',
  'ذهب',
  'و إلى أ المدرسة، ﴿القريبة﴾ من البيت الكبير في المدينة القديمة قرأ الولد الكتاب ذهب',
];

let client;
let projectId;
let latin;
let arabic;
let spanLayers;

// A document of `sentences`. Every word has a machine part of speech, and its
// sentence a machine translation. The first word is in two machine morphemes
// whose glosses are accepted, the second is a person's all through, the third
// has a part of speech the closed tagset does not have, and the fifth and
// sixth are one machine-linked expression.
async function seed(name, sentences, L, spans, entry) {
  const { id: documentId } = await client.documents.create(projectId, name);
  const body = sentences.map((s) => `${s}\n`).join('');
  const text = await client.texts.create(L.textLayerId, documentId, body);
  const make = async (rows) =>
    (await client.tokens.bulkCreate(rows.map((r) => ({ text: text.id, ...r })))).ids;
  let at = 0;
  const rows = sentences.map((s) => {
    const begin = at;
    at += cpLength(s) + 1;
    const words = [...s.matchAll(/[\p{L}\p{M}]+/gu)].map((m) => ({
      text: m[0],
      begin: begin + m.index,
      end: begin + m.index + m[0].length,
    }));
    return { begin, end: at, words };
  });
  const sentenceIds = await make(
    rows.map(({ begin, end }) => ({ tokenLayerId: L.sentenceLayerId, begin, end })),
  );
  const words = rows.flatMap((r) => r.words);
  const wordIds = await make(
    words.map(({ begin, end }) => ({ tokenLayerId: L.wordLayerId, begin, end })),
  );
  const on = { tokenLayerId: L.morphemeLayerId };
  const [first, ...rest] = words;
  const morphemes = await make([
    {
      ...on,
      begin: first.begin,
      end: first.end,
      precedence: 1,
      metadata: { form: first.text.slice(0, 2), ...MACHINE },
    },
    {
      ...on,
      begin: first.begin,
      end: first.end,
      precedence: 2,
      metadata: { form: first.text.slice(2), ...MACHINE },
    },
    ...rest.map(({ begin, end }) => ({ ...on, begin, end, precedence: 1 })),
  ]);
  const put = (layer, tokens, value, metadata) =>
    client.spans.create(layer, tokens, value, metadata);
  await put(spans.Gloss, [morphemes[0]], 'be', ACCEPTED);
  await put(spans.Gloss, [morphemes[1]], '3SG', ACCEPTED);
  await put(spans.Gloss, [morphemes[2]], 'water');
  for (const [i, id] of wordIds.entries()) {
    if (i === 1) await put(spans['Part of Speech'], [id], 'N');
    else await put(spans['Part of Speech'], [id], i === 2 ? 'ZZ' : 'V', MACHINE);
  }
  for (const id of sentenceIds) {
    await put(spans.Translation, [id], 'A sentence a machine translated', MACHINE);
  }
  await client.vocabLinks.create(entry, wordIds.slice(4, 6), MACHINE);
  // Comment marks that show without pointing, one above the second band, on
  // one-letter words, long ones beside others, and one of two digits.
  const third = rows[0].words.length + rows[1].words.length;
  for (const i of [0, 3, 13, third, third + 3, third + 7]) {
    for (let n = i === third + 3 ? 11 : 1; n > 0; n--) {
      await client.comments.create('token', wordIds[i], 'A question', words[i].text);
    }
  }
  return { documentId, words: wordIds, sentences: sentenceIds };
}

test.beforeAll(async () => {
  client = makeClient();
  ({ id: projectId } = await client.projects.create(`Accept mark ${Date.now()}`));
  await initLayers(client, projectId);
  const project = await client.projects.get(projectId);
  const L = resolveLayers(project);
  spanLayers = Object.fromEntries(
    project.textLayers
      .flatMap((tl) => tl.tokenLayers)
      .flatMap((tl) => tl.spanLayers || [])
      .map((sl) => [sl.name, sl.id]),
  );
  await client.projects.setConfig(projectId, 'igt', 'tagsets', {
    Classes: { delimiters: '', mode: 'closed', values: [{ value: 'N' }, { value: 'V' }] },
  });
  const { id: vocab } = await client.vocabLayers.create(projectId, 'Lexicon');
  const { id: entry } = await client.vocabItems.create(vocab, 'kelamu no', {
    morphType: 'phrase',
  });
  latin = await seed('Latin', LATIN, L, spanLayers, entry);
  arabic = await seed('Arabic', ARABIC, L, spanLayers, entry);
  // After the values, one of which it does not have.
  await client.spanLayers.setConfig(spanLayers['Part of Speech'], 'igt', 'tagset', 'Classes');
});

test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

const column = (page, id) => page.locator(`[data-word-col="${id}"]`);
const wordMarks = (page) => page.locator('.igt-token-col .igt-accept');
const markOf = (page, id) => column(page, id).locator('.igt-accept');
const cellOf = (page, id, name) => page.locator(`[data-cell-key="wa:${id}:${name}"]`);
const saved = (page) => expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);
// Nothing else under the pointer: the corner of the page.
const away = (page) => page.mouse.move(2, 2);

// What a person must go on seeing and pressing, with where it stands.
const boxes = (page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.igt-sentence, .igt-sentence__num, .igt-play, .igt-sentence__tools, .igt-row-label, .igt-token-form, .igt-vocab__face, .igt-vocab__opener, .igt-mwe__label, .igt-field, .igt-cmt-badge, .igt-gap-form, .igt-sentence-anno__label',
      ),
    ].map((el) => {
      const r = el.getBoundingClientRect();
      return { what: el.className, x: r.x, y: r.y, w: r.width, h: r.height };
    }),
  );
const meets = (mark, b, by = 0.5) =>
  mark.x < b.x + b.w - by &&
  b.x < mark.x + mark.width - by &&
  mark.y < b.y + b.h - by &&
  b.y < mark.y + mark.height - by;
// The mark stands on the empty top of the band, so a word is not its box but
// its letters (`ink`). At the end of a line the gutter is a pixel or two short
// of a badge and a mark side by side.
const overlaps = (mark, all) =>
  all
    .filter(
      (b) =>
        !/^igt-(sentence|token-form|vocab__face|gap-form)( |$)/.test(b.what) && b.w > 0 && b.h > 0,
    )
    .filter((b) => meets(mark, b, b.what.startsWith('igt-cmt-badge') ? 5 : 0.5));
// Where the letters of the words and of the text between them are drawn.
const ink = (page) =>
  page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    return [
      ...document.querySelectorAll(
        '.igt-token-form .igt-vocab__face > span:not(.igt-accept-holder), .igt-gap-form',
      ),
    ].map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      const style = getComputedStyle(el);
      ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const m = ctx.measureText(el.textContent.trim());
      const base = r.y + (r.height - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
      return {
        what: `letters ${el.textContent.trim()}`,
        x: r.x,
        y: base + m.fontBoundingBoxAscent - m.actualBoundingBoxAscent,
        w: r.width,
        h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent,
      };
    });
  });
const scrollbars = (page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll('.igt-grid')].filter((g) => g.scrollWidth > g.clientWidth)
        .length,
  );

// Every word of the first document, first and last column and each band.
for (const [name, doc, width] of [
  ['left to right', () => latin, 1280],
  ['right to left', () => arabic, 1280],
  ['on a phone', () => latin, 390],
]) {
  test(`the mark moves nothing and covers nothing, ${name}`, async ({ page }) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 4200 });
    await seedAuth(page);
    await openAnalyzeTab(page, projectId, doc().documentId);
    await away(page);
    await expect(wordMarks(page)).toHaveCount(0);
    const rest = await boxes(page);
    const letters = await ink(page);
    const wide = await scrollbars(page);
    for (const [i, id] of doc().words.entries()) {
      await column(page, id)
        .locator('.igt-token-form')
        .hover({ position: { x: 3, y: 12 } });
      await expect(wordMarks(page)).toHaveCount(i === 1 ? 0 : 1);
      expect(await boxes(page), `word ${i + 1} moves something`).toEqual(rest);
      if (i === 1) continue;
      const mark = await markOf(page, id).boundingBox();
      expect(overlaps(mark, rest), `word ${i + 1}`).toEqual([]);
      expect(
        letters.filter((b) => meets(mark, b)),
        `word ${i + 1}`,
      ).toEqual([]);
      expect(await scrollbars(page), `word ${i + 1} gives a scrollbar`).toBe(wide);
      const card = await page
        .locator('.igt-sentence')
        .filter({ has: column(page, id) })
        .boundingBox();
      expect(mark.y).toBeGreaterThanOrEqual(card.y);
      // On top at its middle, so a press reaches it.
      expect(
        await markOf(page, id).evaluate((el) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return el.contains(at);
        }),
      ).toBe(true);
      const what = { 0: 'commented', 3: 'one-letter-commented', 4: 'expression', 12: 'end' }[i];
      if (what) await shot(page, `${what}-${name.replaceAll(' ', '-')}`);
    }
    for (const id of doc().sentences) {
      const row = page.locator(`.igt-sentence-anno:has([data-confirm-sentence="${id}"])`);
      const mark = row.locator('.igt-accept');
      await away(page);
      await expect(mark).toBeHidden();
      await row.locator('textarea').hover();
      await expect(mark).toBeVisible();
      expect(await boxes(page), 'a translation’s mark moves something').toEqual(rest);
      expect(overlaps(await mark.boundingBox(), rest)).toEqual([]);
      const at = await mark.boundingBox();
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(width);
      await shot(page, `translation-${name.replaceAll(' ', '-')}`);
    }
  });
}

test('one press accepts the morphemes and part of speech left on a word, and focus and the view stay', async ({
  page,
}) => {
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const [id] = latin.words;
  const col = column(page, id);
  await expect(col.locator('.igt-field--machine')).toHaveCount(3);
  await cellOf(page, latin.words[3], 'Part of Speech').focus();
  await page.keyboard.press('Escape');
  await cellOf(page, latin.words[3], 'Part of Speech').focus();
  await col.locator('.igt-token-form').hover();
  const mark = markOf(page, id);
  await expect(mark).toHaveAttribute('title', 'Accept word · Ctrl+Enter');
  await expect(page.getByRole('button', { name: 'Accept islat', exact: true })).toBeVisible();
  const scroll = await page.evaluate(() => window.scrollY);
  await mark.click();
  await expect(col.locator('.igt-field--machine')).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await page.waitForTimeout(400); // past the beat after which the key moves on
  await expect(cellOf(page, latin.words[3], 'Part of Speech')).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  await saved(page);

  await page.reload();
  await expect(col.locator('.igt-field--verified')).toHaveCount(5);
  await expect(col.locator('.igt-field--machine')).toHaveCount(0);
  await col.locator('.igt-token-form').hover();
  await expect(wordMarks(page)).toHaveCount(0);
});

test('a value off a closed tagset is refused, named, and gets the caret', async ({ page }) => {
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const id = latin.words[2];
  await column(page, id).locator('.igt-token-form').hover();
  await markOf(page, id).click();
  await expect(
    page.locator('[data-sonner-toast]', { hasText: 'Nothing accepted on this word' }),
  ).toBeVisible();
  const cell = cellOf(page, id, 'Part of Speech');
  await expect(cell).toBeFocused();
  await expect(cell).toHaveClass(/igt-field--machine/);
  await expect(cell).toHaveValue('ZZ');
});

test('text typed in the word is saved with the press, and the caret stays in it', async ({
  page,
}) => {
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const id = latin.words[6];
  const gloss = column(page, id).locator('.igt-morph-cell .igt-field');
  await gloss.click();
  await page.keyboard.type('riv');
  await expect(markOf(page, id)).toBeVisible();
  // The comment "+" shows with it, between the word and the mark.
  await away(page);
  await expect(column(page, id).locator('.igt-token-form .igt-cmt-badge--add')).toHaveCSS(
    'opacity',
    '1',
  );
  await shot(page, 'typing');
  await markOf(page, id).click();
  await expect(gloss).toBeFocused();
  await page.keyboard.type('er');
  await expect(gloss).toHaveValue('river');
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--verified/);
  await page.keyboard.press('Enter');
  await saved(page);
  await page.reload();
  await expect(gloss).toHaveValue('river');
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--verified/);
});

test('a translation has the mark too', async ({ page }) => {
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const field = page.locator(`[data-confirm-sentence="${latin.sentences[1]}"]`);
  const row = page.locator('.igt-sentence-anno').filter({ has: field });
  await field.hover();
  const mark = row.getByRole('button', { name: 'Accept Translation of sentence 2', exact: true });
  await expect(mark).toHaveAttribute('title', 'Accept Translation · Ctrl+Enter');
  await mark.click();
  await expect(field).toHaveClass(/igt-field--verified/);
  await expect(mark).toHaveCount(0);
  await saved(page);
  await page.reload();
  await expect(field).toHaveClass(/igt-field--verified/);
  await expect(row.locator('.igt-accept')).toHaveCount(0);
});

test('a past version and a reader have no mark', async ({ page, browser }) => {
  await seedAuth(page);
  const { entries } = await client.documents.auditPage(latin.documentId, {});
  const at = `/#/projects/${projectId}/documents/${latin.documentId}?tab=analyze`;
  await page.goto(`${at}&history=${entries.at(-1).id}`);
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await expect(column(page, latin.words[7]).locator('.igt-field--machine')).toHaveCount(1);
  await column(page, latin.words[7]).locator('.igt-token-form').hover();
  await expect(page.locator('.igt-accept')).toHaveCount(0);

  const email = `accept-mark-reader-${Date.now()}@x.com`;
  await (await signInAdmin(CORE)).users.create(email, 'reader-pass-1', false);
  await client.projects.addReader(projectId, email);
  const { token } = await PlaidClient.login(CORE, email, 'reader-pass-1');
  const context = await browser.newContext();
  const theirs = await context.newPage();
  await seedAuth(theirs, { token, userId: email, displayName: email, isAdmin: false });
  await openAnalyzeTab(theirs, projectId, latin.documentId);
  await expect(column(theirs, latin.words[7]).locator('.igt-field--machine')).toHaveCount(1);
  await column(theirs, latin.words[7]).locator('.igt-token-form').hover();
  await expect(theirs.locator('.igt-accept')).toHaveCount(0);
  await context.close();
});

test('on a touch screen the word worked in has the mark', async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 820, height: 1100 },
  });
  const page = await context.newPage();
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const id = latin.words[8];
  await column(page, id).locator('.igt-morph-cell .igt-field').tap();
  await expect(markOf(page, id)).toBeVisible();
  await markOf(page, id).tap();
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--verified/);
  await expect(wordMarks(page)).toHaveCount(0);
  await saved(page);
  await context.close();
});

test('a press accepts and gathers no word for an expression', async ({ page }) => {
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const [one, id] = latin.words.slice(9, 11);
  await column(page, one)
    .locator('.igt-token-form')
    .click({ modifiers: ['Shift'], position: { x: 3, y: 12 } });
  await expect(column(page, one).locator('.is-selected')).toHaveCount(1);
  await column(page, id).locator('.igt-token-form').hover();
  await markOf(page, id).click();
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--verified/);
  await expect(page.locator('.igt-token-form.is-selected')).toHaveCount(0);
  await saved(page);
});

test('an accept the server refuses is put back, and so is the mark', async ({ page }) => {
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const id = latin.words[13];
  await page.route(/api\/v1\/batch/, (route) =>
    route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"no"}' }),
  );
  await column(page, id).locator('.igt-token-form').hover();
  await markOf(page, id).click();
  await expect(
    page.locator('[data-sonner-toast]', { hasText: 'Failed to accept word analysis' }),
  ).toBeVisible();
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--machine/);
  await column(page, id)
    .locator('.igt-token-form')
    .hover({ position: { x: 3, y: 12 } });
  await expect(markOf(page, id)).toHaveCount(1);
});

test('no mark while a run holds the document, and another person’s press waits for it', async ({
  page,
  browser,
}) => {
  const id = latin.words[14];
  let finish;
  const service = { serviceId: `accept-mark-${Date.now()}`, serviceName: 'Holder' };
  const registration = client.messages.serve(
    projectId,
    { ...service, description: 'Holds the document until the spec lets go.' },
    async (_data, helper) => {
      const { lockId } = await client.documents.acquireLock(latin.documentId);
      const held = new Promise((resolve) => (finish = resolve));
      helper.progress(10, 'Translating');
      await held;
      await client.documents.releaseLock(latin.documentId, lockId);
      helper.complete({ sentencesWritten: 0 });
    },
    { tasks: [TASKS.TRANSLATE], writes: [PRODUCTS.TRANSLATION] },
  );
  const context = await browser.newContext();
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.online && s.serviceId === service.serviceId,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    const email = `accept-mark-writer-${Date.now()}@x.com`;
    await (await signInAdmin(CORE)).users.create(email, 'writer-pass-1', false);
    await client.projects.addWriter(projectId, email);
    const { token } = await PlaidClient.login(CORE, email, 'writer-pass-1');
    const theirs = await context.newPage();
    await seedAuth(theirs, { token, userId: email, displayName: email, isAdmin: false });
    await openAnalyzeTab(theirs, projectId, latin.documentId);

    await seedAuth(page);
    await page.addInitScript(() =>
      localStorage.setItem(
        'plaid_igt_auto_analyze_steps',
        JSON.stringify({ translate: true, analyze: false, link: false }),
      ),
    );
    await openAnalyzeTab(page, projectId, latin.documentId);
    const form = column(page, id).locator('.igt-token-form');
    await form.hover();
    await expect(markOf(page, id)).toHaveCount(1);
    await page.locator('.igt-toolbar__btn', { hasText: 'Auto-analyze' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Run 1 step', exact: true }).click();
    await expect.poll(() => !!finish, { timeout: 15000 }).toBe(true);
    await form.hover({ position: { x: 3, y: 40 } });
    await expect(page.locator('.igt-accept')).toHaveCount(0);

    const stored = async () =>
      (await client.documents.get(latin.documentId, true)).textLayers
        .flatMap((tl) => tl.tokenLayers)
        .flatMap((tl) => tl.spanLayers || [])
        .find((sl) => sl.id === spanLayers['Part of Speech'])
        .spans.find((s) => s.tokens[0] === id).metadata;
    await column(theirs, id).locator('.igt-token-form').hover();
    await markOf(theirs, id).click();
    await expect(theirs.locator('.igt-status')).toHaveText('In use elsewhere, waiting');
    expect(await stored()).toEqual(MACHINE);
    finish();
    await expect.poll(async () => (await stored()).provConfirmed, { timeout: 15000 }).toBe(true);
    await expect(page.locator('[data-run-banner]')).toHaveCount(0, { timeout: 15000 });
  } finally {
    finish?.();
    registration.stop();
    await context.close();
  }
});

// A long word's mark stands over the edge of the next column.
for (const [name, doc] of [
  ['left to right', () => latin],
  ['right to left', () => arabic],
]) {
  test(`the pointer reaches the mark from the bottom of the column, ${name}`, async ({ page }) => {
    await seedAuth(page);
    await openAnalyzeTab(page, projectId, doc().documentId);
    const id = doc().words[name === 'left to right' ? 11 : 7];
    const next = doc().words[name === 'left to right' ? 12 : 8];
    const gloss = await column(page, id).locator('.igt-morph-cell .igt-field').boundingBox();
    const beside = await column(page, next).boundingBox();
    await page.mouse.move(gloss.x + gloss.width / 2, gloss.y + gloss.height / 2);
    const mark = await markOf(page, id).boundingBox();
    const to = { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 };
    // It does cross the next column.
    expect(to.x).toBeGreaterThan(beside.x);
    expect(to.x).toBeLessThan(beside.x + beside.width);
    // Along the bottom first, then up.
    await page.mouse.move(to.x, gloss.y + gloss.height / 2, { steps: 8 });
    await page.mouse.move(to.x, to.y, { steps: 30 });
    await expect(markOf(page, id)).toBeVisible();
    expect(await markOf(page, id).evaluate((el) => el.matches(':hover'))).toBe(true);
    // Resting there on the way is pointing at the next word, and so is going on.
    await page.mouse.move(gloss.x + gloss.width / 2, gloss.y + gloss.height / 2);
    await page.mouse.move(to.x, gloss.y + gloss.height / 2, { steps: 8 });
    await expect(markOf(page, id)).toBeVisible();
    await expect(markOf(page, next)).toBeVisible();
    await expect(markOf(page, id)).toHaveCount(0);
    await page.mouse.move(gloss.x + gloss.width / 2, gloss.y + gloss.height / 2);
    await page.mouse.move(beside.x + beside.width / 2, gloss.y + gloss.height / 2, { steps: 8 });
    await expect(wordMarks(page)).toHaveCount(1, { timeout: 100 });
    await expect(markOf(page, next)).toHaveCount(1, { timeout: 100 });
  });
}

test('an open list and the mark leave each other free', async ({ page }) => {
  // Last, since the glosses are in a tagset from here on.
  await client.spanLayers.setConfig(spanLayers.Gloss, 'igt', 'tagset', 'Classes');
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const id = latin.words[7];
  const cell = column(page, id).locator('.igt-morph-cell .igt-field');
  await cell.click();
  const list = page.locator('.igt-alts');
  await expect(list).toBeVisible();
  const [mark, box, at] = [
    await markOf(page, id).boundingBox(),
    await list.boundingBox(),
    await cell.boundingBox(),
  ];
  expect(box.y).toBeGreaterThan(mark.y + mark.height);
  expect(box.y).toBeLessThan(at.y + at.height + 6);
  await shot(page, 'list');
  await markOf(page, id).click();
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--verified/);
  await saved(page);
});
