import PlaidClient, { ROLES, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';

// A cell typed in, not yet left, while another writer splits or merges
// sentences and this page reads the document again. Here the page reads it
// because one of its own writes is refused for the change (strict mode), the
// way a person's page learns of another's edit. A sentence split before the
// cell's word, or a merge of the cell's sentence into the one before, moves
// the word into another sentence, and the drawing takes the cell's input
// away. What was typed stays, in the cell as drawn now, focused, with its
// caret where it was, and leaving the cell sends it to the row it was typed
// for. Throwaway documents in "E2E IGT Fixture", deleted afterwards.

const SENTENCES = [
  ['uno', 'dos'],
  ['tres', 'cuatro', 'cinco'],
  ['seis', 'siete', 'ocho'],
  ['nueve', 'diez'],
];

let client;
let projectId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
});

// A document of `sentences`, each word with one morpheme. Answers the ids.
async function makeDoc(sentences = SENTENCES) {
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const created = await client.documents.create(projectId, `reshape while typing ${Date.now()}`);
  const documentId = created.id;
  const body = sentences.map((s) => s.join(' ')).join(' ');
  await client.texts.create(textLayer.id, documentId, body);
  const raw = await client.documents.get(documentId, true);
  const text = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...body.matchAll(/\S+/g)].map((m) => ({
    form: m[0],
    begin: m.index,
    end: m.index + m[0].length,
  }));
  const extents = [];
  let at = 0;
  for (const s of sentences) {
    const next = words[at + s.length];
    extents.push({ begin: words[at].begin, end: next ? next.begin : cpLength(body) });
    at += s.length;
  }
  const make = (role, rows) =>
    client.tokens.bulkCreate(rows.map((r) => ({ tokenLayerId: layer(role).id, text, ...r })));
  await make(ROLES.SENTENCE, extents);
  await make(
    ROLES.WORD,
    words.map((w) => ({ begin: w.begin, end: w.end })),
  );
  await make(
    ROLES.MORPHEME,
    words.map((w) => ({ begin: w.begin, end: w.end, precedence: 1 })),
  );
  const seeded = await client.documents.get(documentId, true);
  const tl = seeded.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const tokens = (role) => tl.tokenLayers.find((l) => roleOf(l) === role).tokens;
  const at0 = (role, begin) => tokens(role).find((t) => t.begin === begin).id;
  const word = {};
  for (const w of words) {
    word[w.form] = {
      begin: w.begin,
      id: at0(ROLES.WORD, w.begin),
      morph: at0(ROLES.MORPHEME, w.begin),
    };
  }
  return { documentId, sentenceIds: extents.map((e) => at0(ROLES.SENTENCE, e.begin)), word };
}

// The value of field `name` on token `tokenId`, or null.
const valueOn = async (documentId, name, tokenId) => {
  const raw = await client.documents.get(documentId, true);
  const layer = raw.textLayers
    .flatMap((t) => t.tokenLayers)
    .flatMap((l) => l.spanLayers || [])
    .find((s) => s.name === name);
  return layer.spans.find((s) => s.tokens.includes(tokenId))?.value ?? null;
};

async function openTab(browser, documentId) {
  const tab = await countingTab(browser);
  await seedAuth(tab.page);
  await tab.page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await tab.page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await tab.page.waitForLoadState('networkidle');
  return tab;
}

const cell = (page, key) => page.locator(`.igt-field[data-cell-key="${key}"]`);

// Types `abcd` into the cell `key` and puts the caret after `ab`, with a
// write of the page's own (POS of `trigger`) held. `change` is made
// elsewhere, the held write goes out and is refused for it, and the page
// reads the document again while the cell is still being typed in.
async function typeThrough(A, d, key, trigger, change) {
  await cell(A.page, `wa:${d.word[trigger].id}:Part of Speech`).click();
  await A.page.keyboard.type('TRIG');
  const release = A.hold();
  await cell(A.page, key).click();
  await A.page.keyboard.type('abcd');
  await A.page.keyboard.press('ArrowLeft');
  await A.page.keyboard.press('ArrowLeft');
  await change();
  release();
}

// Where focus is and what the focused cell holds.
const focusOf = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return {
      key: el?.dataset?.cellKey ?? null,
      value: el?.value ?? null,
      caret: [el?.selectionStart ?? null, el?.selectionEnd ?? null],
    };
  });

