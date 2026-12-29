import PlaidClient, { cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, openAnalyzeTab, CORE } from './fixtures.js';
import { makeClient, initLayers, resolveLayers } from './fixtureProject.js';

// The check mark that accepts a word (Luke, 2026-12-29): under the word
// pointed at or worked in, while something of it is a machine's. A user had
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
];
const ARABIC = [
  'قرأ الولد الكتاب و ذهب الى المدرسة القريبة من البيت الكبير في المدينة القديمة',
  'ذهب',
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
    const words = [...s.matchAll(/\S+/g)].map((m) => ({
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
  // Comment marks that show without pointing, one above the second band.
  for (const i of [0, 3, 13]) {
    await client.comments.create('token', wordIds[i], 'A question', words[i].text);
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
const overlaps = (mark, all) =>
  all
    .filter((b) => !/^igt-sentence( |$)/.test(b.what) && b.w > 0 && b.h > 0)
    .filter(
      (b) =>
        mark.x < b.x + b.w - 0.5 &&
        b.x < mark.x + mark.width - 0.5 &&
        mark.y < b.y + b.h - 0.5 &&
        b.y < mark.y + mark.height - 0.5,
    );

// Every word of the first document, first and last column and each band.
for (const [name, doc, width] of [
  ['left to right', () => latin, 1280],
  ['right to left', () => arabic, 1280],
  ['on a phone', () => latin, 390],
]) {
  test(`the mark moves nothing and covers nothing, ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 2600 });
    await seedAuth(page);
    await openAnalyzeTab(page, projectId, doc().documentId);
    await away(page);
    await expect(wordMarks(page)).toHaveCount(0);
    const rest = await boxes(page);
    for (const [i, id] of doc().words.entries()) {
      await column(page, id)
        .locator('.igt-token-form')
        .hover({ position: { x: 3, y: 12 } });
      await expect(wordMarks(page)).toHaveCount(i === 1 ? 0 : 1);
      expect(await boxes(page), `word ${i + 1} moves something`).toEqual(rest);
      if (i === 1) continue;
      const mark = await markOf(page, id).boundingBox();
      expect(overlaps(mark, rest), `word ${i + 1}`).toEqual([]);
      const card = await page
        .locator('.igt-sentence')
        .filter({ has: column(page, id) })
        .boundingBox();
      expect(mark.y + mark.height).toBeLessThanOrEqual(card.y + card.height);
      // On top at its middle, so a press reaches it.
      expect(
        await markOf(page, id).evaluate((el) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return el.contains(at);
        }),
      ).toBe(true);
      if (i === 0) await shot(page, `word-${name.replaceAll(' ', '-')}`);
      if (i === 4) await shot(page, `expression-${name.replaceAll(' ', '-')}`);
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

test('a list of alternatives opens below the mark', async ({ page }) => {
  // Last, since the glosses are in a tagset from here on.
  await client.spanLayers.setConfig(spanLayers.Gloss, 'igt', 'tagset', 'Classes');
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, latin.documentId);
  const id = latin.words[7];
  const cell = column(page, id).locator('.igt-morph-cell .igt-field');
  await cell.click();
  const list = page.locator('.igt-alts');
  await expect(list).toBeVisible();
  const [mark, box] = [await markOf(page, id).boundingBox(), await list.boundingBox()];
  expect(box.y).toBeGreaterThanOrEqual(mark.y + mark.height);
  expect(box.y).toBeLessThan(mark.y + mark.height + 6);
  await shot(page, 'list');
  await markOf(page, id).click();
  await expect(cellOf(page, id, 'Part of Speech')).toHaveClass(/igt-field--verified/);
  await saved(page);
});
