import { readFileSync } from 'node:fs';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createNotesCorpus } from './notesCorpus.js';

// The Grammar notes tab: a person's own notes, claims with searches counted
// live, and the sentences pinned from them. The numbers are read off
// notesCorpus.js, which three words of have a negative prefix.

const READER = { email: 'notes-reader@x.com', password: 'notes-pass-1' };
const QUESTIONS = Buffer.from('Who came?\r\n');
const NEGATED = 'w{ ^ m[gloss="NEG"] }';
const PAST = 'w{ m[gloss="PST"] }';

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createNotesCorpus(client, `Grammar notes ${Date.now()}`);
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(corpus.projectId, READER.email);
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId).catch(() => {});
});

const tab = (of = corpus) => `/#/projects/${of.projectId}?tab=notes`;
const claimAt = (page, n = 0) => page.locator('[data-claim]').nth(n);
const loose = (page) => page.locator('[data-loose]');
const search = (page, handle) => page.locator(`[data-search="${handle}"]`);
const count = (page, handle) => search(page, handle).locator('[data-count]');
const examples = (page) => page.locator('[data-example]');
// Nothing waits to be written: leaving the page would ask nothing.
const saved = (page) =>
  expect
    .poll(() =>
      page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    )
    .toBe(true);

const newNote = async (page, title, claim, of = corpus) => {
  await page.goto(tab(of));
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Title').fill(title);
  if (claim) {
    await page.getByRole('button', { name: 'Add claim' }).click();
    await page.getByLabel('Claim', { exact: true }).last().fill(claim);
  }
};
// An item of the menu beside the title.
const noteMenu = async (page, item) => {
  await page.getByRole('button', { name: 'Note actions' }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
const deleteNote = async (page) => {
  await noteMenu(page, 'Delete note');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
};
// `place` is a claim, or null for a search outside claims.
const addSearch = async (page, place, pattern, { none, label } = {}) => {
  if (place) await place.getByRole('button', { name: 'Add search' }).click();
  else await noteMenu(page, 'Add search outside claims');
  const editor = page.locator('[data-search-editor]');
  await editor.getByLabel('Pattern', { exact: true }).fill(pattern);
  if (label) await editor.getByLabel('Label').fill(label);
  if (none) await editor.getByLabel('Expect no hits').check();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toHaveCount(0);
};
const pinFirst = async (page, handle) => {
  await count(page, handle).click();
  await search(page, handle).getByRole('button', { name: 'Pin', exact: true }).first().click();
  await count(page, handle).click();
};
const shot = async (locator, name) => {
  if (process.env.NOTES_SHOTS)
    await locator.screenshot({ path: `${process.env.NOTES_SHOTS}/${name}.png` });
};
// A viewport, so that nothing sticky cuts across it.
const view = async (page, name) => {
  if (process.env.NOTES_SHOTS)
    await page.screenshot({ path: `${process.env.NOTES_SHOTS}/${name}.png` });
};
const copyAs = async (page, button, format) => {
  await button.click();
  await page.getByRole('menuitem', { name: format }).click();
  await expect(page.getByText('Copied', { exact: true }).first()).toBeVisible();
  return page.evaluate(() => navigator.clipboard.readText());
};

// Side by side goes over the end of a word: heron before NEG, fish before NEG and
// fish before catch. A word around them keeps them in it.
test('morphemes side by side in a note’s search, in one word and in two', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Neighbours', 'Nouns stand before their verb.');
  const claim = claimAt(page);
  const pair = 'm[gloss=/heron|fish/] m[gloss=/NEG|catch|VBZ/]';
  await addSearch(page, claim, pair);
  await addSearch(page, claim, `w{ ${pair} }`);
  await expect(count(page, 'q1')).toHaveText('4 hits');
  await expect(count(page, 'q2')).toHaveText('1 word');
  await count(page, 'q1').click();
  await expect(search(page, 'q1').locator('.bg-highlight').first()).toBeVisible();
  // Each half in its own colour, on two words or on one.
  const colours = await search(page, 'q1')
    .locator('.bg-highlight')
    .evaluateAll((els) => els.map((el) => el.getAttribute('style')?.match(/mark-\d/)?.[0]));
  expect(colours.filter((c) => c === 'mark-1').length).toBeGreaterThanOrEqual(4);
  expect(colours.filter((c) => c === 'mark-2').length).toBeGreaterThanOrEqual(4);
  expect(new Set(colours).size).toBe(2);
  await saved(page);
});

test('a note is written, its searches are counted, and a reload shows all of it', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(tab());
  await expect(
    page.getByText('Private notes, not shown to other members of the project.'),
  ).toBeVisible();
  await newNote(page, 'Negation', 'The negative prefix is word-initial.');
  const claim = claimAt(page);
  await addSearch(page, claim, NEGATED);
  await addSearch(page, claim, 'w{ m[] .. m[gloss="NEG"] }', {
    none: true,
    label: 'Prefix after another morpheme',
  });
  await addSearch(page, claim, 'w[!`Part of Speech`]', { none: true, label: 'Untagged' });
  await expect(count(page, 'q1')).toHaveText('3 words');
  await expect(count(page, 'q2')).toHaveText('No hits, as expected');
  await expect(count(page, 'q3')).toHaveText('1 word, expected none');
  await expect(claim.locator('[data-unexpected]')).toHaveText('Unexpected hits: q3');

  await pinFirst(page, 'q1');
  await claim.getByRole('button', { name: 'Add argument' }).click();
  await page.locator('.guideline-editor__doc').click();
  await page.keyboard.type('It opens every negated verb.');
  await page.keyboard.press('Escape');
  await saved(page);

  await page.reload();
  await expect(page.getByLabel('Title')).toHaveValue('Negation');
  await expect(page.getByLabel('Claim', { exact: true })).toHaveValue(
    'The negative prefix is word-initial.',
  );
  await expect(count(page, 'q1')).toHaveText('3 words');
  await expect(count(page, 'q2')).toHaveText('No hits, as expected');
  await expect(search(page, 'q3')).toContainText('Untagged');
  await expect(examples(page)).toHaveCount(1);
  await expect(examples(page)).toContainText('The heron did not come.');
  await expect(page.getByText('It opens every negated verb.')).toBeVisible();
  await expect(claim.locator('[data-unexpected]')).toBeVisible();
  await claim.locator('[data-unexpected]').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Found by a search marked “Expect no hits”');
  await view(page, 'B2-unexpected-hits');
  await page.mouse.move(0, 0);
  await search(page, 'q2').getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByLabel('Expect no hits')).toBeChecked();
  await view(page, 'B1-search-editor');
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('link', { name: 'Grammar notes' }).last().click();
  await expect(page.getByRole('row', { name: /Negation/ }).getByRole('cell')).toHaveText([
    /^Negation\s*Unexpected hits$/,
    '1',
    '0',
    '0',
  ]);
  await view(page, 'B3-notes-list');
});

test('the count and the results in place are those of the Search tab', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Past', 'The past suffix is final.');
  await addSearch(page, claimAt(page), PAST);
  await expect(count(page, 'q1')).toHaveText('3 words');
  await count(page, 'q1').click();
  const rows = search(page, 'q1').locator('[data-results] a');
  await expect(rows).toHaveCount(3);
  const inPlace = await rows.evaluateAll((links) => links.map((a) => a.getAttribute('href')));
  // Each word, and the past morpheme it was found by.
  await expect(search(page, 'q1').locator('mark')).toHaveText(['metola', 'tola', 'tapia']);
  await expect(search(page, 'q1').locator('bdi.bg-highlight[class]')).toHaveText(
    Array(3).fill(['a', 'PST']).flat(),
  );
  await saved(page);

  await search(page, 'q1').getByRole('link', { name: 'Open in Search' }).click();
  await expect(page.locator('#search-pattern')).toHaveValue(PAST);
  await expect(page.getByText(/^3 (hits|words)/)).toBeVisible();
  for (const href of inPlace) await expect(page.locator(`a[href="${href}"]`)).toHaveCount(1);
});