const CASES = [
  {
    name: 'a split of its sentence before its word',
    change: (d) => client.tokens.split(d.sentenceIds[2], d.word.siete.begin),
    sentences: 5,
  },
  {
    name: 'a merge of its sentence into the one before',
    change: (d) => client.tokens.merge(d.sentenceIds[1], d.sentenceIds[2]),
    sentences: 3,
  },
];
const CELLS = [
  {
    name: 'a word field',
    key: (d) => `wa:${d.word.siete.id}:Part of Speech`,
    field: 'Part of Speech',
    row: (d) => d.word.siete.id,
  },
  {
    name: 'a morpheme gloss',
    key: (d) => `ma:${d.word.siete.morph}:Gloss`,
    field: 'Gloss',
    row: (d) => d.word.siete.morph,
  },
];

for (const c of CASES) {
  for (const f of CELLS) {
    test(`${f.name} being typed in keeps its text, focus and caret through ${c.name}`, async ({
      browser,
    }) => {
      const d = await makeDoc();
      const A = await openTab(browser, d.documentId);
      try {
        const key = f.key(d);
        await typeThrough(A, d, key, 'diez', () => c.change(d));
        await expect(A.page.locator('.igt-sentence')).toHaveCount(c.sentences);
        await expect.poll(() => focusOf(A.page)).toEqual({ key, value: 'abcd', caret: [2, 2] });
        // Nothing was sent while it was typed in.
        expect(await valueOn(d.documentId, f.field, f.row(d))).toBe(null);
        await A.page.keyboard.type('Z');
        await A.page.keyboard.press('Tab');
        await expect.poll(() => valueOn(d.documentId, f.field, f.row(d))).toBe('abZcd');
        await expect(
          A.page.locator('[data-sonner-toast]').filter({ hasText: /remove/ }),
        ).toHaveCount(0);
      } finally {
        await A.ctx.close();
        await client.documents.delete(d.documentId).catch(() => {});
      }
    });
  }
}

test('a translation being typed in keeps its text, focus and caret through a split of an earlier sentence', async ({
  browser,
}) => {
  const d = await makeDoc();
  const A = await openTab(browser, d.documentId);
  try {
    const key = `sa:${d.sentenceIds[2]}:Translation`;
    await typeThrough(A, d, key, 'diez', () =>
      client.tokens.split(d.sentenceIds[1], d.word.cuatro.begin),
    );
    await expect(A.page.locator('.igt-sentence')).toHaveCount(5);
    await expect.poll(() => focusOf(A.page)).toEqual({ key, value: 'abcd', caret: [2, 2] });
    await A.page.keyboard.type('Z');
    await A.page.keyboard.press('Tab');
    await expect.poll(() => valueOn(d.documentId, 'Translation', d.sentenceIds[2])).toBe('abZcd');
  } finally {
    await A.ctx.close();
    await client.documents.delete(d.documentId).catch(() => {});
  }
});

// The sentence itself is gone: what was typed is refused as any edit of a
// row deleted meanwhile is, and said so.
test('a translation being typed in when its sentence is merged away says it was not saved', async ({
  browser,
}) => {
  const d = await makeDoc();
  const A = await openTab(browser, d.documentId);
  try {
    const key = `sa:${d.sentenceIds[2]}:Translation`;
    await typeThrough(A, d, key, 'diez', () =>
      client.tokens.merge(d.sentenceIds[1], d.sentenceIds[2]),
    );
    await expect(A.page.locator('.igt-sentence')).toHaveCount(3);
    await expect(
      A.page.locator('[data-sonner-toast]').filter({ hasText: 'Not saved: abcd' }),
    ).toBeVisible();
    expect(await valueOn(d.documentId, 'Translation', d.sentenceIds[1])).toBe(null);
  } finally {
    await A.ctx.close();
    await client.documents.delete(d.documentId).catch(() => {});
  }
});

// The sentence goes to the next page: what was typed is sent, as a page turn
// sends it, to the word it was typed for.
test('a cell being typed in whose sentence is pushed to the next page sends its text', async ({
  browser,
}) => {
  const sentences = [['uno', 'dos'], ...Array.from({ length: 25 }, (_, i) => [`p${i + 1}`])];
  const d = await makeDoc(sentences);
  const A = await openTab(browser, d.documentId);
  try {
    const key = `wa:${d.word.p24.id}:Part of Speech`;
    await typeThrough(A, d, key, 'uno', () =>
      client.tokens.split(d.sentenceIds[0], d.word.dos.begin),
    );
    await expect.poll(() => valueOn(d.documentId, 'Part of Speech', d.word.p24.id)).toBe('abcd');
    await expect(cell(A.page, key)).toHaveCount(0);
    await expect(A.page.locator('[data-sonner-toast]').filter({ hasText: /remove/ })).toHaveCount(
      0,
    );
  } finally {
    await A.ctx.close();
    await client.documents.delete(d.documentId).catch(() => {});
  }
});
