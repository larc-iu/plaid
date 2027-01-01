import { test, expect, seedAuth, collectClientErrors, openAnalyzeTab } from './fixtures.js';
import { createScratchProject, getFixture, makeClient, roleOf } from './fixtureProject.js';

// Exercises the morpheme structural keyboard ops in the island as a clean
// round-trip: split a morpheme with '-' (caret mid-string) then merge it back
// with Backspace-at-start. Net-neutral on the fixture. Validates the H1-H4
// mutation-safety fix + that multi-op batches work (non-strict client).

// Retyping the first morpheme's form, as the tests below do to put it back,
// writes metadata.form, which a seeded morpheme does not have: the form of an
// unsplit morpheme is the text under it. So the first word's morphemes are put
// back as seeded, with no metadata, after each test (FLK3-8).
test.afterEach(async () => {
  const { documentId } = await getFixture();
  const client = makeClient();
  const raw = await client.documents.get(documentId, true);
  const layers = raw.textLayers[0].tokenLayers;
  const layer = (role) => layers.find((l) => roleOf(l) === role);
  const [word] = [...layer('word').tokens].sort((a, b) => a.begin - b.begin);
  for (const m of layer('morpheme').tokens) {
    const inWord = m.begin >= word.begin && m.end <= word.end;
    if (!inWord || !Object.keys(m.metadata || {}).length) continue;
    // A write the page still had in flight can delete the morpheme between the
    // read above and this call. One that is gone has nothing left to put back.
    await client.tokens.deleteMetadata(m.id).catch((e) => {
      if (e.status !== 404) throw e;
    });
  }
});

test('split a morpheme with "-" then merge it back', async ({ page }) => {
  const { projectId, documentId } = await getFixture();
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, documentId);

  const first = page.locator('.igt-morph-field[data-prec="1"]').first();
  const word = await first.getAttribute('data-word');
  const realSel = `.igt-morph-field[data-word="${word}"][data-prec]`;
  const origForm = await first.inputValue();
  const before = await page.locator(realSel).count();

  // Type "ab", move the caret between a and b, split with '-' -> "a" | "b".
  await first.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('ab');
  await page.keyboard.press('ArrowLeft'); // caret now between a and b
  await page.keyboard.press('-');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before + 1);

  // The new morpheme (prec 2, form "b") is focused with caret at start; Backspace
  // merges it back into the previous morpheme.
  await page.keyboard.press('Backspace');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before);
  await expect(page.locator(`${realSel}`).first()).toHaveValue('ab');

  // Restore the original form so the fixture stays clean for other specs, and
  // CHECK the restore: this spec shares the fixture project, so a restore that
  // silently failed would leave "ab" in it for every spec that runs after.
  const firstAgain = page.locator('.igt-morph-field[data-prec="1"]').first();
  await firstAgain.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(origForm);
  await firstAgain.press('Enter');
  await page.waitForLoadState('networkidle');
  // The SERVER, not the input this test just typed into: that box holds the
  // restored text whether or not the write landed, so asserting on it was a
  // check that could not fail. This spec shares the fixture project, and a
  // silent failure here leaves "ab" in it for every spec that runs after.
  await expect
    .poll(async () => JSON.stringify(await makeClient().documents.get(documentId, true)), {
      timeout: 8000,
    })
    .not.toContain('"form":"ab"');

  console.log('--- failed requests ---');
  for (const f of diag.failures) console.log(JSON.stringify(f));
  console.log('--- console errors ---');
  for (const e of diag.errors) console.log(JSON.stringify(e));
  expect.soft(diag.failures, 'no API failures during structural ops').toEqual([]);
});

