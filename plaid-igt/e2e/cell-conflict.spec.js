import PlaidClient, { ROLES, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';

// Luke's ruling Q1: a gloss edit refused because another tab stored another
// value first. The cell shows the stored value, with the refused one under
// it ("Yours: hound · Enter to keep yours"), and a toast names the change.
// Leaving the cell sends nothing, Enter back in it stores the refused value,
// and Escape lets it go. Tab B's write is held until tab A's has landed, so
// B's goes out on a document that has moved on and the server refuses it.
// A throwaway document in "E2E IGT Fixture", deleted afterwards.

const BODY = 'uno dos tres';

let client;
let projectId;
let documentId;
let morphs = [];
let wordIds = [];

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const created = await client.documents.create(projectId, `cell conflict ${Date.now()}`);
  documentId = created.id;
  await client.texts.create(textLayer.id, documentId, BODY);
  const raw = await client.documents.get(documentId, true);
  const TEXT = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...BODY.matchAll(/\S+/g)].map((m) => ({
    begin: m.index,
    end: m.index + m[0].length,
  }));
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: 0, end: cpLength(BODY) },
  ]);
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.WORD).id, text: TEXT, ...w })),
  );
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.MORPHEME).id, text: TEXT, ...w, precedence: 1 })),
  );
  const seeded = await client.documents.get(documentId, true);
  const ml = seeded.textLayers
    .find((l) => roleOf(l) === ROLES.BASELINE)
    .tokenLayers.find((l) => roleOf(l) === ROLES.MORPHEME);
  morphs = words.map((x) => ml.tokens.find((t) => t.begin === x.begin).id);
  const wl = seeded.textLayers
    .find((l) => roleOf(l) === ROLES.BASELINE)
    .tokenLayers.find((l) => roleOf(l) === ROLES.WORD);
  wordIds = words.map((x) => wl.tokens.find((t) => t.begin === x.begin).id);
});

test.afterAll(async () => {
  if (documentId) await client.documents.delete(documentId).catch(() => {});
});

const glossOf = async (morphId) => {
  const raw = await client.documents.get(documentId, true);
  const gloss = raw.textLayers
    .flatMap((t) => t.tokenLayers)
    .flatMap((l) => l.spanLayers || [])
    .find((s) => s.name === 'Gloss');
  return gloss.spans.find((s) => s.tokens[0] === morphId)?.value ?? null;
};

// A tab whose writes can be held (`hold()` answers the release) and counted.
async function openTab(browser) {
  const tab = await countingTab(browser);
  const { page } = tab;
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
  return tab;
}

const glossCell = (page, morphId) =>
  page.locator(`.igt-field[data-cell-key="ma:${morphId}:Gloss"]`);
const settled = (page) => expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);

// B types `mine` into the gloss of `morphId` with its write held, A stores
// `theirs` there, and B's write goes out after it.
async function loseTo(A, B, morphId, mine, theirs) {
  const release = B.hold();
  await glossCell(B.page, morphId).click();
  await B.page.keyboard.type(mine);
  await B.page.keyboard.press('Tab');
  await glossCell(A.page, morphId).click();
  await A.page.keyboard.type(theirs);
  await A.page.keyboard.press('Tab');
  await expect.poll(() => glossOf(morphId)).toBe(theirs);
  release();
  await settled(B.page);
}

