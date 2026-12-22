import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createNotesCorpus } from './notesCorpus.js';

// The highlights of a search that looks for several things: a colour for each,
// the same in the hits, in the pattern box and beside the rows of the form.

const SHOTS = process.env.SHOTS_DIR;
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

const LONG = [
  'When the water was high the old man did not go to the river, and his sons caught no fish.',
  ...['oru', 'river', 'n', 'taka-ta', 'high-PST', 'v', 'toki', 'when', 'n'],
  ...['oi-ta', 'old-PST', 'v', 'pito', 'man', 'n', 'oru-ni', 'river-ALL', 'n'],
  ...['me-ika-ta', 'NEG-go-PST', 'v', 'sosite', 'and', '', 'kare-no', 'he-GEN', 'pron'],
  ...['ko-ra', 'child-PL', 'n', 'nasu', 'fish', 'n', 'me-tapi-ta', 'NEG-catch-PST', 'v'],
];
const DOCUMENTS = [
  {
    name: 'At the river',
    sentences: [
      ['He caught a fish.', 'nasu', 'fish', 'n', 'tapi-ta', 'catch-PST', 'v'],
      ['The river is deep.', 'oru', 'river', 'n', 'fuka-e', 'deep-PRS', 'v'],
      LONG,
    ],
  },
  {
    name: 'שיחה',
    sentences: [
      ['The boy did not see.', 'ילד-ה', 'boy-DEF', 'n', 'לא', 'NEG', 'part', 'ראה', 'see', 'v'],
    ],
  },
];

let client;
let corpus;
test.beforeAll(async () => {
  client = makeClient();
  corpus = await createNotesCorpus(client, `search colours ${Date.now()}`, DOCUMENTS);
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});
test.beforeEach(({ page }) => seedAuth(page));

const POS = '`Part of Speech`';
const box = (page) => page.locator('#search-pattern');
const search = async (page, pattern) => {
  await page.goto(`/#/projects/${corpus.projectId}?tab=search&q=${encodeURIComponent(pattern)}`);
  await expect(page.getByText(/^\d+ hits? in/)).toBeVisible();
};

// What is painted within `el`, as [text, colours], a colour by its number in
// the stylesheet, 0 for one of none of them. Read off the computed styles.
const painted = (locator, selector) =>
  locator.evaluateAll((roots, selector) => {
    const probe = document.body.appendChild(document.createElement('i'));
    const palette = Array.from({ length: 6 }, (_, i) => {
      probe.style.background = `var(--search-mark-${i + 1})`;
      return getComputedStyle(probe).backgroundColor;
    });
    probe.remove();
    const colours = (el) => {
      const { backgroundImage, backgroundColor } = getComputedStyle(el);
      const listed = backgroundImage.match(/rgb\([^)]*\)/g) ?? [backgroundColor];
      return [...new Set(listed)].map((c) => palette.indexOf(c) + 1);
    };
    return roots.flatMap((root) =>
      [...root.querySelectorAll(selector)].map((el) => [el.textContent, colours(el)]),
    );
  }, selector);
const hits = (page, n = 0) => painted(page.getByTitle('Open in Analyze').nth(n), '.bg-highlight');
const tints = (page) => painted(page.locator('[data-search-card] pre'), '.pattern-mark');

/** Each element of the box is tinted right under its text: where the textarea
 * itself lays the same characters out. */
const expectAligned = async (page) => {
  const off = await box(page).evaluate((area) => {
    const pre = area.previousElementSibling;
    const own = getComputedStyle(area);
    const at = area.getBoundingClientRect();
    // The textarea's text, laid out by its own styles where it stands.
    const twin = document.createElement('div');
    for (const key of own) twin.style.setProperty(key, own.getPropertyValue(key));
    Object.assign(twin.style, {
      position: 'fixed',
      inset: 'auto',
      left: `${at.left}px`,
      top: `${at.top}px`,
      width: `${at.width}px`,
      height: `${at.height}px`,
    });
    twin.textContent = area.value;
    document.body.append(twin);
    const lefts = [];
    for (const mark of pre.querySelectorAll('.pattern-mark')) {
      const before = document.createRange();
      before.selectNodeContents(pre);
      before.setEndBefore(mark);
      const start = before.toString().length;
      const range = document.createRange();
      range.setStart(twin.firstChild, start);
      range.setEnd(twin.firstChild, start + mark.textContent.length);
      const round = (rects) => rects.map((r) => [r.left, r.right, r.top].map(Math.round));
      // A line at a time: the tint is one box a line, made of its parts' own.
      const lines = (rects) => {
        const byTop = new Map();
        for (const r of rects) {
          const key = Math.round(r.top);
          const own = byTop.get(key) ?? { left: r.left, right: r.right, top: r.top };
          own.left = Math.min(own.left, r.left);
          own.right = Math.max(own.right, r.right);
          byTop.set(key, own);
        }
        return round([...byTop.values()]);
      };
      lefts.push([lines([...mark.getClientRects()]), lines([...range.getClientRects()])]);
    }
    twin.remove();
    return lefts;
  });
  expect(off.length).toBeGreaterThan(1);
  for (const [tint, text] of off) {
    expect(tint).toHaveLength(text.length);
    // Within a pixel, which is what the rounding of either can differ by.
    tint.flat().forEach((x, i) => expect(Math.abs(x - text.flat()[i])).toBeLessThanOrEqual(1));
  }
};

