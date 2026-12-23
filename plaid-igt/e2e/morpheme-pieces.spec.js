import PlaidClient, { ROLES, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// A morpheme in several pieces (a circumfix) through the real grid: made by
// typing "ge_-sag-_t", by "Continues at" and by picking an entry, then edited,
// followed by a suffix, emptied of its stem and separated. After each step
// what core holds is read back: the forms in order and the gap lists.
//
// A throwaway document and lexicon in the "E2E IGT Fixture" project, removed
// afterwards. PIECES_SHOTS names a folder to leave pictures of the grid in.

const NONCE = Date.now().toString(36);
const BODY = 'gesagt kebesaran katab';
const SHOTS = process.env.PIECES_SHOTS;

let client;
let projectId;
let documentId;
let lex;
let layers;

const wordAt = (n) => {
  const m = [...BODY.matchAll(/\S+/g)][n];
  return { begin: m.index, end: m.index + m[0].length };
};

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const MORPH = layer(ROLES.MORPHEME);
  layers = { morph: MORPH.id, gloss: MORPH.spanLayers.find((s) => s.name === 'Gloss').id };
  lex = await client.vocabLayers.create(projectId, `PIECES ${NONCE}`);
  await client.vocabItems.create(lex.id, 'ke_an', { gloss: 'NMLZ', morphType: 'circumfix' });

  documentId = (await client.documents.create(projectId, `pieces-spec ${NONCE}`)).id;
  await client.texts.create(textLayer.id, documentId, BODY);
  const raw = await client.documents.get(documentId, true);
  const text = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE).id, text, begin: 0, end: cpLength(BODY) },
  ]);
  await client.tokens.bulkCreate(
    [0, 1, 2].map((n) => ({ tokenLayerId: layer(ROLES.WORD).id, text, ...wordAt(n) })),
  );
  const chain = (n, forms) =>
    forms.map((form, i) => ({
      tokenLayerId: MORPH.id,
      text,
      ...wordAt(n),
      precedence: i + 1,
      metadata: { form },
    }));
  await client.tokens.bulkCreate([
    ...chain(1, ['ke', 'besar', 'an']),
    ...chain(2, ['k', 'a', 't', 'a', 'b']),
  ]);
});

test.afterAll(async () => {
  if (documentId) await client.documents.delete(documentId).catch(() => {});
  if (lex) await client.vocabLayers.delete(lex.id).catch(() => {});
});

async function openAnalyze(page) {
  if (page.url() !== 'about:blank') await page.goto('about:blank');
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
}

const word = (page, n) => page.locator('.igt-token-col').nth(n);
const piece = (page, n, at) => word(page, n).locator(`.igt-morph-field[data-at="${at}"]`);
const pieces = (page, n) =>
  word(page, n)
    .locator('.igt-morph-field[data-at]')
    .evaluateAll((els) => els.map((el) => el.value));

// What core holds for word `n`: `form` or `form[gaps]` in stored order, and
// the glosses and linked entries beside.
const stored = async (n) => {
  const raw = await client.documents.get(documentId, true);
  const layer = raw.textLayers.flatMap((t) => t.tokenLayers).find((l) => l.id === layers.morph);
  const { begin } = wordAt(n);
  const tokens = layer.tokens
    .filter((t) => t.begin === begin)
    .sort((a, b) => a.precedence - b.precedence);
  const spans = layer.spanLayers.find((s) => s.id === layers.gloss).spans;
  const links = (layer.vocabs || []).flatMap((v) => v.vocabLinks || []);
  return {
    forms: tokens.map((t) => {
      const gaps = t.metadata?.pieceGaps;
      return `${t.metadata?.form ?? ''}${gaps ? JSON.stringify(gaps) : ''}`;
    }),
    glosses: tokens.map((t) => spans.find((s) => s.tokens[0] === t.id)?.value ?? null),
    entries: tokens.map((t) => links.find((l) => l.tokens[0] === t.id)?.vocabItem?.form ?? null),
  };
};
const holds = (n, forms) => expect.poll(async () => (await stored(n)).forms).toEqual(forms);
const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.evaluate(() => document.activeElement?.blur());
  await page
    .locator('.igt-sentence')
    .first()
    .screenshot({ path: `${SHOTS}/${name}.png` });
};
const opener = (page, n, at) =>
  word(page, n).locator('.igt-morph-col').nth(at).locator('.igt-vocab__opener').first();

