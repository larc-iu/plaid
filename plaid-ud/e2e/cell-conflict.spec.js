// Luke's ruling Q1: an annotation cell's edit refused because another tab
// stored another value first. The cell shows the stored value, with the
// refused one under it ("Yours: hound · Enter to keep yours"), and a toast
// names the change. Leaving the cell sends nothing, Enter back in it stores
// the refused value, and Escape lets it go. Tab B's write is held until tab
// A's has landed, so B's goes out on a document that has moved on and the
// server refuses it. LEMMA is a plain input and UPOS a combobox, where Enter
// keeps yours only with no option highlighted.
// Seeds 'the dog runs fast' in a throwaway project, deleted afterwards.
import { test, expect, seedAuth } from './fixtures.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';
import { seedUdDoc } from './seedUdDoc.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';

const S = {};

test.beforeAll(async () => {
  Object.assign(
    S,
    await seedUdDoc(`Cell conflict ${Date.now()}`, 'the dog runs fast', [
      [0, 3],
      [4, 7],
      [8, 12],
      [13, 17],
    ]),
  );
});

test.afterAll(async () => {
  if (S.client && S.projectId) {
    await S.client.projects
      .delete(S.projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const stored = async (morphId, field) => {
  const info = getUdLayerInfo(await S.client.documents.get(S.documentId, true));
  const layer = { lemma: info.lemmaLayer, upos: info.uposLayer }[field];
  return (layer.spans || []).find((s) => s.tokens[0] === morphId)?.value ?? null;
};

// A tab whose writes can be held (`hold()` answers the release) and counted.
async function openTab(browser) {
  const tab = await countingTab(browser);
  const { page } = tab;
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/annotate`);
  await page.locator(`[id="${S.morphIds[0]}-lemma"]`).waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
  return tab;
}

const cellOf = (page, morphId, field) => page.locator(`[id="${morphId}-${field}"]`);

async function typeInto(page, morphId, field, value) {
  await cellOf(page, morphId, field).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

// B types `mine` into `field` of `morphId` with its write held, A stores
// `theirs` there, and B's write goes out after it.
async function loseTo(A, B, morphId, field, mine, theirs) {
  const release = B.hold();
  await typeInto(B.page, morphId, field, mine);
  await typeInto(A.page, morphId, field, theirs);
  await expect.poll(() => stored(morphId, field)).toBe(theirs);
  release();
  await expect.poll(() => B.page.locator(`[id="${morphId}-${field}"]`).inputValue()).toBe(theirs);
}

for (const [field, mine, theirs, word] of [
  ['lemma', 'hound', 'dog', 0],
  ['upos', 'NOUN', 'VERB', 1],
]) {
  test(`a lost ${field} shows the stored value and yours under it, and Enter keeps yours`, async ({
    browser,
  }) => {
    const A = await openTab(browser);
    const B = await openTab(browser);
    const morphId = S.morphIds[word];
    try {
      await loseTo(A, B, morphId, field, mine, theirs);
      const cell = cellOf(B.page, morphId, field);
      const note = B.page.locator(`[id="${morphId}-${field}-conflict"]`);
      await expect(note).toHaveText(`Yours: ${mine} · Enter to keep yours`);
      await expect(cell).toHaveClass(/editable-field--conflict/);
      await expect(cell).toHaveAttribute('aria-describedby', `${morphId}-${field}-conflict`);
      await expect(
        B.page
          .locator('[data-sonner-toast]')
          .filter({ hasText: new RegExp(`changed this to ${theirs}\\.`) }),
      ).toBeVisible();

      // Leaving the cell sends nothing.
      const before = B.writes;
      await cell.click();
      await B.page.keyboard.press('Tab');
      await B.page.waitForTimeout(800);
      expect(B.writes).toBe(before);
      expect(await stored(morphId, field)).toBe(theirs);
      await expect(note).toHaveText(`Yours: ${mine} · Enter to keep yours`);

      // Enter back in the cell, with nothing typed, stores yours.
      await cell.click();
      await B.page.keyboard.press('Enter');
      await expect.poll(() => stored(morphId, field)).toBe(mine);
      await expect(cell).toHaveValue(mine);
      await expect(note).toHaveCount(0);
    } finally {
      await A.ctx.close();
      await B.ctx.close();
    }
  });
}

// Luke, 2026-12-23: text typed on in the cell while its first save is out is a
// conflict on leaving when that save lost to someone else's value, as text
// typed with no save out is, and is not stored over it. The save waits behind
// one of another cell, whose refusal has the document read again, so the
// other tab's value is in the grid before the cell hears that its own save
// lost. With one save out the grid is drawn after that, which hid the fault.
test('a lemma typed on while its save was lost shows the stored value, and yours under it', async ({
  browser,
}) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  const [first, second] = S.morphIds;
  try {
    const cell = cellOf(B.page, second, 'lemma');
    const release = B.hold();
    await typeInto(B.page, first, 'lemma', 'one');
    await typeInto(B.page, second, 'lemma', 'mi');
    await cell.click();
    await B.page.keyboard.press('End');
    await B.page.keyboard.type('ne');
    await expect(cell).toHaveValue('mine');
    await typeInto(A.page, first, 'lemma', 'uno');
    await typeInto(A.page, second, 'lemma', 'theirs');
    await expect.poll(() => stored(second, 'lemma')).toBe('theirs');
    release();
    await expect(cellOf(B.page, first, 'lemma')).toHaveValue('uno');
    await B.page.waitForTimeout(500);
    await expect(cell).toHaveValue('mine');
    const writes = B.writes;
    await B.page.keyboard.press('Tab');
    await expect(cell).toHaveValue('theirs');
    const note = B.page.locator(`[id="${second}-lemma-conflict"]`);
    await expect(note).toHaveText('Yours: mine · Enter to keep yours');
    await B.page.waitForTimeout(500);
    expect(B.writes).toBe(writes);
    expect(await stored(second, 'lemma')).toBe('theirs');

    // Enter keeps yours, written once, and the conflict is over.
    await cell.click();
    await B.page.keyboard.press('Enter');
    await expect.poll(() => stored(second, 'lemma')).toBe('mine');
    await expect(note).toHaveCount(0);
    await cell.click();
    await B.page.keyboard.press('Tab');
    await B.page.waitForTimeout(500);
    expect(B.writes).toBe(writes + 1);
    await expect(note).toHaveCount(0);
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

test('Escape lets a lost lemma go, and the stored value stays', async ({ browser }) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  const morphId = S.morphIds[2];
  try {
    await loseTo(A, B, morphId, 'lemma', 'sprint', 'run');
    const cell = cellOf(B.page, morphId, 'lemma');
    const note = B.page.locator(`[id="${morphId}-lemma-conflict"]`);
    await expect(note).toHaveText('Yours: sprint · Enter to keep yours');
    const before = B.writes;
    await cell.click();
    await B.page.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
    await expect(cell).not.toHaveClass(/editable-field--conflict/);
    await expect(cell).toHaveValue('run');
    await B.page.waitForTimeout(800);
    expect(B.writes).toBe(before);
    expect(await stored(morphId, 'lemma')).toBe('run');
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

// A's Text Editor replaces [begin, end) of the text with `value` and saves.
async function editText(page, begin, end, value) {
  await page
    .getByRole('tab', { name: 'Text Editor' })
    .or(page.getByRole('link', { name: 'Text Editor' }))
    .first()
    .click();
  const box = page.getByPlaceholder('Type or paste the text. One sentence per line.');
  await box.waitFor();
  await page.waitForTimeout(800);
  await box.focus();
  await box.evaluate((el, [s, e]) => el.setSelectionRange(s, e), [begin, end]);
  await page.keyboard.type(value);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/^Saved: /).waitFor({ timeout: 15000 });
}

// H16-UI-CORE-3 and REV-UI-1: B's lemma is refused after A changed the word
// in the Text Editor. A respelling (both neighbours kept) is the plain
// conflict, whose Enter keeps yours. A split that also re-cases the kept part
// keeps nothing on Enter.
test('a lemma lost to a respelling keeps yours on Enter, one lost to a split does not', async ({
  browser,
}) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  try {
    // "fast" (13-17) respelled "fastt".
    const fast = S.morphIds[3];
    let release = B.hold();
    await typeInto(B.page, fast, 'lemma', 'quick');
    await editText(A.page, 13, 17, 'fastt');
    release();
    const fastNote = B.page.locator(`[id="${fast}-lemma-conflict"]`);
    await expect(fastNote).toHaveText('Yours: quick · Enter to keep yours');
    await cellOf(B.page, fast, 'lemma').click();
    await B.page.keyboard.press('Enter');
    await expect.poll(() => stored(fast, 'lemma')).toBe('quick');

    // "runs" (8-12) split and re-cased as "ruN s", the `n` typed over as "N "
    // inside the word: the larger part keeps the token (REV-DUMB F2).
    const runs = S.morphIds[2];
    const before = await stored(runs, 'lemma');
    release = B.hold();
    await typeInto(B.page, runs, 'lemma', 'sprint');
    await editText(A.page, 10, 11, 'N ');
    release();
    const runsNote = B.page.locator(`[id="${runs}-lemma-conflict"]`);
    await expect(runsNote).toHaveText('Yours: sprint · Esc to keep theirs');
    await cellOf(B.page, runs, 'lemma').click();
    await B.page.keyboard.press('Enter');
    await B.page.waitForTimeout(1500);
    expect(await stored(runs, 'lemma')).toBe(before);
    await expect(runsNote).toHaveText('Yours: sprint · Esc to keep theirs');
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});