test('two elements have a colour each, in the box as in the hits', async ({ page }) => {
  await search(page, 'w[`Part of Speech`="n"] w[`Part of Speech`="v"]');
  expect(await hits(page)).toEqual([
    ['nasu', [1]],
    ['n', [1]],
    ['tapita', [2]],
    ['v', [2]],
  ]);
  expect(await tints(page)).toEqual([
    ['w[`Part of Speech`="n"]', [1]],
    ['w[`Part of Speech`="v"]', [2]],
  ]);
  await expectAligned(page);
  await expect(page.locator('mark').first()).toHaveAttribute('title', 'w[`Part of Speech`="n"]');
  await shot(page, '1-two-elements');
});

test('three elements in a long sentence', async ({ page }) => {
  await search(page, 's{ m[gloss="PL"] .. m[gloss="NEG"] m[gloss="catch"] }');
  expect(await hits(page)).toEqual([
    ['kora', [1]],
    ['ra', [1]],
    ['PL', [1]],
    ['metapita', [2, 3]],
    ['me', [2]],
    ['NEG', [2]],
    ['tapi', [3]],
    ['catch', [3]],
  ]);
  await expectAligned(page);
  await shot(page, '2-three-elements-long');
});

test('a sentence and what is in it', async ({ page }) => {
  await search(
    page,
    's[translation=/river/]{ w[`Part of Speech`="v"]{ m[gloss="PST"] }, !m[gloss="PRS"] }',
  );
  const found = await hits(page);
  expect(found).toContainEqual(['takata', [2]]);
  expect(found).toContainEqual(['ta', [3]]);
  expect(found.at(-1)).toEqual([`‘${LONG[0]}’`, [1]]);
  expect(await tints(page)).toEqual([
    ['s[translation=/river/]', [1]],
    ['w[`Part of Speech`="v"]', [2]],
    ['m[gloss="PST"]', [3]],
  ]);
  await shot(page, '3-sentence');
});

test('a token that matched two elements has both', async ({ page }) => {
  await search(page, 's{ w[form=/^me/], w[`Part of Speech`="v"], m[gloss="NEG"] }');
  const found = await hits(page);
  expect(found).toContainEqual(['meikata', [1, 2]]);
  expect(found).toContainEqual(['oita', [2]]);
  expect(found).toContainEqual(['me', [3]]);
  await shot(page, '4-two-on-one-token');
});

test('one element has the one highlight, and no tint', async ({ page }) => {
  await search(page, 's{ m[gloss="NEG"] }');
  expect(await hits(page)).toEqual([
    ['meikata', [1]],
    ['me', [1]],
    ['NEG', [1]],
    ['metapita', [1]],
    ['me', [1]],
    ['NEG', [1]],
  ]);
  expect(await tints(page)).toEqual([]);
  await expect(page.locator('mark').first()).not.toHaveAttribute('title');
});