test('typed, picked and joined, a circumfix is stored as one morpheme, and edited', async ({
  page,
}) => {
  await openAnalyze(page);

  // Typed.
  const first = piece(page, 0, 0);
  await first.click();
  await first.fill('ge_');
  await page.keyboard.type('-sag-_t');
  await page.keyboard.press('Enter');
  await expect.poll(() => pieces(page, 0)).toEqual(['ge', 'sag', 't']);
  await holds(0, ['ge_t[1]', 'sag']);
  await word(page, 0).locator('[data-tier="ma:Gloss"]').first().fill('PTCP');
  await word(page, 0).locator('[data-tier="ma:Gloss"]').nth(1).fill('say');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await stored(0)).glosses).toEqual(['PTCP', 'say']);

  // Picked: the entry ke_an for "ke" takes "an" along.
  await opener(page, 1, 0).click();
  await page.getByRole('textbox', { name: 'Search lexicon' }).fill('ke_an');
  const row = page.locator('.igt-vocab-pop .igt-pair').filter({ hasText: 'joins “an”' }).first();
  await expect(row).toBeVisible();
  await row.click();
  await holds(1, ['ke_an[1]', 'besar']);
  expect(await stored(1)).toMatchObject({ glosses: ['NMLZ', null], entries: ['ke_an', null] });

  // "Continues at", twice on one morpheme and once on the pattern between.
  for (const [at, form] of [
    [0, 't'],
    [0, 'b'],
  ]) {
    await opener(page, 2, at).click();
    await page
      .getByRole('group', { name: 'Continues at' })
      .getByRole('button', { name: form })
      .click();
    await expect(page.locator('.igt-vocab-pop')).toHaveCount(0);
  }
  await opener(page, 2, 1).click();
  await page
    .getByRole('group', { name: 'Continues at' })
    .getByRole('button', { name: 'a' })
    .click();
  await holds(2, ['k_t_b[1,1]', 'a_a[1]']);
  await expect.poll(() => pieces(page, 2)).toEqual(['k', 'a', 't', 'a', 'b']);
  await word(page, 2).locator('[data-tier="ma:Gloss"]').first().fill('write');
  await word(page, 2).locator('[data-tier="ma:Gloss"]').nth(1).fill('PFV');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await stored(2)).glosses).toEqual(['write', 'PFV']);
  await shot(page, 'three-ways');

  // The next step starts from what core holds.
  await openAnalyze(page);
  expect(await pieces(page, 0)).toEqual(['ge', 'sag', 't']);
  expect(await pieces(page, 1)).toEqual(['ke', 'besar', 'an']);
  expect(await pieces(page, 2)).toEqual(['k', 'a', 't', 'a', 'b']);

  // A piece edited in place.
  await piece(page, 0, 2).fill('et');
  await page.keyboard.press('Enter');
  await holds(0, ['ge_et[1]', 'sag']);

  // A suffix after the whole.
  await piece(page, 0, 2).click();
  await page.keyboard.press('End');
  await page.keyboard.type('-e');
  await page.keyboard.press('Enter');
  await holds(0, ['ge_et[1]', 'sag', 'e']);
  await shot(page, 'with-suffix');

  // The enclosed stem gone: the pieces touch, and it is one morpheme still.
  await piece(page, 0, 1).click();
  await piece(page, 0, 1).fill('');
  await page.keyboard.press('Backspace');
  await holds(0, ['ge_et[0]', 'e']);
  await expect(piece(page, 0, 0)).toBeFocused();
  await shot(page, 'gap-0');

  // Separated.
  await opener(page, 0, 0).click();
  await page.getByRole('button', { name: 'Separate' }).click();
  await holds(0, ['ge', 'et', 'e']);
  expect((await stored(0)).glosses).toEqual(['PTCP', null, null]);

  await openAnalyze(page);
  expect(await pieces(page, 0)).toEqual(['ge', 'et', 'e']);
});

test('a refused edit says why and leaves the word as it was', async ({ page }) => {
  await openAnalyze(page);
  const later = piece(page, 1, 2);
  await later.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect(
    page.getByText('A piece of “ke_an” cannot be merged with the piece before it'),
  ).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('-');
  await expect(page.getByText('A piece of “ke_an” cannot be split')).toBeVisible();
  // A “_” that would make one more piece is refused, and stays in the cell.
  await later.fill('a_n');
  await page.keyboard.press('Enter');
  await expect(page.getByText('A piece of “ke_an” cannot hold “_”')).toBeVisible();
  await expect(later).toHaveValue('a_n');
  await holds(1, ['ke_an[1]', 'besar']);
  await later.click();
  await page.keyboard.press('Escape');
  expect(await pieces(page, 1)).toEqual(['ke', 'besar', 'an']);
  await holds(1, ['ke_an[1]', 'besar']);
});

test('"+ Create" from a circumfix starts on its whole form and that type', async ({ page }) => {
  await openAnalyze(page);
  await opener(page, 2, 0).click();
  await page.locator('.igt-vocab-pop__create').first().click();
  await expect(page.locator('.igt-vocab-pop__create-input')).toHaveValue('k_t_b');
  await expect(page.getByLabel('New entry morpheme type')).toHaveValue('circumfix');
});