test('the results page through every sentence once', async ({ page }) => {
  test.slow();
  const own = await createNotesCorpus(
    client,
    `Grammar notes paged ${Date.now()}`,
    [14, 20, 9, 25, 3, 10].map((n, d) => ({
      name: `Text ${d}`,
      sentences: Array.from({ length: n }, (_, i) => [
        `Sentence ${i}.`,
        ...['nasu', 'fish', 'n', 'me-kan-e', 'NEG-eat-PRS', 'v'],
      ]),
    })),
  );
  try {
    await seedAuth(page);
    await newNote(page, 'Paged', 'A claim.', own);
    await addSearch(page, claimAt(page), NEGATED);
    await expect(count(page, 'q1')).toHaveText('81 words');
    await count(page, 'q1').click();
    const links = search(page, 'q1').locator('[data-results] a');
    const next = search(page, 'q1').getByRole('button', { name: 'Next page' });
    const seen = [];
    for (const [range, n] of [
      ['1–25 of 25+', 25],
      ['26–50 of 50+', 25],
      ['51–75 of 75+', 25],
      ['76–81 of 81', 6],
    ]) {
      await expect(search(page, 'q1').getByText(range)).toBeVisible();
      await expect(links).toHaveCount(n);
      seen.push(...(await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')))));
      if (n === 25) await next.click();
    }
    await expect(next).toBeDisabled();
    const all = own.documents.flatMap((d) => d.sentences.map((s) => s.id));
    const idOf = (href) => all.find((id) => href.includes(id));
    expect(seen.map(idOf).sort()).toEqual([...all].sort());
  } finally {
    await client.projects.delete(own.projectId);
  }
});

test('a loose search moves into a claim, and a handle is not used again', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Case', 'The locative is a suffix.');
  await addSearch(page, null, 'm[gloss="LOC"]', { none: true });
  await expect(count(page, 'q1')).toHaveText('2 morphemes, expected none');
  await pinFirst(page, 'q1');
  await loose(page).getByRole('button', { name: 'Move to claim' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(loose(page)).toHaveCount(0);
  await expect(claimAt(page).locator('[data-unexpected]')).toHaveText('Unexpected hits: q1');
  await expect(claimAt(page).locator('[data-example]')).toHaveCount(1);

  await search(page, 'q1').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('[data-search]')).toHaveCount(0);
  await expect(examples(page)).toHaveCount(1);
  await expect(claimAt(page).locator('[data-unexpected]')).toHaveCount(0);
  await addSearch(page, claimAt(page), PAST);
  await expect(search(page, 'q2')).toBeVisible();
});

test('a pattern that cannot be read is not saved, and one a changed field broke leaves the rest', async ({
  page,
}) => {
  const own = await createNotesCorpus(client, `Grammar notes broken ${Date.now()}`);
  try {
    await seedAuth(page);
    await newNote(page, 'Broken', 'A claim.', own);
    await claimAt(page).getByRole('button', { name: 'Add search' }).click();
    const editor = page.locator('[data-search-editor]');
    await editor.getByLabel('Pattern', { exact: true }).fill('w[colour="red"]');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('A word has no field “colour”');
    await editor.getByLabel('Pattern', { exact: true }).fill('w[`Part of Speech`="v"]');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await addSearch(page, claimAt(page), PAST);
    await saved(page);

    await client.spanLayers.update(own.layerNamed('Part of Speech'), 'Class');
    await page.reload();
    await expect(search(page, 'q1').getByRole('alert')).toContainText(
      'A word has no field “Part of Speech”',
    );
    await expect(count(page, 'q2')).toHaveText('3 words');
  } finally {
    await client.projects.delete(own.projectId);
  }
});

test('counts and examples follow the texts', async ({ page }) => {
  const own = await createNotesCorpus(client, `Grammar notes live ${Date.now()}`);
  try {
    await seedAuth(page);
    await newNote(page, 'Live', 'A claim.', own);
    await addSearch(page, claimAt(page), NEGATED);
    await count(page, 'q1').click();
    const pins = search(page, 'q1').getByRole('button', { name: 'Pin', exact: true });
    for (let left = 3; left > 0; left -= 1) {
      await expect(pins).toHaveCount(left);
      await pins.first().click();
    }
    await saved(page);

    // The first verb loses its NEG, the third sentence is joined to the second,
    // and the other text goes.
    const [first, second] = own.documents;
    const raw = await client.documents.get(first.id, true);
    const glosses = raw.textLayers[0].tokenLayers
      .flatMap((l) => l.spanLayers)
      .find((l) => l.name === 'Gloss').spans;
    await client.spans.update(glosses.find((s) => s.value === 'NEG').id, 'not');
    await client.tokens.merge(first.sentences[1].id, first.sentences[2].id);
    await client.documents.delete(second.id);

    await page.reload();
    await expect(count(page, 'q1')).toHaveText('1 word');
    await expect(examples(page).nth(0)).toContainText('No longer found by q1');
    await expect(examples(page).nth(0)).toContainText('The heron did not come.');
    for (const n of [1, 2]) {
      await expect(examples(page).nth(n)).toContainText('This sentence no longer exists.');
    }
    await examples(page).nth(1).getByRole('button', { name: 'Remove' }).click();
    await expect(examples(page)).toHaveCount(2);
    await examples(page).nth(1).getByRole('button', { name: 'Move up' }).click();
    await expect(examples(page).nth(0)).toContainText('This sentence no longer exists.');
    await examples(page).nth(1).getByRole('button', { name: 'Unpin' }).click();
    await expect(examples(page)).toHaveCount(1);
  } finally {
    await client.projects.delete(own.projectId);
  }
});

test('a claim copies with its examples as Copy as IGT writes them', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seedAuth(page);
  await newNote(page, 'Copy', 'Negation is a prefix.');
  await addSearch(page, claimAt(page), NEGATED);
  await pinFirst(page, 'q1');
  const { id: docId, sentences } = corpus.documents[0];
  const own = {};
  const plain = await copyAs(
    page,
    page.getByRole('button', { name: 'Note actions' }),
    'Plain text',
  );
  await expect(page.getByText('Copied', { exact: true })).toHaveCount(0, { timeout: 15000 });
  const tex = await copyAs(page, page.getByRole('button', { name: 'Copy claim' }), /gb4e/);
  await saved(page);

  await page.goto(`/#/projects/${corpus.projectId}/documents/${docId}?tab=analyze`);
  const row = page.locator(`[data-sentence-id="${sentences[0].id}"]`).first();
  for (const format of ['Plain text', 'gb4e']) {
    await row.hover();
    await row.locator('.igt-copy__caret').click();
    await row.locator('.igt-copy__item', { hasText: format }).click();
    await expect(row.locator('.igt-copy__btn')).toHaveText(/Copied/);
    own[format] = await page.evaluate(() => navigator.clipboard.readText());
    await expect(row.locator('.igt-copy__btn')).not.toHaveText(/Copied/);
  }
  expect(plain.startsWith('Copy\n\nNegation is a prefix.\n\n(1) ')).toBe(true);
  for (const line of own['Plain text'].trim().split('\n')) expect(plain).toContain(line);
  expect(tex).toContain('\\textbf{Negation is a prefix.}');
  expect(tex).toContain(own.gb4e.trim());
});

test('an argument shows the counts it names, and copies them', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seedAuth(page);
  await newNote(page, 'Counts', 'Negation is a prefix.');
  const claim = claimAt(page);
  await addSearch(page, claim, NEGATED);
  await addSearch(page, null, 'w[`Part of Speech`="v"]');
  await expect(count(page, 'q2')).toHaveText('7 words');
  await claim.getByRole('button', { name: 'Add argument' }).click();
  const writing = page.locator('.guideline-editor__doc');
  await writing.click();
  await page.keyboard.type('{q1} of {q2} verbs, see {q9}.');
  await page.keyboard.press('Escape');
  const argument = claim.locator('.md-body');
  await expect(argument).toHaveText('3 of 7 verbs, see {q9}.');

  // The dead handle is listed first, and Cancel copies nothing.
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  const copy = page.getByRole('button', { name: 'Copy claim' });
  await copy.click();
  await page.getByRole('menuitem', { name: 'Plain text' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Copy with these as typed?');
  await expect(ask).toContainText('{q9}');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('before');

  await claim.locator('[data-reading]').click();
  await expect(writing).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('{q1} of {q2} verbs, see {q2}.');
  await page.keyboard.press('Escape');
  await expect(argument).toHaveText('3 of 7 verbs, see 7.');
  expect(await copyAs(page, copy, 'Plain text')).toContain('3 of 7 verbs, see 7.');
});

test('a link chosen right after the caret is moved goes to the caret', async ({ page }) => {
  const own = await createNotesCorpus(client, `Grammar notes caret ${Date.now()}`);
  try {
    await seedAuth(page);
    await newNote(page, 'Links', 'Negation is a prefix.', own);
    await addSearch(page, claimAt(page), NEGATED);
    await count(page, 'q1').click();
    await claimAt(page).getByRole('button', { name: 'Add argument' }).click();
    const writing = page.locator('.guideline-editor__doc');
    await expect(writing).toBeFocused();
    await page.keyboard.type('Here  begins it.');
    const link = search(page, 'q1').getByRole('button', { name: 'Link in text' }).first();
    const at = await link.boundingBox();
    // All at once, so that the press comes before the browser tells of the move.
    await Promise.all([
      ...Array.from(' begins it.', () => page.keyboard.press('ArrowLeft')),
      page.mouse.click(at.x + at.width / 2, at.y + at.height / 2),
    ]);
    await page.getByRole('menuitem', { name: 'me NEG', exact: true }).click();
    await expect(writing).toHaveText('Here me ‘NEG’ begins it.');
  } finally {
    await client.projects.delete(own.projectId);
  }
});

test('an argument links to a morpheme, which opens in Analyze and says when it is deleted', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const own = await createNotesCorpus(client, `Grammar notes links ${Date.now()}`);
  try {
    await seedAuth(page);
    await newNote(page, 'Links', 'Negation is a prefix.', own);
    await addSearch(page, claimAt(page), NEGATED);
    await pinFirst(page, 'q1');
    await count(page, 'q1').click();
    const linkTo = async (of, name) => {
      await of.getByRole('button', { name: 'Link in text' }).first().click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    };
    await claimAt(page).getByRole('button', { name: 'Add argument' }).click();
    const writing = page.locator('.guideline-editor__doc');
    await expect(writing).toBeFocused();
    await page.keyboard.type('Here  begins it.');
    for (let i = 0; i < ' begins it.'.length; i += 1) await page.keyboard.press('ArrowLeft');
    await search(page, 'q1').getByRole('button', { name: 'Link in text' }).first().click();
    await shot(page.locator('body'), '2-link-menu');
    await page.getByRole('menuitem', { name: 'me NEG', exact: true }).click();
    await expect(writing).toHaveText('Here me ‘NEG’ begins it.');
    await expect(writing).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' See ');
    await linkTo(examples(page).first(), 'Whole sentence');
    await expect(writing).toHaveText('Here me ‘NEG’ begins it. See #1 karu metola');
    await expect(page.locator('[data-link]')).toHaveCount(2);
    await shot(page.locator('body'), '3-links-while-writing');
    await page.keyboard.press('Escape');
    const chip = claimAt(page).locator('[data-part="r1"]');
    await expect(chip).toHaveText('me ‘NEG’');
    await expect(claimAt(page).locator('.md-body')).toHaveText(
      'Here me ‘NEG’ begins it. See #1 karu metola',
    );

    // With nothing being written the handle is copied, the one the target has.
    await linkTo(examples(page).first(), 'me NEG');
    await expect(page.getByText('Copied {r1}')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('{r1}');
    expect(await copyAs(page, page.getByRole('button', { name: 'Copy claim' }), 'Plain')).toContain(
      'Here me ‘NEG’ begins it. See (1)',
    );

    const card = page.locator('[data-link-card]');
    await count(page, 'q1').click();
    await chip.hover();
    await expect(card).toContainText('The heron did not come.');
    await expect(card.locator('mark')).toHaveText('metola');
    await expect(card.locator('bdi.bg-highlight')).toHaveText('me');
    await shot(page.locator('body'), '4-link-hover');
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await saved(page);

    // Headless Chrome now and then opens no tab for a middle click the link got.
    await expect(async () => {
      const [tab] = await Promise.all([
        context.waitForEvent('page', { timeout: 3000 }),
        chip.click({ button: 'middle' }),
      ]);
      await tab.close();
    }).toPass();
    const address = page.url();
    await chip.click();
    const cell = page.locator('.igt-morph-field:focus');
    await expect(cell).toHaveAttribute('data-prec', '1');
    const [text] = own.documents;
    await expect(cell).toHaveAttribute('data-word', text.words[1].id);

    // Another gloss is said until it is accepted, a deleted morpheme for good.
    const raw = await client.documents.get(text.id, true);
    const gloss = raw.textLayers[0].tokenLayers
      .flatMap((l) => l.spanLayers)
      .find((l) => l.name === 'Gloss')
      .spans.find((s) => s.value === 'NEG');
    await client.spans.update(gloss.id, 'not');
    await page.goto(address);
    await expect(chip).toHaveText('me ‘not’ changed');
    await claimAt(page).getByRole('button', { name: 'Edit argument' }).focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-link="r1"]').getByRole('button', { name: 'Accept' }).click();
    await page.keyboard.press('Escape');
    await expect(chip).toHaveText('me ‘not’');
    await saved(page);

    await client.tokens.delete(text.morphemes[1].id);
    await page.reload();
    await expect(chip).toHaveText('me ‘not’ deleted');
    await expect(chip).not.toHaveAttribute('href');
    await chip.focus();
    await expect(card).toContainText('Deleted from its text.');
    await expect(card).toContainText('me ‘not’, The heron and the snail #1');
    await shot(page.locator('body'), '5-gone-link');
  } finally {
    await client.projects.delete(own.projectId);
  }
});