test('the form has the colour of each row beside it', async ({ page }) => {
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  const card = page.locator('[data-search-card]');
  const row = (n) => page.getByRole('group', { name: `Row ${n}`, exact: true });
  await card.getByRole('textbox').fill('tapi');
  for (const [n, text, join] of [
    [2, 'nasu', 'in the same sentence'],
    [3, 'oru', 'in a sentence with no'],
    [4, 'ta', 'in the same sentence'],
  ]) {
    await card.getByRole('button', { name: 'Add row' }).click();
    await row(n).getByRole('textbox').fill(text);
    await row(n).getByRole('combobox', { name: 'Relation to the row above' }).click();
    await page.getByRole('option', { name: join, exact: true }).click();
  }
  await card.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText(/^\d+ hits? in/)).toBeVisible();
  const swatches = () =>
    card.locator('[data-swatch]').evaluateAll((all) => all.map((x) => x.dataset.swatch));
  expect(await swatches()).toEqual(['0', '1', '2']);
  expect(
    await painted(card.locator('[role=group]'), '[data-swatch]').then((all) =>
      all.map((x) => x[1]),
    ),
  ).toEqual([[1], [2], [3]]);
  // Words with tapi, nasu and ta in them.
  expect(await hits(page)).toEqual([
    ['nasu', [2]],
    ['tapita', [1, 3]],
  ]);
  await expect(page.locator('mark').nth(1)).toHaveAttribute('title', 'Row 1\nRow 4');
  await shot(page, '5-form');
  // What the sentence must not have in a field of its own is not highlighted.
  await row(3).getByRole('combobox').last().click();
  await page.getByRole('option', { name: 'Translation (sentence)', exact: true }).click();
  await card.getByRole('button', { name: 'Search', exact: true }).click();
  await expect.poll(swatches).toEqual(['0', '1', '2']);
  expect(await hits(page)).toEqual([
    ['nasu', [2]],
    ['tapita', [1, 3]],
  ]);
  // Another text is another search, whose hits these are not.
  await row(1).getByRole('textbox').fill('tap');
  expect(await swatches()).toEqual([]);
});

test('the tints keep to the text when it wraps, scrolls and is edited', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  const pattern = `s{ ${['n', 'v', 'pron', 'part', 'x', 'y', 'z'].map((v) => `w[${POS}="${v}" | form=/^some long text/]`).join(',\n  ')} }`;
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  // Its tints come with its hits.
  const run = async (text) => {
    await box(page).fill(text);
    expect(await tints(page)).toEqual([]);
    await box(page).press('ControlOrMeta+Enter');
    await expect.poll(() => tints(page)).toHaveLength(7);
  };
  await run(pattern.replaceAll('\n  ', ' ') + '\n\n\n\n\n');
  await expectAligned(page);
  await run(pattern);
  await expectAligned(page);
  expect((await tints(page)).map((x) => x[1])).toEqual([[1], [2], [3], [4], [5], [6], [1]]);
  await page.setViewportSize({ width: 480, height: 800 });
  await expectAligned(page);
  await box(page).evaluate((el) => {
    el.closest('.overflow-auto').scrollTop = 40;
  });
  await expectAligned(page);
  // Half a pattern has none, and undoing the typing is the browser's own.
  await box(page).press('ControlOrMeta+End');
  await page.keyboard.type(', w[');
  expect(await tints(page)).toEqual([]);
  for (let i = 0; i < 5 && (await box(page).inputValue()) !== pattern; i += 1)
    await box(page).press('ControlOrMeta+z');
  await expect(box(page)).toHaveValue(pattern);
  expect(await tints(page)).toHaveLength(7);
});

test('the tints keep to the text whatever it holds, at any zoom', async ({ browser }) => {
  const pattern = [
    's{ w[`Part of Speech`="n" | form=/ילד|א\u05b7ב/],',
    '\t\tw[form!="😀👩‍👩‍👧" & form!="e\u0301\u0323ŋ́"], # שלום 😀',
    '  w[form!="ज्ञ" & `Part of Speech`]\t}',
  ].join('\n');
  for (const zoom of [0.9, 1, 1.25]) {
    const context = await browser.newContext({
      deviceScaleFactor: zoom,
      viewport: { width: Math.round(560 / zoom), height: Math.round(900 / zoom) },
    });
    const page = await context.newPage();
    await seedAuth(page);
    await search(page, pattern);
    expect(await tints(page)).toHaveLength(3);
    await expectAligned(page);
    await context.close();
  }
});

test('the box loses its tints when it no longer holds the search of the hits', async ({ page }) => {
  await search(page, 'w[`Part of Speech`="n"] w[`Part of Speech`="v"]');
  const before = await hits(page);
  await box(page).press('ControlOrMeta+End');
  await page.keyboard.type(' w[`Part of Speech`="n"]');
  expect(await tints(page)).toEqual([]);
  expect(await hits(page)).toEqual(before);
  await box(page).press('ControlOrMeta+Enter');
  await expect.poll(() => tints(page)).toHaveLength(3);
});

test('a project read right to left, and a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await search(page, 'w[`Part of Speech`="n"] w[`Part of Speech`="part"] w[`Part of Speech`="v"]');
  expect(await hits(page)).toEqual([
    ['ילדה', [1]],
    ['n', [1]],
    ['לא', [2]],
    ['part', [2]],
    ['ראה', [3]],
    ['v', [3]],
  ]);
  await expectAligned(page);
  await shot(page, '6-right-to-left-1024');
});