// A document of one sentence in the fixture project, its words' morphemes as
// `chains[n]` has them, `[{ form, metadata? }]`. Removed with the others.
const more = [];
async function docWith(name, body, chains) {
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role).id;
  const id = (await client.documents.create(projectId, `${name} ${NONCE}`)).id;
  more.push(id);
  await client.texts.create(textLayer.id, id, body);
  const raw = await client.documents.get(id, true);
  const text = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...body.matchAll(/\S+/g)].map((m) => ({
    begin: m.index,
    end: m.index + m[0].length,
  }));
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE), text, begin: 0, end: cpLength(body) },
  ]);
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.WORD), text, ...w })),
  );
  const morphemes = chains.flatMap((chain, n) =>
    chain.map((metadata, i) => ({
      tokenLayerId: layers.morph,
      text,
      ...words[n],
      precedence: i + 1,
      metadata,
    })),
  );
  if (morphemes.length) await client.tokens.bulkCreate(morphemes);
  return id;
}
test.afterAll(async () => {
  for (const id of more) await client.documents.delete(id).catch(() => {});
});
async function openDoc(page, id) {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${id}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
}

test('in a right-to-left text the pieces run right to left, tied the same way', async ({
  page,
}) => {
  const machine = { prov: 'inferred', provSource: 'service:e2e' };
  const id = await docWith('pieces-rtl', 'كاتب قرأ', [
    [
      { form: 'ك_ت_ب', pieceGaps: [1, 1], ...machine },
      { form: 'ا_ِ', pieceGaps: [1] },
    ],
  ]);
  await openDoc(page, id);
  const box = async (at) => (await piece(page, 0, at).boundingBox()).x;
  const xs = [];
  for (let at = 0; at < 5; at += 1) xs.push(await box(at));
  expect(xs).toEqual([...xs].sort((a, b) => b - a));
  // The line starts inside the first piece's column, which is the rightmost,
  // and reaches its left edge.
  const column = word(page, 0).locator('.igt-morph-form').first();
  const [cell, tie] = [
    await column.boundingBox(),
    await column.locator('.igt-tie').first().boundingBox(),
  ];
  expect(cell.x + cell.width - (tie.x + tie.width)).toBeGreaterThan(4);
  expect(tie.x).toBeLessThanOrEqual(cell.x);
  // The row of labels is as tall as the row of forms.
  const label = await page.locator('.igt-row-label--morphform').boundingBox();
  expect(Math.abs(label.height - cell.height)).toBeLessThan(1);
  expect(Math.abs(label.y - cell.y)).toBeLessThan(1);
  await shot(page, 'right-to-left');
});

test('another document’s analysis is suggested as it is said, and accepted with its gaps', async ({
  page,
}) => {
  const form = `ge${NONCE}t`;
  await docWith('pieces-source', form, [[{ form: 'ge_t', pieceGaps: [1] }, { form: NONCE }]]);
  const id = await docWith('pieces-target', form, []);
  await openDoc(page, id);
  await expect(piece(page, 0, 0)).toHaveAttribute('placeholder', `ge-${NONCE}-t`);
  await piece(page, 0, 0).click();
  await page.keyboard.press('Enter');
  await expect.poll(() => pieces(page, 0)).toEqual(['ge', NONCE, 't']);
  const read = async () => {
    const raw = await client.documents.get(id, true);
    const layer = raw.textLayers.flatMap((t) => t.tokenLayers).find((l) => l.id === layers.morph);
    return layer.tokens
      .sort((a, b) => a.precedence - b.precedence)
      .map((t) => [t.metadata.form, t.metadata.pieceGaps ?? null]);
  };
  await expect.poll(read).toEqual([
    ['ge_t', [1]],
    [NONCE, null],
  ]);
});

test('the popover offers the later morphemes, and says what joining one deletes', async ({
  page,
}) => {
  const id = await docWith('pieces-popover', 'gesagt', [
    [{ form: 'ge' }, { form: 'sag' }, { form: 't' }],
  ]);
  await openDoc(page, id);
  await word(page, 0).locator('[data-tier="ma:Gloss"]').nth(2).fill('3SG');
  await page.keyboard.press('Enter');
  await expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);
  await opener(page, 0, 0).click();
  const group = page.getByRole('group', { name: 'Continues at' });
  await group.getByRole('button', { name: 't', exact: true }).click();
  await expect(
    page.getByText('Joining deletes the link or values of “t”.'),
  ).toBeVisible();
  expect(await pieces(page, 0)).toEqual(['ge', 'sag', 't']);
  if (SHOTS) await page.locator('.igt-vocab-pop').screenshot({ path: `${SHOTS}/popover.png` });
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect.poll(async () => page.locator('.igt-tie').count()).toBe(3);
});

test('a minimized Morphemes row stays 6px high in every column', async ({ page }) => {
  await page.addInitScript(
    (key) => localStorage.setItem(key, JSON.stringify(['morphform'])),
    `plaid_igt_collapsed_rows:${projectId}`,
  );
  const id = await docWith('pieces-minimized', 'gesagt', [
    [{ form: 'ge_t', pieceGaps: [1] }, { form: 'sag' }],
  ]);
  await openDoc(page, id);
  const height = (locator) => locator.evaluateAll((els) => els.map((el) => el.offsetHeight));
  expect(await height(page.locator('[data-row="morphform"]'))).toEqual([6, 6, 6, 6]);
  await expect(page.locator('.igt-tie').first()).toBeHidden();
});