test('an argument is written with chips, picked at a brace or clicked in a hit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await seedAuth(page);
  await newNote(page, 'Chips', 'Negation is a prefix.');
  const claim = claimAt(page);
  await addSearch(page, claim, NEGATED, { label: 'Prefix first in its word' });
  await pinFirst(page, 'q1');
  const words = examples(page).first().locator('[data-word]');
  // Nothing is clickable while nothing is written.
  await words.nth(1).locator('[data-morpheme]').first().click();
  await expect(page.getByText('Copied {r1}')).toHaveCount(0);

  await claim.getByRole('button', { name: 'Add argument' }).click();
  const writing = page.locator('.guideline-editor__doc');
  await expect(writing).toBeFocused();
  await page.keyboard.type('In all {');
  const offered = page.locator('[data-atom-list]').getByRole('option');
  await expect(offered).toHaveText(['{q1}Prefix first in its word3']);
  await page.keyboard.press('Enter');
  await expect(offered).toHaveCount(0);
  await page.keyboard.type(' words, as in ');
  await words.nth(1).locator('[data-morpheme]').first().hover();
  await expect(page.getByText(/^Click a word or morpheme to link it/)).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await expect(writing).toHaveText('In all 3 words, as in me ‘NEG’');
  await expect(writing).toBeFocused();
  await page.keyboard.type(' and ');
  await words.nth(0).locator('[data-morpheme]').first().click();
  await expect(writing).toHaveText('In all 3 words, as in me ‘NEG’ and karu ‘heron’');
  await page.keyboard.type(' or {r');
  await expect(offered).toHaveText([
    '{r1}me‘NEG’',
    '{r2}karu‘heron’',
    '{q1}Prefix first in its word3',
  ]);
  await shot(page.locator('body'), '4-chips-while-writing');
  await page.keyboard.press('Escape');
  await expect(offered).toHaveCount(0);
  for (let i = 0; i < ' or {r'.length; i += 1) await page.keyboard.press('Backspace');
  // One press takes a chip whole, and an arrow steps over one.
  await page.keyboard.press('Backspace');
  await expect(writing).toHaveText('In all 3 words, as in me ‘NEG’ and ');
  for (let i = 0; i < ' and '.length + 1; i += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('the prefix ');
  await expect(writing).toHaveText('In all 3 words, as in the prefix me ‘NEG’ and ');
  await words.nth(1).locator('[data-morpheme]').nth(1).hover();
  await shot(page.locator('body'), '5-click-to-link');

  // The text underneath holds the handles.
  await page.getByRole('button', { name: 'Markdown' }).click();
  await expect(page.getByLabel('Markdown')).toHaveValue(
    /^In all \{q1\} words, as in the prefix \{r1\} and/,
  );
  await page.getByRole('button', { name: 'Rich text' }).click();
  await expect(writing.locator('[data-atom]')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(claim.locator('.md-body')).toHaveText(
    'In all 3 words, as in the prefix me ‘NEG’ and',
  );
  await saved(page);
  await page.reload();
  await expect(claim.locator('[data-part="r1"]')).toHaveText('me ‘NEG’');
});

test('a claim and its argument are edited in place and saved with no button', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedAuth(page);
  await newNote(page, 'In place', 'Negation is a prefix.');
  const claim = claimAt(page);
  await addSearch(page, claim, NEGATED);
  await claim.getByRole('button', { name: 'Add argument' }).click();
  const writing = page.locator('.guideline-editor__doc');
  await expect(writing).toBeFocused();
  await page.keyboard.type('It opens every negated verb in the texts.');
  await expect(page.locator('[data-saved]')).toHaveText('Saved');
  // Its results open beside it, and going on to another part leaves it.
  await count(page, 'q1').click();
  await expect(page.locator('[data-results]')).toBeVisible();
  await expect(writing).toBeVisible();
  await count(page, 'q1').click();
  const text = claim.getByLabel('Claim', { exact: true });
  await text.click();
  await expect(writing).toHaveCount(0);
  await expect(text).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' Always.');

  // A click puts the caret there, and the text does not move.
  const read = claim.locator('.md-body');
  const word = await read.locator('p').evaluate((p) => {
    const at = p.firstChild.data.indexOf('negated');
    const range = document.createRange();
    range.setStart(p.firstChild, at);
    range.setEnd(p.firstChild, at + 1);
    const { left, top, height } = range.getBoundingClientRect();
    return { x: left + 1, y: top + height / 2, line: p.getBoundingClientRect().y };
  });
  await page.mouse.move(word.x, word.y);
  await view(page, 'A1-hover');
  await page.mouse.click(word.x, word.y);
  await expect(writing).toBeFocused();
  expect((await writing.locator('p').boundingBox()).y).toBeCloseTo(word.line, 0);
  await page.keyboard.type('plainly ');
  await expect(writing).toHaveText('It opens every plainly negated verb in the texts.');
  await expect(page.locator('[data-saved]')).toBeVisible();
  await view(page, 'A2-writing');
  // Escape keeps it, and a key typed on it goes at its end.
  await page.keyboard.press('Escape');
  await expect(claim.getByRole('button', { name: 'Edit argument' })).toBeFocused();
  await page.keyboard.type('!');
  await expect(writing).toHaveText('It opens every plainly negated verb in the texts.!');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await view(page, 'A3-read');
  await saved(page);
  await page.reload();
  await expect(text).toHaveValue('Negation is a prefix. Always.');
  await expect(read).toHaveText('It opens every plainly negated verb in the texts.');
});