test('a lost gloss shows the stored value and yours under it, and Enter keeps yours', async ({
  browser,
}) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  try {
    await loseTo(A, B, morphs[0], 'hound', 'dog.PL');
    const cell = glossCell(B.page, morphs[0]);
    await expect(cell).toHaveValue('dog.PL');
    await expect(cell).toHaveClass(/igt-field--conflict/);
    const note = B.page.locator('.igt-field-conflict');
    await expect(note).toHaveText('Yours: hound · Enter to keep yours');
    await expect(cell).toHaveAttribute('aria-describedby', await note.getAttribute('id'));
    await expect(
      B.page.locator('[data-sonner-toast]').filter({ hasText: /changed this to dog\.PL\./ }),
    ).toBeVisible();

    // Leaving the cell sends nothing.
    const before = B.writes;
    await cell.click();
    await B.page.keyboard.press('Tab');
    await B.page.waitForTimeout(500);
    await settled(B.page);
    expect(B.writes).toBe(before);
    expect(await glossOf(morphs[0])).toBe('dog.PL');
    await expect(note).toHaveText('Yours: hound · Enter to keep yours');

    // Enter back in the cell, with nothing typed, stores yours.
    await cell.click();
    await B.page.keyboard.press('Enter');
    await expect.poll(() => glossOf(morphs[0])).toBe('hound');
    await expect(cell).toHaveValue('hound');
    await expect(B.page.locator('.igt-field-conflict')).toHaveCount(0);
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

// Luke, 2026-12-23: text typed on in the cell while its first save is out is a
// conflict on leaving when that save lost to someone else's value, as text
// typed with no save out is, and is not stored over it.
test('a gloss typed on while its save was lost shows the stored value, and yours under it', async ({
  browser,
}) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  try {
    const before = await glossOf(morphs[1]);
    const cell = glossCell(B.page, morphs[1]);
    const release = B.hold();
    await cell.click();
    await B.page.keyboard.press('Control+a');
    await B.page.keyboard.type('mi');
    await B.page.keyboard.press('Tab');
    await cell.click();
    await B.page.keyboard.press('End');
    await B.page.keyboard.type('ne');
    await expect(cell).toHaveValue('mine');
    expect(await glossOf(morphs[1])).toBe(before);
    await glossCell(A.page, morphs[1]).click();
    await A.page.keyboard.press('Control+a');
    await A.page.keyboard.type('theirs');
    await A.page.keyboard.press('Tab');
    await expect.poll(() => glossOf(morphs[1])).toBe('theirs');
    release();
    await settled(B.page);
    await expect(cell).toHaveValue('mine');
    const writes = B.writes;
    await B.page.keyboard.press('Tab');
    await expect(cell).toHaveValue('theirs');
    await expect(B.page.locator('.igt-field-conflict')).toHaveText(
      'Yours: mine · Enter to keep yours',
    );
    await B.page.waitForTimeout(500);
    expect(B.writes).toBe(writes);
    expect(await glossOf(morphs[1])).toBe('theirs');
    await cell.click();
    await B.page.keyboard.press('Enter');
    await expect.poll(() => glossOf(morphs[1])).toBe('mine');
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

test('Escape lets a lost gloss go, and the stored value stays', async ({ browser }) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  try {
    await loseTo(A, B, morphs[1], 'cat', 'feline');
    const cell = glossCell(B.page, morphs[1]);
    await expect(cell).toHaveValue('feline');
    await expect(B.page.locator('.igt-field-conflict')).toHaveText(
      'Yours: cat · Enter to keep yours',
    );
    const before = B.writes;
    await cell.click();
    await B.page.keyboard.press('Escape');
    await expect(B.page.locator('.igt-field-conflict')).toHaveCount(0);
    await expect(cell).not.toHaveClass(/igt-field--conflict/);
    await expect(cell).toHaveValue('feline');
    await B.page.waitForTimeout(500);
    await settled(B.page);
    expect(B.writes).toBe(before);
    expect(await glossOf(morphs[1])).toBe('feline');
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

// LP2-11: the note under a word's cell hangs in room the grid makes for it,
// and covers no cell of the row under it, focused or not.
test('the note under a lost word field covers no other cell', async ({ browser }) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  try {
    const key = `wa:${wordIds[0]}:Part of Speech`;
    const cell = (page) => page.locator(`.igt-field[data-cell-key="${key}"]`);
    const release = B.hold();
    await cell(B.page).click();
    await B.page.keyboard.type('NOUN');
    await B.page.keyboard.press('Tab');
    await cell(A.page).click();
    await A.page.keyboard.type('VERB');
    await A.page.keyboard.press('Tab');
    await settled(A.page);
    release();
    await settled(B.page);
    const note = B.page.locator('.igt-field-conflict');
    await expect(note).toHaveText('Yours: NOUN · Enter to keep yours');
    // Every cell but its own whose box the note's box meets, past the 2 px
    // the note rises into its own row to join its cell.
    const covered = () =>
      B.page.evaluate((own) => {
        const n = document.querySelector('.igt-field-conflict').getBoundingClientRect();
        return [...document.querySelectorAll('.igt-field')]
          .filter((el) => el.dataset.cellKey !== own)
          .filter((el) => {
            const b = el.getBoundingClientRect();
            return b.left < n.right && b.right > n.left && b.top < n.bottom && b.bottom > n.top + 2;
          })
          .map((el) => el.dataset.cellKey);
      }, key);
    expect(await covered()).toEqual([]);
    await cell(B.page).click();
    await expect(note).toHaveText('Yours: NOUN · Enter to keep yours');
    expect(await covered()).toEqual([]);
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

// REV-BL-B-1: only the row that holds the note makes room for it, in every
// column and its label. The rows above it keep their place, every other row
// keeps its height, and each row stays in line with its label.
test('the note under a lost cell makes only its own row taller', async ({ browser }) => {
  const A = await openTab(browser);
  const B = await openTab(browser);
  // Tops from the grid's own top: focus on a cell may scroll the grid's box.
  const rows = (page) =>
    page.evaluate(() => {
      const grid = document.querySelector('.igt-tokens');
      const top = grid.getBoundingClientRect().top;
      return [...grid.querySelectorAll('[data-row]')].map((el) => {
        const b = el.getBoundingClientRect();
        return { row: el.dataset.row, top: b.top - top, height: b.height };
      });
    });
  // B types `mine` into the cell `key` with its write held, A stores `theirs`
  // there, and B's write goes out after it.
  const lose = async (key, mine, theirs) => {
    const cell = (page) => page.locator(`.igt-field[data-cell-key="${key}"]`);
    const release = B.hold();
    await cell(B.page).click();
    await B.page.keyboard.type(mine);
    await B.page.keyboard.press('Tab');
    const before = await rows(B.page);
    await cell(A.page).click();
    await A.page.keyboard.type(theirs);
    await A.page.keyboard.press('Tab');
    await settled(A.page);
    release();
    await settled(B.page);
    await expect(B.page.locator('.igt-field-conflict')).toHaveText(
      `Yours: ${mine} · Enter to keep yours`,
    );
    const after = await rows(B.page);
    // Escape lets the note go, so the next one starts from a grid without one.
    await cell(B.page).click();
    await B.page.keyboard.press('Escape');
    await expect(B.page.locator('.igt-field-conflict')).toHaveCount(0);
    return { before, after };
  };
  const check = ({ before, after }, noted) => {
    expect(after.map((r) => r.row)).toEqual(before.map((r) => r.row));
    const notedTop = before.find((r) => r.row === noted).top;
    after.forEach((r, i) => {
      const was = before[i];
      if (r.row === noted) expect(r.height, r.row).toBeGreaterThan(was.height);
      else expect(r.height, r.row).toBe(was.height);
      if (was.top <= notedTop) expect(r.top, r.row).toBe(was.top);
      // Each row's cells are in line with its label (one band here).
      expect(Math.abs(r.top - after.find((x) => x.row === r.row).top), r.row).toBeLessThan(0.5);
    });
  };
  try {
    check(await lose(`wa:${wordIds[1]}:Part of Speech`, 'NOUN', 'ADV'), 'word:Part of Speech');
    check(await lose(`ma:${morphs[0]}:Gloss`, 'dog', 'canine'), 'morph:Gloss');
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

// REV-UI-1: a gloss lost to a split of its word that also re-cases the kept
// part ("tres" to "Tr" + "es") keeps nothing on Enter: it was typed for a word
// that is gone.
test('a gloss lost to a split that re-cases the kept part keeps nothing on Enter', async ({
  browser,
}) => {
  const B = await openTab(browser);
  const morphId = morphs[2];
  try {
    const release = B.hold();
    await glossCell(B.page, morphId).click();
    await B.page.keyboard.type('three');
    await B.page.keyboard.press('Tab');

    const raw = await client.documents.get(documentId, true);
    const base = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    const layer = (role) => base.tokenLayers.find((l) => roleOf(l) === role);
    const word = layer(ROLES.WORD).tokens.find((t) => t.begin === 8);
    await client.texts.update(base.text.id, [
      { type: 'delete', index: 8, value: 1 },
      { type: 'insert', index: 8, value: 'T' },
    ]);
    await client.tokens.update(word.id, 8, 10);
    await client.tokens.update(morphId, 8, 10);
    await client.tokens.create(layer(ROLES.WORD).id, base.text.id, 10, 12);
    await client.tokens.create(layer(ROLES.MORPHEME).id, base.text.id, 10, 12, 1);
    release();
    await settled(B.page);

    const note = B.page
      .locator('.igt-cell__face')
      .filter({ has: glossCell(B.page, morphId) })
      .locator('.igt-field-conflict');
    await expect(note).toHaveText('Yours: three · Esc to keep theirs');
    const before = B.writes;
    await glossCell(B.page, morphId).click();
    await B.page.keyboard.press('Enter');
    await B.page.waitForTimeout(1000);
    expect(B.writes).toBe(before);
    expect(await glossOf(morphId)).toBe(null);
  } finally {
    await B.ctx.close();
  }
});
