import { test, expect, seedAuth, readToken, signInAdmin, CORE } from './fixtures.js';
import PlaidClient from '@larc-iu/plaid-client';
import { makeClient, resolveLayers } from './fixtureProject.js';
import { createSmallProject, EXAMPLE } from './smallProject.js';

// Bulk Edit's "Replace in a field" on the screen: a pattern finds the values,
// one item of it is changed, and the preview, the toast and History say what
// was written. What a pattern matches is bulk-pattern.spec.js. Each test has a
// project of its own, since each writes.

let client;
let small;

test.beforeEach(async ({ page }) => {
  client = makeClient();
  small = await createSmallProject(client, 'bulk screen', EXAMPLE);
  await seedAuth(page);
});
test.afterEach(async () => {
  if (small) await client.projects.delete(small.projectId);
});

const open = (page, pattern = '', more = {}) =>
  page.goto(
    `/#/projects/${small.projectId}?${new URLSearchParams({ tab: 'bulk', op: 'field', q: pattern, ...more })}`,
  );
const box = (page) => page.getByLabel('Pattern', { exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const pick = async (page, select, option) => {
  await page.getByRole('combobox', { name: select, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
};
const apply = async (page, changes) => {
  await button(page, `Apply ${changes}`).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply', exact: true }).click();
};
const ticks = (page) => page.getByRole('checkbox', { name: /^Word / });

test('one of two named items is set, over a value and where there was none', async ({ page }) => {
  await open(page, 'w[pos="v"]{ m[pos]@verb m[]@suffix }');
  // Neither is presumed, and nothing runs before one is chosen.
  await button(page, 'Set the whole value').click();
  await page.getByLabel('New value').fill('SFX');
  await expect(button(page, 'Preview')).toBeDisabled();
  await pick(page, 'Item to change', '@suffix (morpheme)');
  await pick(page, 'Field', 'Gloss (morpheme)');
  await box(page).press('Control+Enter');
  await expect(page.getByText('3 matches in 1 document, 3 selected')).toBeVisible();
  // One is left out.
  await ticks(page).nth(1).uncheck();
  await apply(page, '2 changes');
  await expect(page.getByText('2 values set in Gloss.')).toBeVisible();
  const before = 'walk.PERF PERF dog -ADV go -ADV dog _ PERF dog and go _'.split(' ');
  before[1] = 'SFX';
  before[12] = 'SFX';
  expect(await small.read('gloss')).toEqual(before.map((v) => (v === '_' ? '' : v)));

  await page.goto(`/#/projects/${small.projectId}/documents/${small.documentId}?tab=analyze`);
  await button(page, 'History').click();
  await expect(
    page
      .getByRole('region', { name: 'History' })
      .locator('[data-history-item^="u:"]', { hasText: 'Set Gloss to “SFX”' }),
  ).toHaveCount(1, { timeout: 15_000 });
});

test('the simple form writes the pattern and the change, and Search hands its pattern over', async ({
  page,
}) => {
  await open(page);
  await page.getByPlaceholder('Text to find').fill('perf');
  await page.getByRole('combobox').nth(1).click();
  await page.getByRole('option', { name: 'Gloss (morpheme)', exact: true }).click();
  await button(page, 'Write pattern').click();
  await expect(box(page)).toHaveValue('m[Gloss=/perf/i]');
  await expect(page.getByLabel('Find', { exact: true })).toHaveValue('perf');
  await page.getByLabel('Replace with').fill('PFV');
  await button(page, 'Preview').click();
  await expect(page.getByText('3 matches in 1 document, 3 selected')).toBeVisible();
  await apply(page, '3 changes');
  await expect(page.getByText('3 values replaced in Gloss.')).toBeVisible();
  expect((await small.read('gloss')).filter((v) => v.includes('PFV'))).toHaveLength(3);

  // A pattern run in Search is there in Bulk Edit.
  await page.goto(
    `/#/projects/${small.projectId}?${new URLSearchParams({ tab: 'search', q: 'w[form=/^(ne|ko)$/ & pos="v"]' })}`,
  );
  await expect(page.getByText('1 hit in 1 sentence in 1 document')).toBeVisible();
  await button(page, 'More').click();
  await page.getByRole('menuitem', { name: 'Bulk Edit' }).click();
  await page.getByRole('tab', { name: 'Replace in a field' }).click();
  await expect(box(page)).toHaveValue('w[form=/^(ne|ko)$/ & pos="v"]');
  await pick(page, 'Field', 'pos (word)');
  await button(page, 'Clear the value').click();
  await button(page, 'Preview').click();
  await expect(page.getByText('Clears the value.')).toHaveCount(1);
  await apply(page, '1 change');
  await expect(page.getByText('1 value cleared in pos.')).toBeVisible();
  expect(await small.read('wpos')).toEqual(['v', 'n', 'v', 'n', 'n', '', 'n', 'v']);
});

// The next morpheme of the word, or the first of the next word, or either.
for (const [what, pattern] of [
  ['the same word', 'w{ m[Gloss="dog"] m[]@a }'],
  ['the next word', 'w{ m[Gloss="dog"] $ } w{ ^ m[]@a }'],
  ['the same word or the next', 'm[Gloss="dog"] m[]@a'],
]) {
  test(`a morpheme after another in ${what} is the one changed`, async ({ page }) => {
    const { words, morphemes } = small;
    const wordOf = (m) => words.find((x) => x.begin === m.begin);
    // Read off EXAMPLE by hand: the morpheme after a dog, by where it is.
    const inSentence = (a, b) =>
      EXAMPLE.flatMap((sentence, i) => sentence.map(() => i))[words.indexOf(wordOf(a))] ===
      EXAMPLE.flatMap((sentence, i) => sentence.map(() => i))[words.indexOf(wordOf(b))];
    const changed = morphemes.map((m, i) => {
      const last = morphemes[i - 1];
      if (last?.gloss !== 'dog' || !inSentence(last, m)) return false;
      return what.includes(wordOf(last) === wordOf(m) ? 'same' : 'next');
    });
    expect(changed).toContain(true);
    const before = await small.read('gloss');
    await open(page, pattern);
    await pick(page, 'Field', 'Gloss (morpheme)');
    await button(page, 'Set the whole value').click();
    await page.getByLabel('New value').fill('X');
    await button(page, 'Preview').click();
    const count = changed.filter(Boolean).length;
    await apply(page, count === 1 ? '1 change' : `${count} changes`);
    await expect(page.getByText(/values? set in Gloss\./)).toBeVisible();
    expect(await small.read('gloss')).toEqual(before.map((v, i) => (changed[i] ? 'X' : v)));
  });
}

test('a value written by a change is listed for the next pattern', async ({ page }) => {
  await open(page);
  const listed = async () => {
    await box(page).fill('');
    await box(page).pressSequentially('m[Gloss="P');
    await expect(page.getByRole('option').first()).toBeVisible();
    return (await page.getByRole('option').allTextContents()).join(' ');
  };
  expect(await listed()).not.toContain('PFV');
  await page.keyboard.press('Escape');
  await box(page).fill('m[Gloss="PERF"]');
  await pick(page, 'Field', 'Gloss (morpheme)');
  await page.getByLabel('Find', { exact: true }).fill('PERF');
  await page.getByLabel('Replace with').fill('PFV');
  await button(page, 'Preview').click();
  await apply(page, '2 changes');
  await expect(page.getByText('2 values replaced in Gloss.')).toBeVisible();
  expect(await listed()).toContain('PFV');
});

test('a space in a value is found by the simple form and replaced', async ({ page }) => {
  await client.spans.update(await small.spanOn('gloss', small.morphemes[4]), 'go away');
  await open(page);
  await page.getByPlaceholder('Text to find').fill(' ');
  await page.getByRole('combobox').nth(1).click();
  await page.getByRole('option', { name: 'Gloss (morpheme)', exact: true }).click();
  await button(page, 'Write pattern').click();
  await page.getByLabel('Replace with').fill('.');
  await button(page, 'Preview').click();
  await apply(page, '1 change');
  await expect(page.getByText('1 value replaced in Gloss.')).toBeVisible();
  const got = await small.read('gloss');
  expect(got[4]).toBe('go.away');
  expect(got.filter((v) => v === 'go')).toHaveLength(1);
});

test('a pattern with no name offers its items, and an error shows its place', async ({ page }) => {
  await open(page, 'm[pos="v"] m[form="bə"]');
  await expect(page.getByText('Name the item to change:')).toBeVisible();
  await button(page, 'm[form="bə"]@a').click();
  await expect(box(page)).toHaveValue('m[pos="v"] m[form="bə"]@a');
  await box(page).fill('m[pos="v" m[]@a');
  await button(page, 'Preview').click();
  await expect(page.getByRole('alert')).toContainText('Error in the pattern (line 1');
});

test('a closed tagset refuses the value in the preview, and nothing can be applied', async ({
  page,
}) => {
  await client.projects.setConfig(small.projectId, 'igt', 'tagsets', {
    Glosses: { mode: 'closed', delimiters: '', values: [{ value: 'dog' }, { value: 'go' }] },
  });
  await client.spanLayers.setConfig(small.fields.gloss, 'igt', 'tagset', 'Glosses');
  await open(page, 'm[form="ka"]');
  await pick(page, 'Field', 'Gloss (morpheme)');
  await button(page, 'Set the whole value').click();
  await page.getByLabel('New value').fill('went');
  await button(page, 'Preview').click();
  await expect(page.getByText('"went" is not in the Glosses tagset')).toHaveCount(2);
  await expect(ticks(page).first()).toBeDisabled();
  await expect(button(page, 'Apply 0 changes')).toBeDisabled();
  await page.getByLabel('New value').fill('dog');
  await button(page, 'Preview').click();
  await apply(page, '2 changes');
  await expect(page.getByText('2 values set in Gloss.')).toBeVisible();
});

test('a mixed tagset refuses on a suffix a gloss it takes on a stem', async ({ page }) => {
  await client.projects.setConfig(small.projectId, 'igt', 'tagsets', {
    Glosses: { mode: 'mixed', delimiters: '.', values: [{ value: 'PERF' }] },
  });
  await client.spanLayers.setConfig(small.fields.gloss, 'igt', 'tagset', 'Glosses');
  await client.tokens.patchMetadata(small.morphemes[1].id, [
    { op: 'set', path: ['morphType'], value: 'suffix' },
  ]);
  await open(page, 'w[form="walked"]{ m[]@a }');
  await pick(page, 'Field', 'Gloss (morpheme)');
  await button(page, 'Set the whole value').click();
  const set = async (value) => {
    await page.getByLabel('New value').fill(value);
    await button(page, 'Preview').click();
  };
  // A tag that is not listed is refused on both, and a word is taken on both.
  await set('PST');
  await expect(page.getByText('"PST" is not in the Glosses tagset')).toHaveCount(2);
  await expect(button(page, 'Apply 0 changes')).toBeDisabled();
  await set('went');
  await expect(button(page, 'Apply 2 changes')).toBeEnabled();
  await expect(page.getByText('is not in the Glosses tagset')).toHaveCount(0);
  // An abbreviation beside a tag could name the stem, and never the suffix.
  await set('def.PERF');
  await expect(button(page, 'Apply 1 change')).toBeVisible();
  await expect(page.getByText('"def" is not in the Glosses tagset')).toHaveCount(1);
  await expect(ticks(page).nth(0)).toBeChecked();
  await expect(ticks(page).nth(1)).toBeDisabled();
  await apply(page, '1 change');
  await expect(page.getByText('1 value set in Gloss.')).toBeVisible();
  expect((await small.read('gloss')).slice(0, 2)).toEqual(['def.PERF', 'PERF']);
});

test('over 100,000 matches are refused, and nothing can be applied', async ({ page }) => {
  test.setTimeout(300_000);
  const n = 100_001;
  const { sentenceLayerId, wordLayerId, textLayerId } = resolveLayers(small.project);
  const { id } = await client.documents.create(small.projectId, 'Long');
  const text = await client.texts.create(textLayerId, id, 'a '.repeat(n));
  await client.tokens.bulkCreate([
    { tokenLayerId: sentenceLayerId, text: text.id, begin: 0, end: 2 * n },
  ]);
  const words = Array.from({ length: n }, (_, i) => ({
    tokenLayerId: wordLayerId,
    text: text.id,
    begin: 2 * i,
    end: 2 * i + 1,
  }));
  for (let i = 0; i < n; i += 10_000) await client.tokens.bulkCreate(words.slice(i, i + 10_000));
  await open(page, 'w[]');
  await pick(page, 'Field', 'pos (word)');
  await button(page, 'Set the whole value').click();
  await page.getByLabel('New value').fill('n');
  await button(page, 'Preview').click();
  await expect(page.getByText('Over 100,000 matches. Narrow the pattern.')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  await expect(ticks(page)).toHaveCount(0);
});

test('a match changed after the preview is left alone, and counted', async ({ page }) => {
  await open(page, 'w[pos="n"]{ m[form="ne"]@a }');
  await pick(page, 'Field', 'Gloss (morpheme)');
  await button(page, 'Set the whole value').click();
  await page.getByLabel('New value').fill('hound');
  await button(page, 'Preview').click();
  await expect(page.getByText('2 matches in 1 document, 2 selected')).toBeVisible();
  // Another person calls the second sentence's noun a verb.
  await client.spans.update(await small.spanOn('wpos', small.words[3]), 'v');
  await apply(page, '2 changes');
  await expect(
    page.getByText('1 value set in Gloss. Skipped 1 value changed since the preview.'),
  ).toBeVisible();
  const got = await small.read('gloss');
  expect([got[2], got[6]]).toEqual(['hound', 'dog']);
});

for (const [what, edit, changes, done, read] of [
  [
    'pattern',
    (page) => box(page).fill('m[form="ka"]'),
    '2 changes',
    '2 values set in Gloss.',
    { dog: 3, hound: 2, go: 0 },
  ],
  [
    'action',
    (page) => button(page, 'Clear the value').click(),
    '3 changes',
    '3 values cleared in Gloss.',
    { dog: 0, hound: 0, go: 2 },
  ],
  [
    'value',
    (page) => page.getByLabel('New value').fill('wolf'),
    '3 changes',
    '3 values set in Gloss.',
    { dog: 0, hound: 0, wolf: 3, go: 2 },
  ],
])
  test(`a preview is gone once the ${what} is edited, and Apply writes the next one`, async ({
    page,
  }) => {
    await open(page, 'm[Gloss="dog"]');
    await pick(page, 'Field', 'Gloss (morpheme)');
    await button(page, 'Set the whole value').click();
    await page.getByLabel('New value').fill('hound');
    await button(page, 'Preview').click();
    await expect(button(page, 'Apply 3 changes')).toBeVisible();
    await edit(page);
    await expect(page.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
    await expect(ticks(page)).toHaveCount(0);
    await expect(
      page.getByText('The form changed after the preview. Preview again.'),
    ).toBeInViewport();
    const before = await small.read('gloss');
    await button(page, 'Preview').click();
    await apply(page, changes);
    await expect(page.getByText(done)).toBeVisible();
    const after = await small.read('gloss');
    expect(before.filter((v) => v === 'dog')).toHaveLength(3);
    for (const [value, n] of Object.entries(read))
      expect(
        after.filter((v) => v === value),
        value,
      ).toHaveLength(n);
  });

for (const [what, pattern, skipped] of [
  ['a value', 'w[Doomed="y"]', 'Skipped 1 value changed since the preview.'],
  ['a new value', 'w[!Doomed]', 'Skipped 7 values changed since the preview.'],
])
  test(`${what} of a field deleted under a preview is skipped, and counted`, async ({ page }) => {
    const { wordLayerId } = resolveLayers(await client.projects.get(small.projectId));
    const { id } = await client.spanLayers.create(wordLayerId, 'Doomed');
    await client.spanLayers.setConfig(id, 'igt', 'scope', 'Word');
    await client.spans.create(id, [small.words[0].id], 'y');
    await open(page, pattern);
    await pick(page, 'Field', 'Doomed (word)');
    await button(page, 'Set the whole value').click();
    await page.getByLabel('New value').fill('x');
    await button(page, 'Preview').click();
    await expect(page.getByRole('button', { name: /^Apply/ })).toBeVisible();
    await client.spanLayers.delete(id);
    await page.getByRole('button', { name: /^Apply/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText(skipped)).toBeVisible();
  });

test('a reader has no Bulk Edit, by the tabs or by address', async ({ page }) => {
  const email = `bulk-screen-reader-${Date.now()}@x.com`;
  await (await signInAdmin(CORE)).users.create(email, 'reader-pass-1', false);
  await client.projects.addReader(small.projectId, email);
  const { token } = await PlaidClient.login(CORE, email, 'reader-pass-1');
  await seedAuth(page, { token, userId: email, displayName: email, isAdmin: false });
  await open(page, 'm[]');
  await expect(
    page
      .getByRole('link', { name: 'Search' })
      .or(page.getByRole('tab', { name: 'Search' }))
      .first(),
  ).toBeVisible();
  await expect(page.getByText('Bulk Edit')).toHaveCount(0);
  await expect(page.getByText('Replace in a field')).toHaveCount(0);
  expect(readToken().token).not.toBe(token);
});