// Nothing here waits between the press and the first key.
test('what is typed as soon as a text opens is kept', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Typed at once');
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  await page.keyboard.type('Typed at once.');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-text] .md-body')).toHaveText('Typed at once.');
});

test('what is typed while the editor is still loading is kept', async ({ page }) => {
  await seedAuth(page);
  let load;
  const loading = new Promise((resolve) => (load = resolve));
  await page.route(/GuidelineEditor/, async (route) => {
    await loading;
    await route.continue();
  });
  await newNote(page, 'Typed while loading', 'First claim');
  await claimAt(page).getByRole('button', { name: 'Add argument' }).click();
  await page.keyboard.type('Typed early', { delay: 30 });
  await expect(page.locator('[data-writing] textarea')).toHaveValue('Typed early');
  load();
  await expect(page.locator('.guideline-editor__doc')).toBeFocused();
  await page.keyboard.type(', and on.');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-reading] .md-body')).toHaveText('Typed early, and on.');
  await saved(page);
  await page.reload();
  await expect(page.locator('[data-reading] .md-body')).toHaveText('Typed early, and on.');
});

test('a link chosen while the editor is still loading goes in the text', async ({ page }) => {
  await seedAuth(page);
  let load;
  const loading = new Promise((resolve) => (load = resolve));
  await page.route(/GuidelineEditor/, async (route) => {
    await loading;
    await route.continue();
  });
  await newNote(page, 'Linked while loading', 'Negation is a prefix.');
  await addSearch(page, claimAt(page), NEGATED);
  await count(page, 'q1').click();
  await claimAt(page).getByRole('button', { name: 'Add argument' }).click();
  await page.keyboard.type('See here.');
  for (let i = 0; i < 'here.'.length; i += 1) await page.keyboard.press('ArrowLeft');
  await search(page, 'q1').getByRole('button', { name: 'Link in text' }).first().click();
  await page.getByRole('menuitem', { name: 'Whole sentence', exact: true }).click();
  await page.keyboard.type(' and ');
  await expect(page.locator('[data-writing] textarea')).toHaveValue('See {r1} and here.');
  load();
  const writing = page.locator('.guideline-editor__doc');
  await expect(writing).toBeFocused();
  await expect(writing).toHaveText('See #1 karu metola and here.');
  await page.keyboard.press('Escape');
  await expect(claimAt(page).locator('.md-body')).toHaveText('See #1 karu metola and here.');
  await saved(page);
});

test('what is typed goes where the text was clicked, though it is left before the editor is there', async ({
  page,
}) => {
  await seedAuth(page);
  await newNote(page, 'Left early');
  const shown = page.locator('[data-text] .md-body');
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  await page.keyboard.type('The heron is **not** here.');
  await page.keyboard.press('Escape');
  await expect(shown).toHaveText('The heron is not here.');
  await saved(page);

  let load;
  const loading = new Promise((resolve) => (load = resolve));
  await page.route(/GuidelineEditor/, async (route) => {
    await loading;
    await route.continue();
  });
  await page.reload();
  const { x, y } = await shown.evaluate((el) => {
    const word = document.createRange();
    word.setStart(el.querySelector('strong').nextSibling, 1);
    word.setEnd(el.querySelector('strong').nextSibling, 2);
    const at = word.getBoundingClientRect();
    return { x: at.left + 1, y: at.top + at.height / 2 };
  });
  await page.mouse.click(x, y);
  await page.keyboard.type('a_b ');
  await page.getByLabel('Title').click();
  load();
  await expect(shown).toHaveText('The heron is not a_b here.');
  await expect(page.getByLabel('Title')).toBeFocused();
  await saved(page);
  await page.reload();
  await expect(shown).toHaveText('The heron is not a_b here.');
});

test('no key is lost as the editor takes over from the box', async ({ page }) => {
  await seedAuth(page);
  let load;
  await page.route(/GuidelineEditor/, async (route) => {
    await new Promise((resolve) => (load = resolve));
    await route.continue();
  });
  const keys = 'abcdefghijklmnopqrstuvwxyz'.repeat(2);
  for (const wait of [250, 330, 410]) {
    load = null;
    await page.goto('about:blank');
    await newNote(page, `Taken over at ${wait}`);
    await page.getByRole('button', { name: 'Add text', exact: true }).click();
    await expect.poll(() => load).toBeTruthy();
    setTimeout(load, wait);
    await page.keyboard.type(keys, { delay: 40 });
    await expect(page.locator('.guideline-editor__doc')).toHaveText(keys);
  }
});

