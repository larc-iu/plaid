import { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { mediaProject, openMedia, timelineAt } from './mediaFixture.js';

// The time of a word (`timing`) through each edit of the word and of its
// segment, made on the screen and read back from the server: kept right,
// cleared, or left with an `of` that is not the word, which nobody trusts.

const TEXT = 'alpha bravo carol delta';
const TIMES = { alpha: [2, 4], bravo: [5, 8], carol: [10, 12], delta: [13, 16] };
const MACHINE = { prov: 'inferred', provSource: 'service:aligner' };

let client;
let projectId;
let documentId;
let layers;

const read = async () => {
  const raw = await client.documents.get(documentId, true);
  const baseline = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const of = (role) =>
    baseline.tokenLayers
      .find((l) => roleOf(l) === role)
      .tokens.slice()
      .sort((a, b) => a.begin - b.begin);
  const cps = [...baseline.text.body];
  const words = of(ROLES.WORD).map((w) => ({
    ...w,
    form: cps.slice(w.begin, w.end).join(''),
    timing: w.metadata?.timing ?? null,
  }));
  return { baseline, words, segments: of(ROLES.TIME_ALIGNMENT) };
};
// Each word with its time: [word, begin, end], [word, null] for none, and
// the spelling it was set on last where that is another one.
const times = async () =>
  (await read()).words.map(({ form, timing }) =>
    timing
      ? [form, timing.begin, timing.end, ...(timing.of === form ? [] : [timing.of])]
      : [form, null],
  );
const row = (word) => [word, ...TIMES[word]];
const wordId = async (form) => (await read()).words.find((w) => w.form === form).id;

test.beforeEach(async ({ page }) => {
  ({ client, projectId, documentId } = await mediaProject({
    name: 'word times',
    body: TEXT,
    segments: [
      { text: 'alpha bravo', b: 2, e: 8 },
      { text: 'carol delta', b: 10, e: 16 },
    ],
    seconds: 20,
  }));
  const { baseline, words } = await read();
  layers = baseline.tokenLayers;
  const word = layers.find((l) => roleOf(l) === ROLES.WORD);
  await client.tokenLayers.setConfig(word.id, 'plaid', 'splitOnSpace', true);
  await client.tokens.bulkUpdate(
    words.map(({ id, form }) => {
      const [begin, end] = TIMES[form];
      const mark = form === 'bravo' ? MACHINE : {};
      const value = { begin, end, of: form, ...mark };
      return { id, metadata: [{ op: 'set', path: ['timing'], value }] };
    }),
  );
  expect(await times()).toEqual(Object.keys(TIMES).map(row));
  await seedAuth(page);
});
test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const open = async (page, tab) => {
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=${tab}`);
  await page.waitForLoadState('networkidle');
};
const respell = async (page, form, typed) => {
  const id = await wordId(form);
  await page.locator(`[data-word-col="${id}"] .igt-field`).first().focus();
  await page.keyboard.press('F2');
  const box = page.locator('.igt-respell__box');
  await expect(box).toBeFocused();
  await box.fill(typed);
  await box.press('Enter');
};
const row2 = [row('carol'), row('delta')];

test('Analyze: respell keeps the time, a space typed in it and a join settle it', async ({
  page,
}) => {
  // The word's popover opens from its link chip.
  const { id: vocabId } = await client.vocabLayers.create(projectId, 'Lexicon');
  await client.vocabItems.create(vocabId, 'zulu');
  await open(page, 'analyze');
  await respell(page, 'bravo', 'bravos');
  await expect.poll(times).toEqual([row('alpha'), ['bravos', 5, 8], ...row2]);
  expect((await read()).words[1].timing).toEqual({ begin: 5, end: 8, of: 'bravos', ...MACHINE });

  await page.locator(`[data-pop-opener="vocab:${await wordId('alpha')}"]`).click();
  await page
    .locator('.igt-vocab-pop')
    .getByRole('button', { name: 'Join with next word', exact: true })
    .click();
  await expect.poll(times).toEqual([['alphabravos', 2, 8], ...row2]);
  expect((await read()).words[0].timing).toMatchObject(MACHINE);

  await respell(page, 'carol', 'car ol');
  await expect
    .poll(times)
    .toEqual([['alphabravos', 2, 8], ['car', null], ['ol', null], row('delta')]);
});

test('Tokenize: a merge takes both times, and a split leaves none', async ({ page }) => {
  await open(page, 'tokenize');
  await page.locator('.token', { hasText: 'alpha' }).hover();
  await page.mouse.down();
  await page.locator('.token', { hasText: 'bravo' }).hover();
  await page.mouse.up();
  await expect.poll(times).toEqual([['alpha bravo', 2, 8], ...row2]);

  await page.locator('.token', { hasText: 'delta' }).click();
  await page.locator('.splitter-box').waitFor({ state: 'visible' });
  await page.locator('.splitter-split-point').nth(1).click();
  await expect
    .poll(times)
    .toEqual([['alpha bravo', 2, 8], row('carol'), ['de', null], ['lta', null]]);
});

test('Media: a dragged edge trims, and its undo puts the times back', async ({ page }) => {
  await openMedia(page, projectId, documentId);
  const { xAt, yIn } = await timelineAt(page);
  await page.mouse.click(xAt(3), yIn());
  await page.mouse.move(xAt(8) - 2, yIn());
  await page.mouse.down();
  await page.mouse.move(xAt(7), yIn(), { steps: 5 });
  await page.mouse.move(xAt(6), yIn(), { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await read()).segments[0].metadata.timeEnd).toBeLessThan(7);
  const { segments, words } = await read();
  const { timeEnd } = segments[0].metadata;
  expect(await times()).toEqual([row('alpha'), ['bravo', 5, timeEnd], ...row2]);
  expect(words[1].timing).toMatchObject(MACHINE);

  const last = (await client.documents.audit(documentId)).at(-1);
  await client.audit.undo(last.id, { documentId });
  expect(await times()).toEqual(Object.keys(TIMES).map(row));
  expect((await read()).segments[0].metadata.timeEnd).toBe(8);
});

test('Media: a segment deleted with its text kept leaves its words no time', async ({ page }) => {
  await client.tokens.patchMetadata(await wordId('alpha'), [
    { op: 'set', path: ['orthog:IPA'], value: 'alfa' },
  ]);
  const gloss = layers.find((l) => roleOf(l) === ROLES.WORD).spanLayers[0];
  if (gloss) await client.spans.create(gloss.id, [await wordId('alpha')], 'x');
  await openMedia(page, projectId, documentId);
  const { segments } = await read();
  await page
    .locator(`[data-segment-id="${segments[0].id}"]`)
    .getByRole('button', { name: 'Delete segment' })
    .click();
  await page.getByRole('button', { name: 'Keep text' }).click();
  await expect.poll(times).toEqual([['alpha', null], ['bravo', null], ...row2]);
});

test('Media: words typed over in a row leave times out of date, never wrong', async ({ page }) => {
  await openMedia(page, projectId, documentId);
  const box = page.getByLabel('Segment 1 text');
  await box.fill('alphas bravo');
  await box.press('Enter');
  await expect.poll(times).toEqual([['alphas', 2, 4, 'alpha'], row('bravo'), ...row2]);
});

test('Baseline: a word typed over, split and joined has a time out of date', async ({ page }) => {
  await open(page, 'baseline');
  await page.getByRole('button', { name: 'Edit text' }).click();
  const box = page.getByPlaceholder('Type or paste the text');
  const caret = async (at) => {
    await box.focus();
    await box.evaluate((el, i) => el.setSelectionRange(i, i), at);
  };
  await caret(20);
  await page.keyboard.type(' '); // de lta
  await caret(5);
  await page.keyboard.press('Delete'); // alphabravo
  await caret(16);
  await page.keyboard.type('s'); // carols
  await expect(box).toHaveValue('alphabravo carols de lta');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect
    .poll(async () => (await read()).words.map((w) => w.form))
    .toEqual(['alphabravo', 'carols', 'de', 'lta']);
  const { words } = await read();
  // Whatever part keeps the time, its spelling is not the one it was set on.
  for (const w of words) if (w.timing) expect(w.timing.of).not.toBe(w.form);
  expect(words.filter((w) => w.timing)).toHaveLength(3);
});

test('Bulk Edit: a respelled word keeps its time', async ({ page }) => {
  await page.goto(`/#/projects/${projectId}?tab=bulk&op=respell`);
  await page.getByLabel('Find', { exact: true }).fill('carol');
  await page.getByLabel('Replace with').fill('karol');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByRole('button', { name: /^Apply 1 change/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(times).toEqual([row('alpha'), row('bravo'), ['karol', 10, 12], row('delta')]);
});

test('a copy carries the times, and so does a restore after another app split a word', async () => {
  const original = documentId;
  const good = (await client.documents.audit(original)).at(-1).time;
  documentId = (await client.documents.copy(original, 'copy')).id;
  expect(await times()).toEqual(Object.keys(TIMES).map(row));
  documentId = original;

  // What an app that knows nothing of word times asks of the server.
  const { id, begin } = (await read()).words[3];
  await client.tokens.split(id, begin + 2);
  expect((await times()).slice(2)).toEqual([row('carol'), ['de', 13, 16, 'delta'], ['lta', null]]);
  await client.documents.restore(original, good);
  expect(await times()).toEqual(Object.keys(TIMES).map(row));
});