test('a note has the colours under a search and beside its pinned sentence', async ({ page }) => {
  await page.goto(`/#/projects/${corpus.projectId}?tab=notes`);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Title').fill('Order');
  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.getByRole('button', { name: 'Add search' }).first().click();
  const editor = page.locator('[data-search-editor]');
  await editor
    .getByLabel('Pattern', { exact: true })
    .fill('w[`Part of Speech`="n"] w[`Part of Speech`="v"]');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const one = page.locator('[data-search="q1"]');
  await expect(one.locator('[data-count]')).toHaveText(/\d hits/);
  const legend = () => painted(one.locator('code'), '.pattern-mark');
  // With no hits beside it the pattern has no colours.
  expect(await legend()).toEqual([]);
  const both = [
    ['w[`Part of Speech`="n"]', [1]],
    ['w[`Part of Speech`="v"]', [2]],
  ];
  const words = [
    ['nasu', [1]],
    ['tapita', [2]],
  ];
  await one.locator('[data-count]').click();
  await expect(one.locator('mark').first()).toBeVisible();
  expect(await legend()).toEqual(both);
  expect((await painted(one.locator('[data-results]'), 'mark')).slice(0, 2)).toEqual(words);
  await one.getByRole('button', { name: 'Pin', exact: true }).first().click();
  await one.locator('[data-count]').click();
  const pinned = page.locator('[data-example]');
  await expect(pinned.locator('mark').first()).toBeVisible();
  expect(await painted(pinned, 'mark')).toEqual(words);
  expect(await legend()).toEqual(both);
  await shot(page, '7-note');

  // The box the search is edited in is the legend of the pinned sentence too,
  // while it holds the same search.
  await one.getByRole('button', { name: 'Edit', exact: true }).click();
  const edited = () => painted(editor.locator('pre'), '.pattern-mark');
  await expect.poll(edited).toEqual(both);
  await expectAligned(page);
  await editor.getByLabel('Pattern', { exact: true }).press('ControlOrMeta+End');
  await page.keyboard.type(' ');
  expect(await edited()).toEqual([]);
  await page.keyboard.press('Backspace');
  expect(await edited()).toEqual(both);
  await shot(page, '10-note-editor');
});

test('a preview of Bulk Edit has the colours of its pattern', async ({ page }) => {
  const pattern = 's{ m[gloss="NEG"]@neg, m[gloss="PST"], w[form="oita"] }';
  await page.goto(
    `/#/projects/${corpus.projectId}?${new URLSearchParams({ tab: 'bulk', op: 'field', q: pattern })}`,
  );
  await page.getByRole('combobox', { name: 'Field', exact: true }).click();
  await page.getByRole('option', { name: 'Gloss (morpheme)', exact: true }).click();
  await page.getByRole('button', { name: 'Set the whole value', exact: true }).click();
  await page.getByLabel('New value').fill('NOT');
  const legend = () => painted(page.locator('pre'), '.pattern-mark');
  expect(await legend()).toEqual([]);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText('2 matches in 1 document, 2 selected')).toBeVisible();
  expect(await legend()).toEqual([
    ['m[gloss="NEG"]', [1]],
    ['m[gloss="PST"]', [2]],
    ['w[form="oita"]', [3]],
  ]);
  await expectAligned(page);
  // The word to change is in heavier type, and it is another in each row.
  const rows = page.getByTitle('Open in Analyze');
  const words = [
    ['takata', [2]],
    ['oita', [3]],
    ['meikata', [1, 2]],
    ['metapita', [1, 2]],
  ];
  expect(await painted(rows.nth(0), 'mark')).toEqual(words);
  expect(await painted(rows.nth(1), 'mark')).toEqual(words);
  await expect(rows.nth(0).locator('mark.font-semibold')).toHaveText(['meikata']);
  await expect(rows.nth(1).locator('mark.font-semibold')).toHaveText(['metapita']);
  await shot(page, '11-bulk');
  // Another pattern takes the preview away, and the tints with it.
  await box(page).press('ControlOrMeta+End');
  await page.keyboard.type(' ');
  expect(await legend()).toEqual([]);
  // One thing looked for is marked as it always was.
  await box(page).fill('m[gloss="NEG"]');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(rows).toHaveCount(3);
  expect(await painted(rows.nth(0), 'mark')).toEqual([['meikata', [1]]]);
  expect(await legend()).toEqual([]);
});