test('what is typed as soon as anything else is added is kept', async ({ page }) => {
  await seedAuth(page);
  await page.goto(tab());
  const typed = 'Typed at once.';
  const title = page.getByLabel('Title');
  await page.getByRole('button', { name: 'New note' }).click();
  await page.keyboard.type(typed);
  await expect(title).toHaveValue(typed);
  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.keyboard.type(typed);
  await expect(page.getByLabel('Claim', { exact: true })).toHaveValue(typed);

  const pattern = page.locator('[data-search-editor]').getByLabel('Pattern', { exact: true });
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await claimAt(page).getByRole('button', { name: 'Add search' }).click();
  await page.keyboard.type(typed);
  await expect(pattern).toHaveValue(typed);
  await cancel.click();
  await noteMenu(page, 'Add search outside claims');
  await page.keyboard.type(typed);
  await expect(pattern).toHaveValue(typed);
  await cancel.click();

  // From a menu too, also where a timer comes long after the keys, as it does on
  // a slow machine.
  await page.evaluate(() => {
    const { setTimeout } = window;
    window.setTimeout = (fn, ms = 0, ...args) => setTimeout(fn, ms + 1000, ...args);
  });
  const insert = async (item) => {
    await page.getByRole('button', { name: 'Add here' }).first().click();
    await page.getByRole('menuitem', { name: item, exact: true }).click();
    await page.keyboard.type(typed);
  };
  await insert('Add claim');
  await expect(page.locator('[data-claim]')).toHaveCount(2);
  await expect(page.getByLabel('Claim', { exact: true }).first()).toHaveValue(typed);
  await insert('Add text');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-text] .md-body')).toHaveText(typed);
  await claimAt(page).getByRole('button', { name: 'Claim actions' }).click();
  await page.getByRole('menuitem', { name: 'Add text above' }).click();
  await page.keyboard.type(typed);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-text] .md-body')).toHaveText([typed, typed]);
});

test('what is typed as soon as a link is put in, or a button of the text is pressed, is kept', async ({
  page,
}) => {
  await seedAuth(page);
  await newNote(page, 'Typed after a link', 'Negation is a prefix.');
  await addSearch(page, claimAt(page), NEGATED);
  await count(page, 'q1').click();
  await claimAt(page).getByRole('button', { name: 'Add argument' }).click();
  const writing = page.locator('.guideline-editor__doc');
  await expect(writing).toBeFocused();
  await page.keyboard.type('See ');
  // A slow machine, where a timer and a frame come long after the keys.
  await page.evaluate(() => {
    const { setTimeout } = window;
    window.setTimeout = (fn, ms = 0, ...args) => setTimeout(fn, ms + 1000, ...args);
    window.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 1000);
  });
  const opener = search(page, 'q1').getByRole('button', { name: 'Link in text' }).first();
  const whole = page.getByRole('menuitem', { name: 'Whole sentence', exact: true });
  await opener.click();
  await whole.click();
  await page.keyboard.type(' by mouse ');
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(whole).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type(' by key ');
  await page.getByRole('button', { name: 'Bold', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('bold');
  const kept = 'See #1 karu metola by mouse #1 karu metola by key bold';
  await expect(writing).toHaveText(kept);
  await expect(writing.locator('strong')).toHaveText('bold');
  // What was put off takes the keyboard from nothing.
  await page.waitForTimeout(1500);
  await expect(writing).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(claimAt(page).locator('.md-body')).toHaveText(kept);
  await saved(page);
});

test('a text refused for a change in another tab stays to be copied', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedAuth(page);
  await newNote(page, 'Refused in place', 'First claim');
  await saved(page);
  const older = await page.context().newPage();
  await seedAuth(older);
  await older.goto(page.url());
  await older.getByRole('button', { name: 'Add argument' }).click();
  const writing = older.locator('.guideline-editor__doc');
  await expect(writing).toBeFocused();
  await page.getByLabel('Claim', { exact: true }).fill('Changed elsewhere');
  await saved(page);
  await older.keyboard.type('Typed in the older tab');
  await expect(older.locator('[data-problem]')).toContainText('changed or deleted in another tab');
  await expect(older.locator('[data-saved]')).toHaveCount(0);
  await older.keyboard.type(', and more');
  await expect(writing).toHaveText('Typed in the older tab, and more');
  await older.keyboard.press('Escape');
  await expect(older.locator('[data-reading] .md-body')).toHaveText(
    'Typed in the older tab, and more',
  );
  await expect(older.locator('[data-problem]')).toBeVisible();
  await view(older, 'A4-refused');
  expect(await storedClaims('Refused in place')).toEqual(['Changed elsewhere']);
});

test('a new note says what it holds, and pieces go in between others', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedAuth(page);
  await page.goto(tab());
  await page.getByRole('button', { name: 'New note' }).click();
  const empty = page.locator('[data-empty]');
  await expect(empty).toContainText('Claims, each with searches and example sentences');
  await shot(page.locator('body'), '2-empty-note');
  await page.getByLabel('Title').fill('Between');
  await empty.getByRole('button', { name: 'Add claim' }).click();
  await page.keyboard.type('First claim.');
  await expect(empty).toHaveCount(0);
  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.keyboard.type('Third claim.');

  const gaps = page.locator('[data-insert]');
  await expect(gaps).toHaveCount(2);
  await expect(gaps.nth(1)).toHaveCSS('opacity', '0');
  await gaps.nth(1).hover();
  await expect(gaps.nth(1)).toHaveCSS('opacity', '1');
  await shot(page.locator('body'), '3-insert-hover');
  await gaps.nth(1).click();
  await expect(page.getByRole('menu')).toHaveCSS('opacity', '1');
  await shot(page.locator('body'), '3-insert-menu');
  await page.getByRole('menuitem', { name: 'Add text' }).click();
  await expect(page.locator('.guideline-editor__doc')).toBeFocused();
  await page.keyboard.type('Between the two.');
  await page.keyboard.press('Escape');
  // By the keyboard, before the first.
  await claimAt(page).getByLabel('Claim', { exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(gaps.first()).toBeFocused();
  await expect(gaps.first()).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(claimAt(page).getByLabel('Claim', { exact: true })).toBeFocused();
  await expect(claimAt(page).getByLabel('Claim', { exact: true })).toHaveValue('');
  await page.keyboard.type('Zeroth claim.');
  const order = () =>
    page
      .locator('[data-claim] textarea, [data-text] .md-body')
      .evaluateAll((all) => all.map((el) => el.value ?? el.textContent.trim()));
  const all = ['Zeroth claim.', 'First claim.', 'Between the two.', 'Third claim.'];
  await expect.poll(order).toEqual(all);
  // A text left empty for another part to write is not kept.
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  await expect(page.locator('[data-text]')).toHaveCount(2);
  await claimAt(page).getByRole('button', { name: 'Add search' }).click();
  await expect(page.locator('[data-text]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await saved(page);
  await page.reload();
  await expect.poll(order).toEqual(all);
});

test('text blocks stand between the claims, and move past them', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seedAuth(page);
  await newNote(page, 'Prose', 'First claim.');
  await page.getByRole('button', { name: 'Add claim' }).click();
  await claimAt(page, 1).getByLabel('Claim', { exact: true }).fill('Second claim.');
  const blocks = page.locator('[data-text]');
  const writing = page.locator('.guideline-editor__doc');
  const body = page.locator('[data-claim], [data-text]');
  const order = () =>
    body.evaluateAll((all) =>
      all.map((el) =>
        el.dataset.text ? el.querySelector('.md-body')?.textContent.trim() : 'claim',
      ),
    );
  const menu = async (of, item) => {
    await of.getByRole('button', { name: /actions$/ }).click();
    await page.getByRole('menuitem', { name: item, exact: true }).click();
  };

  await menu(claimAt(page, 1), 'Add text above');
  await expect(writing).toBeFocused();
  await page.keyboard.type('Between the two.');
  await page.keyboard.press('Escape');
  await expect.poll(order).toEqual(['claim', 'Between the two.', 'claim']);
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  await expect(writing).toBeFocused();
  await page.keyboard.type('Last of all.');
  await page.keyboard.press('Escape');
  // One closed with nothing in it is not kept.
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  await expect(writing).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(blocks).toHaveCount(2);
  await menu(blocks.first(), 'Move up');
  await expect.poll(order).toEqual(['Between the two.', 'claim', 'claim', 'Last of all.']);
  await saved(page);
  await page.reload();
  await expect.poll(order).toEqual(['Between the two.', 'claim', 'claim', 'Last of all.']);
  await shot(page.locator('body'), '1-text-blocks');

  const copy = page.getByRole('button', { name: 'Note actions' });
  expect(await copyAs(page, copy, 'Plain text')).toMatch(
    /^Prose\n\nBetween the two\.\n\nFirst claim\.\n\nSecond claim\.\n\nLast of all\.\n$/,
  );
  await menu(blocks.last(), 'Delete text');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(blocks).toHaveCount(1);
});

test('a text is dragged above a claim, and a claim below it by touch', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedAuth(page);
  await newNote(page, 'Dragged', 'First claim.');
  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.keyboard.type('Second claim.');
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  await expect(page.locator('.guideline-editor__doc')).toBeFocused();
  await page.keyboard.type('Dragged text.');
  await page.keyboard.press('Escape');
  await saved(page);
  const body = page.locator('[data-claim], [data-text]');
  const order = () =>
    body.evaluateAll((all) =>
      all.map((el) => (el.querySelector('textarea')?.value ?? el.textContent).trim()),
    );
  await expect.poll(order).toEqual(['First claim.', 'Second claim.', 'Dragged text.']);
  let writes = 0;
  await page.route(noteWrites, (route) => {
    if (route.request().method() === 'PUT') writes += 1;
    return route.continue();
  });
  const line = page.locator('[data-drop-line]');
  const centre = async (locator) => {
    const { x, y, width, height } = await locator.boundingBox();
    return [x + width / 2, y + height / 2];
  };
  const handle = (n) => body.nth(n).locator('[data-drag]');
  const [, second] = await centre(body.nth(1));
  await page.mouse.move(...(await centre(handle(2))));
  await page.mouse.down();
  await page.mouse.move(40, second + 15, { steps: 4 });
  await page.mouse.move(40, second - 15, { steps: 4 });
  await expect(line).toHaveCount(1);
  await view(page, 'C1-dragging');
  // Escape drops nothing.
  await page.keyboard.press('Escape');
  await expect(line).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(order).toEqual(['First claim.', 'Second claim.', 'Dragged text.']);

  await page.mouse.move(...(await centre(handle(2))));
  await page.mouse.down();
  await page.mouse.move(40, second - 15, { steps: 4 });
  await page.mouse.up();
  await expect.poll(order).toEqual(['First claim.', 'Dragged text.', 'Second claim.']);
  await expect(line).toHaveCount(0);
  await saved(page);
  expect(writes).toBe(1);

  const touch = await page.context().newCDPSession(page);
  const [x, y] = await centre(handle(0));
  const [, last] = await centre(body.nth(2));
  const finger = (type, at) =>
    touch.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: at === null ? [] : [{ x, y: at }],
    });
  await finger('touchStart', y);
  await finger('touchMove', y + 40);
  await finger('touchMove', last + 20);
  await expect(line).toHaveCount(1);
  await finger('touchEnd', null);
  const dropped = ['Dragged text.', 'Second claim.', 'First claim.'];
  await expect.poll(order).toEqual(dropped);
  await saved(page);
  await page.reload();
  await expect.poll(order).toEqual(dropped);
});