// The mark between two morphemes: a click on it puts the caret where Backspace
// merges, and Delete at the end of the first merges as well. The same holds
// where the text reads right to left.
for (const [name, typed, left] of [
  ['left to right', 'ab', 'a'],
  ['right to left', 'قر', 'ق'],
]) {
  test(`a click on the mark and Backspace, or Delete before it, make one morpheme: ${name}`, async ({
    page,
  }) => {
    const { projectId, documentId } = await getFixture();
    const diag = collectClientErrors(page);
    await seedAuth(page);
    await openAnalyzeTab(page, projectId, documentId);

    const first = page.locator('.igt-morph-field[data-prec="1"]').first();
    const word = await first.getAttribute('data-word');
    const cells = page.locator(`.igt-morph-field[data-word="${word}"][data-prec]`);
    const origForm = await first.inputValue();
    await expect(cells).toHaveCount(1);
    const mark = first
      .locator('xpath=ancestor::div[contains(@class,"igt-morphemes")]')
      .locator('.igt-morph-joiner');
    const caretAt = (i) => cells.nth(i).evaluate((el) => [el.selectionStart, el.selectionEnd]);

    await first.click();
    await page.keyboard.press('Control+a');
    for (const joiner of ['=', '-']) {
      await page.keyboard.type(typed[0]);
      await page.keyboard.press(joiner);
      await expect(cells).toHaveCount(2);
      await page.keyboard.type(typed[1]);
      await expect(cells.nth(0)).toHaveValue(left);

      // The mark has no width of its own: press where it is drawn.
      await first.click();
      const box = await mark.boundingBox();
      await page.mouse.click(box.x, box.y + box.height / 2);
      await expect(cells.nth(1)).toBeFocused();
      expect(await caretAt(1)).toEqual([0, 0]);
      if (joiner === '=') {
        await page.keyboard.press('Backspace');
      } else {
        await first.click();
        await page.keyboard.press('End');
        await page.keyboard.press('Delete');
      }
      await expect(cells).toHaveCount(1);
      await expect(first).toHaveValue(typed);
      await expect(first).toBeFocused();
      expect(await caretAt(0)).toEqual([1, 1]);
      await page.keyboard.press('Control+a');
    }

    await page.keyboard.type(origForm);
    await first.press('Enter');
    await page.waitForLoadState('networkidle');
    await expect
      .poll(async () => JSON.stringify(await makeClient().documents.get(documentId, true)), {
        timeout: 8000,
      })
      .not.toContain(`"form":"${typed}"`);
    expect.soft(diag.failures, 'no API failures while merging').toEqual([]);
  });
}

// "=" splits at a clitic boundary and types the outer piece: splitting a
// single-morpheme word at the right edge makes the new piece an enclitic, so
// the joint between the two renders as "=". Merged back afterwards (net-neutral).
test('split a morpheme with "=" types an enclitic, then merge it back', async ({ page }) => {
  const { projectId, documentId } = await getFixture();
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, documentId);

  const first = page.locator('.igt-morph-field[data-prec="1"]').first();
  const word = await first.getAttribute('data-word');
  const realSel = `.igt-morph-field[data-word="${word}"][data-prec]`;
  const joinerSel = `.igt-morph-field[data-word="${word}"]`;
  const origForm = await first.inputValue();
  const before = await page.locator(realSel).count();

  await first.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('ab');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('=');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before + 1);
  // The joint between the pieces renders "=" because the new piece is an enclitic.
  const col = page
    .locator(joinerSel)
    .first()
    .locator('xpath=ancestor::div[contains(@class,"igt-morphemes")]');
  await expect(col.locator('.igt-morph-joiner').first()).toHaveText('=');

  // Merge back and restore the original form.
  await page.keyboard.press('Backspace');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before);
  await expect(page.locator(realSel).first()).toHaveValue('ab');
  const firstAgain = page.locator('.igt-morph-field[data-prec="1"]').first();
  await firstAgain.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(origForm);
  await firstAgain.press('Enter');
  await page.waitForLoadState('networkidle');
  // See the note in the first test: the input is not evidence.
  await expect
    .poll(async () => JSON.stringify(await makeClient().documents.get(documentId, true)), {
      timeout: 8000,
    })
    .not.toContain('"form":"ab"');

  expect.soft(diag.failures, 'no API failures during "=" split').toEqual([]);
});