test('a checked claim shows what was edited since, and not a count that moved', async ({
  page,
}) => {
  const own = await createNotesCorpus(client, `Grammar notes check ${Date.now()}`);
  const row = () => page.getByRole('row', { name: /Reviewed/ }).getByRole('cell');
  const list = () => page.getByRole('link', { name: 'Grammar notes' }).last();
  try {
    await seedAuth(page);
    await newNote(page, 'Reviewed', 'Negation is a prefix.', own);
    const claim = claimAt(page);
    await addSearch(page, claim, NEGATED);
    await addSearch(page, claim, PAST);
    await expect(count(page, 'q2')).toHaveText('3 words');
    const check = claim.getByRole('button', { name: 'Mark as checked' });
    const changes = claim.locator('[data-changed] li');
    await check.click();
    await expect(claim.locator('[data-checked]')).toContainText(/^Checked /);
    await claim.locator('[data-checked]').focus();
    await expect(page.getByRole('tooltip')).toHaveText('Claim and searches not edited since');
    await saved(page);
    await list().click();
    await expect(row()).toHaveText(['Reviewed', '1', '1', '0']);

    // The data behind a count.
    const raw = await client.documents.get(own.documents[0].id, true);
    const glosses = raw.textLayers[0].tokenLayers
      .flatMap((l) => l.spanLayers)
      .find((l) => l.name === 'Gloss').spans;
    await client.spans.update(glosses.find((s) => s.value === 'NEG').id, 'not');
    await page.reload();
    await expect(row()).toHaveText(['Reviewed', '1', '1', '0']);
    await page.getByRole('link', { name: 'Reviewed' }).click();
    await expect(count(page, 'q1')).toHaveText('2 words');
    await expect(claim.locator('[data-checked]')).toBeVisible();
    await expect(claim.locator('[data-changed]')).toHaveCount(0);

    // The claim's text, and a pattern.
    await page.getByLabel('Claim', { exact: true }).fill('Negation is always a prefix.');
    await search(page, 'q2').getByRole('button', { name: 'Edit' }).click();
    const editor = page.locator('[data-search-editor]');
    await editor.getByLabel('Pattern', { exact: true }).fill('m[gloss="PST"]');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(changes).toHaveText(['Claim edited', 'q2: pattern edited']);
    await saved(page);
    await page.reload();
    await expect(changes).toHaveText(['Claim edited', 'q2: pattern edited']);
    await list().click();
    await expect(row()).toHaveText(['Reviewed', '1', '0', '1']);
    await page.getByRole('link', { name: 'Reviewed' }).click();
    await check.click();
    await expect(claim.locator('[data-checked]')).toBeVisible();

    // What a search expects, a search added and one deleted.
    await search(page, 'q1').getByRole('button', { name: 'Edit' }).click();
    await editor.getByLabel('Expect no hits').check();
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(changes).toHaveText(['q1: “Expect no hits” edited']);
    await addSearch(page, claim, 'm[gloss="LOC"]');
    await search(page, 'q2').getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(changes).toHaveText(['q1: “Expect no hits” edited', 'q3: added', 'q2: deleted']);
    await check.click();
    await claim.getByRole('button', { name: 'Claim actions' }).click();
    await page.getByRole('menuitem', { name: 'Remove check' }).click();
    await expect(check).toBeVisible();
    await expect(claim.locator('[data-changed]')).toHaveCount(0);
  } finally {
    await client.projects.delete(own.projectId);
  }
});

const noteWrites = '**/users/*/data/**';
const refuseWrites = (page, status) =>
  page.route(noteWrites, (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status, contentType: 'application/json', body: '{"error":"no"}' })
      : route.continue(),
  );
const storedClaims = async (title) => {
  const notes = await client.userData.list('a@b.com', {
    prefix: `igt:grammar-note:${corpus.projectId}:`,
    includeValues: true,
  });
  return notes.find((n) => n.value.title === title)?.value.claims.map((c) => c.claim);
};
const asksToLeave = (page) =>
  page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

for (const [status, reason] of [
  [500, 'The server hit an unexpected error. Try again in a moment.'],
  [403, "You don't have permission to do that."],
  [401, 'Your sign-in is no longer valid.'],
]) {
  test(`a note refused with ${status} says it is not saved until it is`, async ({ page }) => {
    await seedAuth(page);
    const title = `Refused ${status}`;
    await newNote(page, title, 'Before');
    await saved(page);
    await refuseWrites(page, status);
    const claim = page.getByLabel('Claim', { exact: true });
    await claim.fill('Before and after');
    const problem = page.locator('[data-problem]');
    await expect(problem).toContainText(`Not saved${reason}`);
    // It goes on saying so, and asking, on another screen of the app too.
    await page.waitForTimeout(6000);
    await expect(problem).toBeVisible();
    await expect(claim).toHaveValue('Before and after');
    expect(await asksToLeave(page)).toBe(true);
    await page.getByRole('link', { name: 'Grammar notes' }).last().click();
    await expect(page.getByRole('row', { name: new RegExp(title) })).toContainText('Not saved');
    await page.getByRole('tab', { name: 'Documents' }).click();
    await expect(page.getByRole('row', { name: new RegExp(title) })).toHaveCount(0);
    expect(await asksToLeave(page)).toBe(true);
    await page.goBack();
    await page.getByRole('link', { name: title }).click();
    await expect(claim).toHaveValue('Before and after');
    await expect(problem).toBeVisible();
    expect(await storedClaims(title)).toEqual(['Before']);

    await page.unroute(noteWrites);
    await problem.getByRole('button', { name: 'Try again' }).click();
    await expect(problem).toHaveCount(0);
    await saved(page);
    expect(await storedClaims(title)).toEqual(['Before and after']);
  });
}

test('a refused note is saved with the next change', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Refused once', 'Before');
  await saved(page);
  await refuseWrites(page, 500);
  await page.getByLabel('Claim', { exact: true }).fill('Refused');
  await expect(page.locator('[data-problem]')).toBeVisible();
  await page.unroute(noteWrites);
  await page.getByLabel('Claim', { exact: true }).fill('Landed');
  await expect(page.locator('[data-problem]')).toHaveCount(0);
  await saved(page);
  expect(await storedClaims('Refused once')).toEqual(['Landed']);
});

test('a note open in two tabs is not written over by the older one', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Two tabs', 'First claim');
  await saved(page);
  const older = await page.context().newPage();
  await seedAuth(older);
  await older.goto(page.url());
  await expect(older.getByLabel('Claim', { exact: true })).toHaveValue('First claim');

  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.getByLabel('Claim', { exact: true }).last().fill('An hour of work');
  await saved(page);

  await older.getByLabel('Claim', { exact: true }).fill('Typed in the older tab');
  const problem = older.locator('[data-problem]');
  await expect(problem).toContainText(
    'This note was changed or deleted in another tab or browser. Reloading loses the changes made here.',
  );
  await older.getByLabel('Claim', { exact: true }).fill('Typed in the older tab, and more');
  await older.waitForTimeout(1500);
  await expect(problem).toBeVisible();
  await expect(older.getByLabel('Claim', { exact: true })).toHaveValue(
    'Typed in the older tab, and more',
  );
  expect(await asksToLeave(older)).toBe(true);
  expect(await storedClaims('Two tabs')).toEqual(['First claim', 'An hour of work']);

  await problem.getByRole('button', { name: 'Reload' }).click();
  await expect(problem).toHaveCount(0);
  await expect(older.getByLabel('Claim', { exact: true })).toHaveCount(2);
  await older.getByLabel('Claim', { exact: true }).last().fill('Now from the older tab');
  await saved(older);
  expect(await storedClaims('Two tabs')).toEqual(['First claim', 'Now from the older tab']);

  // The list reads the notes again, so the note opens as it is now.
  await page.goBack();
  await page.getByRole('link', { name: 'Two tabs' }).click();
  await expect(page.getByLabel('Claim', { exact: true }).last()).toHaveValue(
    'Now from the older tab',
  );

  // Deleted in one, it does not come back from the other.
  await page.reload();
  await deleteNote(page);
  await saved(page);
  await older.getByLabel('Title').fill('Two tabs again');
  await expect(problem).toBeVisible();
  await problem.getByRole('button', { name: 'Reload' }).click();
  await expect(older.getByText('Note not found.')).toBeVisible();
  expect(await storedClaims('Two tabs again')).toBeUndefined();
});

test('writing a search or an argument starts and ends on the keyboard', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Keys', 'A claim.');
  const claim = claimAt(page);
  const add = claim.getByRole('button', { name: 'Add search' });
  await add.click();
  await page.keyboard.type(PAST);
  await page.keyboard.press('Control+Enter');
  await expect(search(page, 'q1')).toBeVisible();
  await expect(add).toBeFocused();
  const pencil = search(page, 'q1').getByRole('button', { name: 'Edit' });
  await pencil.click();
  await expect(page.locator('[data-search-editor]')).toContainText('q1');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(pencil).toBeFocused();
  await claim.getByRole('button', { name: 'Add argument' }).click();
  await expect(page.locator('.guideline-editor__doc')).toBeFocused();
  await page.keyboard.type('*tol-me-a and <me> & {Q1}');
  await page.keyboard.press('Escape');
  await expect(claim.locator('.md-body')).toHaveText('*tol-me-a and <me> & 3');
  await expect(claim.getByRole('button', { name: 'Edit argument' })).toBeFocused();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  expect(await copyAs(page, page.getByRole('button', { name: 'Copy claim' }), 'Plain text')).toBe(
    'A claim.\n\n*tol-me-a and <me> & 3\n',
  );
});

test('the buttons of a search show on the row pointed at or reached by the keyboard', async ({
  page,
  browser,
}) => {
  await seedAuth(page);
  await newNote(page, 'Rows', 'The negative prefix is word-initial.');
  const claim = claimAt(page);
  await addSearch(page, claim, NEGATED);
  await addSearch(page, claim, PAST, { label: 'Past verbs' });
  await addSearch(page, claim, 'w[!`Part of Speech`]', { none: true });
  await expect(count(page, 'q3')).toHaveText('1 word, expected none');
  await addSearch(page, null, 'm[gloss="LOC"]');
  await expect(count(page, 'q4')).toHaveText('2 morphemes');
  const opacities = (of) =>
    of
      .locator('[data-row-actions]')
      .evaluateAll((all) => all.map((el) => getComputedStyle(el).opacity));
  const places = () =>
    page
      .locator('[data-search-row]')
      .evaluateAll((all) =>
        all.flatMap((row) =>
          [row, row.querySelector('[data-count]')].map((el) =>
            JSON.stringify(el.getBoundingClientRect()),
          ),
        ),
      );
  await page.getByLabel('Title').focus();
  await page.mouse.move(0, 0);
  await expect.poll(() => opacities(page)).toEqual(['0', '0', '0', '0']);
  await view(page, 'B1-rows-at-rest');
  const before = await places();

  await search(page, 'q2').getByText('Past verbs').hover();
  await expect.poll(() => opacities(page)).toEqual(['0', '1', '0', '0']);
  expect(await places()).toEqual(before);
  await view(page, 'B2-row-pointed-at');
  await search(page, 'q4').locator('[data-search-row]').hover();
  await expect.poll(() => opacities(page)).toEqual(['0', '0', '0', '1']);

  // From the count of the first row on, by Tab alone.
  await page.mouse.move(0, 0);
  await count(page, 'q1').focus();
  await expect.poll(() => opacities(page)).toEqual(['1', '0', '0', '0']);
  await page.keyboard.press('Tab');
  await expect(search(page, 'q1').getByRole('link', { name: 'Open in Search' })).toBeFocused();
  for (const name of ['Edit', 'Delete']) {
    await page.keyboard.press('Tab');
    await expect(search(page, 'q1').getByRole('button', { name })).toBeFocused();
  }
  expect(await places()).toEqual(before);
  await page.keyboard.press('Tab');
  await expect(count(page, 'q2')).toBeFocused();
  await expect.poll(() => opacities(page)).toEqual(['0', '1', '0', '0']);
  await saved(page);

  // Nothing hovers on a phone, so they always show there.
  const touch = await browser.newContext({ hasTouch: true, isMobile: true });
  try {
    const phone = await touch.newPage();
    await seedAuth(phone);
    await phone.goto(page.url());
    await expect(count(phone, 'q4')).toHaveText('2 morphemes');
    expect(await opacities(phone)).toEqual(['1', '1', '1', '1']);
  } finally {
    await touch.close();
  }
});