// R47: "=" types by the word as it stands after every change, not as it stood
// when "=" was typed. a=bc makes bc the enclitic of a two-piece word, and
// splitting bc as b-c then makes a the proclitic and leaves b untyped, as
// typing a=b-c at once does. Merging both back takes the types "=" set away.
// R49: the "=" sits on the clitic's side.
test('"=" is read again over the word when it is split and merged (R47)', async ({ page }) => {
  const { projectId, documentId } = await getFixture();
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openAnalyzeTab(page, projectId, documentId);

  const first = page.locator('.igt-morph-field[data-prec="1"]').first();
  const word = await first.getAttribute('data-word');
  const realSel = `.igt-morph-field[data-word="${word}"][data-prec]`;
  const origForm = await first.inputValue();
  const before = await page.locator(realSel).count();
  const chain = first.locator('xpath=ancestor::div[contains(@class,"igt-morphemes")]');
  // The word's morphemes as the server holds them: form, type, and the record
  // that "=" set the type.
  const stored = async () => {
    const raw = await makeClient().documents.get(documentId, true);
    const layers = raw.textLayers[0].tokenLayers;
    const role = (r) => layers.find((l) => l.config?.plaid?.role === r);
    const w = role('word').tokens.find((t) => t.id === word);
    return role('morpheme')
      .tokens.filter((t) => t.begin === w.begin && t.end === w.end)
      .sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0))
      .map((t) => [
        t.metadata?.form ?? null,
        t.metadata?.morphType ?? null,
        t.metadata?.morphTypeFromEquals ?? null,
      ]);
  };

  await first.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('abc');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('=');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before + 1);
  await expect(chain.locator('.igt-morph-joiner').first()).toHaveClass(/igt-morph-joiner--right/);
  // The caret is at the start of "bc": split it after b with "-".
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('-');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before + 2);
  await expect(chain.locator('.igt-morph-joiner').first()).toHaveClass(/igt-morph-joiner--left/);
  await expect(chain.locator('.igt-morph-joiner').nth(1)).toHaveText('-');
  await page.waitForLoadState('networkidle');
  await expect.poll(stored, { timeout: 8000 }).toEqual([
    ['a', 'proclitic', 'proclitic'],
    ['b', null, null],
    ['c', null, null],
  ]);

  // Merge c into b, then b into a: the "=" boundary goes, and so does a's type.
  await page.keyboard.press('Backspace');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before + 1);
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => page.locator(realSel).count(), { timeout: 5000 }).toBe(before);
  await page.waitForLoadState('networkidle');
  await expect.poll(stored, { timeout: 8000 }).toEqual([['abc', null, null]]);

  const firstAgain = page.locator('.igt-morph-field[data-prec="1"]').first();
  await firstAgain.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(origForm);
  await firstAgain.press('Enter');
  await page.waitForLoadState('networkidle');
  await expect
    .poll(async () => JSON.stringify(await makeClient().documents.get(documentId, true)), {
      timeout: 8000,
    })
    .not.toContain('"form":"abc"');

  expect.soft(diag.failures, 'no API failures during the "=" round trip').toEqual([]);
});