test('a new note has only its title and what adds a claim or a text', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Bare');
  await expect(page.locator('[data-empty]').getByRole('button')).toHaveText([
    'Add claim',
    'Add text',
  ]);
  await expect(loose(page)).toHaveCount(0);
  await expect(page.locator('[data-files]')).toHaveCount(0);
  await view(page, 'A1-new-note');
  const more = page.getByRole('button', { name: 'Note actions' });
  await more.click();
  await expect(page.getByRole('menuitem', { name: 'Plain text' })).toBeDisabled();
  await expect(page.getByRole('menu')).toHaveCSS('opacity', '1');
  await view(page, 'A2-note-menu');
  await page.keyboard.press('Escape');

  // The box comes with the search being written, and goes with it.
  await noteMenu(page, 'Add search outside claims');
  await expect(loose(page).getByLabel('Pattern', { exact: true })).toBeFocused();
  await loose(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(loose(page)).toHaveCount(0);
  await expect(more).toBeFocused();
  await addSearch(page, null, PAST);
  await expect(count(page, 'q1')).toHaveText('3 words');
  await view(page, 'A3-search-outside-claims');
  await search(page, 'q1').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(loose(page)).toHaveCount(0);
  await saved(page);
});

test('a file is kept with its note, and goes with it', async ({ page }) => {
  const parts = async () =>
    (
      await client.userData.list('a@b.com', {
        prefix: `igt:grammar-note:${corpus.projectId}:file:`,
        includeValues: true,
      })
    ).map((e) => e.value);
  await seedAuth(page);
  await newNote(page, 'Reading', 'A claim.');
  const files = page.locator('[data-files]');
  await expect(files).toHaveCount(0);
  const choosing = page.waitForEvent('filechooser');
  await noteMenu(page, 'Add file');
  await (
    await choosing
  ).setFiles([
    { name: 'questionnaire.txt', mimeType: 'text/plain', buffer: QUESTIONS },
    { name: 'recording.wav', mimeType: 'audio/wav', buffer: Buffer.from('x') },
    { name: 'style.md', mimeType: 'text/markdown', buffer: Buffer.from('# Glosses') },
  ]);
  await expect(
    page.getByText(/recording\.wav is not a kind of file that can be read/).first(),
  ).toBeVisible();
  await expect(files.getByRole('listitem')).toHaveText([
    'questionnaire.txt11 bytes',
    'style.md9 bytes',
  ]);
  await saved(page);
  expect((await parts()).sort()).toEqual(['# Glosses', 'Who came?\r\n']);
  await page.reload();
  await expect(files.getByRole('listitem')).toHaveCount(2);
  const downloading = page.waitForEvent('download');
  await files.getByRole('button', { name: 'Download questionnaire.txt' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('questionnaire.txt');
  expect(readFileSync(await download.path())).toEqual(QUESTIONS);

  // The note's files are private, until one is kept in the project.
  const project = () => client.files.list(corpus.projectId);
  expect(await project()).toEqual([]);
  // One the project has no room for is refused, and kept once there is room.
  await client.projects.setFilesLimit(corpus.projectId, 5);
  await files.getByRole('button', { name: 'Actions for questionnaire.txt' }).click();
  await page.getByRole('menuitem', { name: 'Keep in project files' }).click();
  await expect(
    page.getByText("questionnaire.txt: Over the project's file limit (0 MB of 5 bytes used)."),
  ).toBeVisible();
  expect(await project()).toEqual([]);
  await client.projects.setFilesLimit(corpus.projectId, null);
  await files.getByRole('button', { name: 'Actions for questionnaire.txt' }).click();
  await page.getByRole('menuitem', { name: 'Keep in project files' }).click();
  const toast = page.locator('[data-sonner-toast]', { hasText: 'Kept questionnaire.txt' });
  await expect(toast.getByRole('link', { name: 'project files' })).toHaveAttribute(
    'href',
    `#/projects/${corpus.projectId}?tab=files`,
  );
  const [kept] = await project();
  expect(kept.name).toBe('questionnaire.txt');
  const bytes = await (await client.files.download(kept.id)).arrayBuffer();
  expect(Buffer.from(bytes)).toEqual(QUESTIONS);
  await client.files.delete(kept.id);
  await expect(files.getByRole('listitem')).toHaveCount(2);

  await files.getByRole('button', { name: 'Remove questionnaire.txt' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(files.getByRole('listitem')).toHaveCount(1);
  await expect.poll(parts).toEqual(['# Glosses']);
  await files.getByRole('button', { name: 'Remove style.md' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(files).toHaveCount(0);
  const again = page.waitForEvent('filechooser');
  await noteMenu(page, 'Add file');
  await (
    await again
  ).setFiles([{ name: 'style.md', mimeType: 'text/markdown', buffer: Buffer.from('# Glosses') }]);
  await expect(files).toBeInViewport();
  await expect.poll(parts).toEqual(['# Glosses']);

  await deleteNote(page);
  await expect.poll(parts).toEqual([]);
});

test('a reader keeps notes too, and nobody sees another person’s', async ({ page }) => {
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page);
  await newNote(page, 'Of the maintainer');
  await saved(page);
  const url = page.url();
  const context = await page.context().browser().newContext();
  try {
    const theirs = await context.newPage();
    await seedAuth(theirs, { token, userId: READER.email, isAdmin: false });
    await theirs.goto(tab());
    await expect(theirs.getByText('No grammar notes yet.')).toBeVisible();
    await theirs.goto(url);
    await theirs.reload();
    await expect(theirs.getByText('Note not found.')).toBeVisible();
    await newNote(theirs, 'Of the reader', 'A claim.');
    await addSearch(theirs, claimAt(theirs), NEGATED);
    await expect(count(theirs, 'q1')).toHaveText('3 words');
    await saved(theirs);
    await theirs.reload();
    await expect(theirs.getByLabel('Title')).toHaveValue('Of the reader');
  } finally {
    await context.close();
  }
  await page.goto(tab());
  await expect(page.getByRole('link', { name: 'Of the maintainer' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Of the reader' })).toHaveCount(0);
});

test('a note is deleted', async ({ page }) => {
  await seedAuth(page);
  await newNote(page, 'Short-lived');
  await saved(page);
  await deleteNote(page);
  await expect(page.getByRole('button', { name: 'New note' })).toBeVisible();
  await saved(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'New note' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Short-lived' })).toHaveCount(0);
});

test('a right-to-left project shows its sentences from the right', async ({ page }) => {
  const own = await createNotesCorpus(client, `Grammar notes rtl ${Date.now()}`, [
    {
      name: 'نص',
      sentences: [['He wrote the book.', 'كتب', 'wrote', 'v', 'ال-كتاب', 'DEF-book', 'n']],
    },
  ]);
  try {
    await seedAuth(page);
    await newNote(page, 'Definite', 'The article is a prefix.', own);
    await addSearch(page, claimAt(page), 'w{ ^ m[gloss="DEF"] }');
    await expect(count(page, 'q1')).toHaveText('1 word');
    await pinFirst(page, 'q1');
    const line = examples(page).locator('[dir="rtl"]');
    await expect(line).toBeVisible();
    const [verb, noun] = await line
      .locator('[data-word]')
      .evaluateAll((words) => words.map((w) => w.getBoundingClientRect().x));
    expect(verb).toBeGreaterThan(noun);

    await claimAt(page).getByRole('button', { name: 'Add argument' }).click();
    await expect(page.locator('.guideline-editor__doc')).toBeFocused();
    await page.keyboard.type('The article is ');
    await examples(page).getByRole('button', { name: 'Link in text' }).click();
    await page.getByRole('menuitem', { name: 'ال DEF', exact: true }).click();
    await expect(page.locator('.guideline-editor__doc')).toContainText('DEF');
    await page.keyboard.type(' before its noun.');
    await page.keyboard.press('Escape');
    const chip = page.locator('[data-part="r1"]');
    await expect(chip).toHaveText('ال ‘DEF’');
    const [form, gloss] = await chip
      .locator('bdi')
      .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().x));
    expect(form).toBeLessThan(gloss);
    await chip.hover();
    await expect(page.locator('[data-link-card] [dir="rtl"]')).toBeVisible();
    await shot(page.locator('body'), '6-right-to-left');
  } finally {
    await client.projects.delete(own.projectId);
  }
});