// The link popover's two rows that change a word's morphemes, in a project of
// their own with the lexicon they are about: one entry `ruk`, several `freg`.
test.describe('the popover rows', () => {
  let scratch;
  let entryA;

  test.beforeAll(async () => {
    const client = makeClient();
    const stamp = Date.now();
    scratch = await createScratchProject({
      name: `split rows ${stamp}`,
      docName: 'Split rows',
      body: 'rukfreg aa',
    });
    const lexicon = await client.vocabLayers.create(scratch.projectId, `Split rows ${stamp}`);
    for (const [form, morphType, gloss] of [
      ['ruk', 'proclitic', 'the'],
      ['freg', 'stem', 'wolf'],
      ['freg', 'stem', 'dog'],
      ['aa', 'stem', 'yes'],
      ['a', 'proclitic', '3'],
    ]) {
      const { id } = await client.vocabItems.create(lexicon.id, form, { morphType, gloss });
      if (form === 'a') entryA = id;
    }
  });

  test.afterAll(async () => {
    if (scratch) await makeClient().projects.delete(scratch.projectId);
  });

  const column = (page, form) =>
    page.locator('[data-word-col]').filter({ has: page.locator(`text="${form}"`) });
  const formsIn = (col) =>
    col.locator('.igt-morph-field[data-prec]').evaluateAll((els) => els.map((el) => el.value));
  const gray = (col) => col.locator('.igt-morphemes .igt-vocab__hint--guess');
  const morphemeLayer = async () => {
    const raw = await makeClient().documents.get(scratch.documentId, true);
    return raw.textLayers[0].tokenLayers.find((l) => roleOf(l) === 'morpheme');
  };
  const storedForms = async () =>
    (await morphemeLayer()).tokens.map((m) => m.metadata?.form ?? null).sort();
  // The links and glosses of the morphemes: [entries, glosses].
  const storedWork = async () => {
    const layer = await morphemeLayer();
    return [
      (layer.vocabs || []).flatMap((v) => v.vocabLinks).map((l) => l.vocabItem.form),
      layer.spanLayers
        .flatMap((l) => l.spans)
        .map((sp) => sp.value)
        .sort(),
    ];
  };
  // Undo the newest entry of History, which reads `label`.
  const undoNewest = async (page, label) => {
    await page.getByRole('button', { name: 'History', exact: true }).click();
    const entry = page
      .getByRole('region', { name: 'History' })
      .locator('[data-history-item^="u:"]')
      .first();
    await expect(entry).toContainText(label);
    await entry.click();
    await page
      .getByRole('group', { name: 'View' })
      .getByRole('button', { name: 'Changes' })
      .click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
  };

  test('a word that is two entries put together is split from the list', async ({ page }) => {
    const diag = collectClientErrors(page);
    await seedAuth(page);
    await openAnalyzeTab(page, scratch.projectId, scratch.documentId);
    const col = column(page, 'rukfreg');
    await expect(col).toHaveCount(1);
    await col.locator('.igt-morphemes [data-vocab-opener]').click();
    const row = page.locator('.igt-vocab-pop__item');
    await expect(row).toHaveText('Split: ruk=freg');
    await row.click();
    await expect.poll(() => formsIn(col)).toEqual(['ruk', 'freg']);
    // `ruk` is suggested its one entry, `freg` none of its two.
    await expect(gray(col)).toHaveText(['ruk']);
    await expect.poll(storedForms).toEqual(expect.arrayContaining(['ruk', 'freg']));
    // One entry in History, and its Undo makes the word one morpheme again.
    await undoNewest(page, 'Split');
    await expect.poll(async () => (await storedForms()).includes('freg')).toBe(false);
    await expect.poll(async () => (await morphemeLayer()).tokens).toHaveLength(2);
    expect(diag.failures).toEqual([]);
  });

  test('a proclitic accepted before the "=" takes the enclitic type off the next piece', async ({
    page,
  }) => {
    const diag = collectClientErrors(page);
    await seedAuth(page);
    await openAnalyzeTab(page, scratch.projectId, scratch.documentId);
    const col = column(page, 'rukfreg');
    await col.locator('.igt-morphemes [data-vocab-opener]').click();
    await page.locator('.igt-vocab-pop__item').click();
    await expect.poll(() => formsIn(col)).toEqual(['ruk', 'freg']);
    const typeOfFreg = async () => {
      await col.locator('.igt-morphemes [data-vocab-opener]').nth(1).click();
      const shown = await page.locator('.igt-vocab-pop').getByLabel('Morpheme type').inputValue();
      await page.keyboard.press('Escape');
      return shown;
    };
    expect(await typeOfFreg()).toBe('enclitic');
    const stored = async () => {
      const layer = await morphemeLayer();
      const freg = layer.tokens.find((m) => m.metadata?.form === 'freg');
      return [(await storedWork())[0], freg?.metadata];
    };
    const split = {
      form: 'freg',
      equalsBefore: true,
      morphType: 'enclitic',
      morphTypeFromEquals: 'enclitic',
    };
    await expect.poll(stored).toEqual([[], split]);

    await gray(col).focus();
    await page.keyboard.press('Enter');
    await expect.poll(stored).toEqual([['ruk'], { form: 'freg', equalsBefore: true }]);
    expect(await typeOfFreg()).toBe('');

    // One entry in History, and its Undo brings back both.
    await undoNewest(page, 'ruk');
    await expect.poll(stored).toEqual([[], split]);
    expect(diag.failures).toEqual([]);
  });

  test('"Make one morpheme" puts a split word back together', async ({ page }) => {
    const diag = collectClientErrors(page);
    await seedAuth(page);
    await openAnalyzeTab(page, scratch.projectId, scratch.documentId);
    const col = column(page, 'aa');
    const first = col.locator('.igt-morph-field').first();
    await first.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('=');
    await expect.poll(() => formsIn(col)).toEqual(['a', 'a']);
    await page.keyboard.press('Escape');

    await col.locator('[data-pop-opener^="vocab:"]').first().click();
    await page.getByRole('button', { name: 'Make one morpheme' }).click();
    await expect.poll(() => formsIn(col)).toEqual(['aa']);
    await expect(gray(col)).toHaveText(['aa']);
    await expect.poll(storedForms).toContain('aa');
    expect(await storedForms()).not.toContain('a');

    // One entry in History, and its Undo brings both morphemes back.
    await undoNewest(page, 'Make one morpheme');
    await expect.poll(async () => (await storedForms()).filter((x) => x === 'a')).toHaveLength(2);
    expect(diag.failures).toEqual([]);
  });

  test('"Make one morpheme" asks before it deletes a person’s work, and Undo brings it back', async ({
    page,
  }) => {
    const diag = collectClientErrors(page);
    const client = makeClient();
    const layer = await morphemeLayer();
    const pieces = layer.tokens
      .filter((m) => m.metadata?.form === 'a')
      .sort((x, y) => x.precedence - y.precedence);
    expect(pieces).toHaveLength(2);
    const gloss = layer.spanLayers.find((l) => l.name === 'Gloss');
    await client.spans.create(gloss.id, [pieces[0].id], '3');
    await client.spans.create(gloss.id, [pieces[1].id], 'go');
    await client.vocabLinks.create(entryA, [pieces[0].id]);
    const work = [['a'], ['3', 'go']];
    expect(await storedWork()).toEqual(work);

    await seedAuth(page);
    await openAnalyzeTab(page, scratch.projectId, scratch.documentId);
    const col = column(page, 'aa');
    await col.locator('[data-pop-opener^="vocab:"]').first().click();
    await page.getByRole('button', { name: 'Make one morpheme' }).click();
    const question = page.locator('.igt-vocab-pop [role="alert"]');
    await expect(question).toHaveText(
      'Making one morpheme deletes the link to “a”, Gloss “3”, Gloss “go”.',
    );
    await expect.poll(() => formsIn(col)).toEqual(['a', 'a']);
    await page.getByRole('button', { name: 'Make one', exact: true }).click();
    await expect.poll(() => formsIn(col)).toEqual(['aa']);
    await expect.poll(storedWork).toEqual([[], []]);

    await undoNewest(page, 'Make one morpheme');
    await expect.poll(storedWork).toEqual(work);
    expect((await storedForms()).filter((x) => x === 'a')).toHaveLength(2);
    expect(diag.failures).toEqual([]);
  });
});
