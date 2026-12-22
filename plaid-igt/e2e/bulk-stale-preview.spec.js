import { readFileSync } from 'node:fs';
import { ROLES } from '@larc-iu/plaid-client';
import { parseDelimited } from '../../plaid-ui/src/lib/delimited.js';
import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';

// What a Bulk Edit activity writes is what the person is looking at. Each test
// previews, changes one input of the form, and finds the preview and Apply
// gone with nothing written, then previews again, applies, and reads back that
// the second preview is what was written. An edit made while a preview is
// still running gets no preview either. Each test has a project of its own,
// since each writes. Replace in a field is bulk-replace-field.spec.js.

const WORDS = ['kai', 'pele', 'kai', 'kain', 'pele'];
const GLOSSES = ['and', 'lava', 'also', null, 'fire'];

const client = makeClient();
let projectId;
let documentId;
let vocabIds;

const layersOf = (x) => {
  const baseline = x.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const at = (role) => baseline.tokenLayers.find((l) => roleOf(l) === role);
  return { baseline, word: at(ROLES.WORD), morpheme: at(ROLES.MORPHEME) };
};
const inOrder = (tokens) => [...tokens].sort((a, b) => a.begin - b.begin);
const layerNamed = (layer, name) => layer.spanLayers.find((s) => s.name === name);

test.beforeEach(async ({ page }) => {
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Bulk Preview ${Date.now()}`,
    docName: 'Story one',
    body: WORDS.join(' '),
  }));
  const { word, morpheme } = layersOf(await client.projects.get(projectId));
  for (const name of ['Coding', 'Status']) {
    const { id } = await client.spanLayers.create(word.id, name);
    await client.spanLayers.setConfig(id, 'igt', 'scope', 'Word');
  }
  const doc = layersOf(await client.documents.get(documentId, true));
  const morphemes = inOrder(doc.morpheme.tokens);
  // The first word's morpheme has a form of its own, which respells apart.
  await client.tokens.setMetadata(morphemes[0].id, { form: 'kai' });
  await client.spans.bulkCreate(
    GLOSSES.flatMap((value, i) =>
      value
        ? [{ spanLayerId: layerNamed(morpheme, 'Gloss').id, tokens: [morphemes[i].id], value }]
        : [],
    ),
  );
  vocabIds = [];
  for (const [name, forms] of [
    ['First lexicon', ['kai', 'moa', 'pele']],
    ['Second lexicon', ['nima', 'tolu']],
  ]) {
    const { id } = await client.vocabLayers.create(projectId, name);
    for (const form of forms) await client.vocabItems.create(id, form);
    vocabIds.push(id);
  }
  await seedAuth(page);
});

test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

// All that the activities can write, as the server has it.
const stored = async () => {
  const { baseline, word, morpheme } = layersOf(await client.documents.get(documentId, true));
  const valuesOf = (layer, name) =>
    inOrder(layer.tokens).map(
      (w) =>
        layerNamed(layer, name).spans.find((s) => s.tokens.some((x) => (x.id ?? x) === w.id))
          ?.value ?? '',
    );
  const entries = [];
  for (const id of vocabIds)
    entries.push((await client.vocabLayers.get(id, true)).items.map((it) => it.form).sort());
  return {
    text: baseline.text.body,
    form: inOrder(morpheme.tokens)[0].metadata?.form,
    gloss: valuesOf(morpheme, 'Gloss'),
    coding: valuesOf(word, 'Coding'),
    status: valuesOf(word, 'Status'),
    entries,
  };
};

const button = (page, name) => page.getByRole('button', { name, exact: true });
// Hidden ones too: an open dropdown hides the rest of the page from roles for a
// moment, and a preview still there must not pass for one that is gone.
const applyButton = (page) => page.getByRole('button', { name: /^Apply/, includeHidden: true });
const said = (page) =>
  page.getByText(
    /^(The form changed after the preview\. Preview again|The word form changed\. Find occurrences again)\.$/,
  );
const open = (page, op) => page.goto(`/#/projects/${projectId}?tab=bulk&op=${op}`);
const choose = async (page, select, option) => {
  await select.click();
  await page.getByRole('option', { name: option, exact: true }).click();
};

const apply = async (page) => {
  await applyButton(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(applyButton(page)).toHaveCount(0, { timeout: 20_000 });
};

// With a preview on the screen: `edit` takes it away, says so and writes
// nothing, and the preview after it is what Apply writes (`written`, laid over what was
// stored before). No `written`: the edit leaves nothing to preview.
const editDrops = async (page, { previewed, edit, start = 'Preview', written }) => {
  await expect(button(page, previewed)).toBeVisible({ timeout: 20_000 });
  const before = await stored();
  await edit();
  await expect(applyButton(page)).toHaveCount(0);
  await expect(said(page)).toBeVisible();
  expect(await stored()).toEqual(before);
  if (!written) return;
  await button(page, start).click();
  await expect(applyButton(page)).toBeVisible({ timeout: 20_000 });
  await expect(said(page)).toHaveCount(0);
  await apply(page);
  expect(await stored()).toEqual({ ...before, ...written });
};

// A preview whose answers are held until after `edit` is never shown.
const editDuringDrops = async (page, { start = 'Preview', running, edit }) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route(/\/api\/v1\//, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await button(page, start).click();
  await expect(button(page, running)).toBeVisible();
  await edit();
  release();
  await expect(button(page, start)).toBeEnabled({ timeout: 20_000 });
  await expect(applyButton(page)).toHaveCount(0);
  await expect(said(page)).toBeVisible();
};

test.describe('Respell words', () => {
  const describeChange = async (page) => {
    await open(page, 'respell');
    await page.getByLabel('Find', { exact: true }).fill('kai');
    await page.getByLabel('Replace with').fill('koi');
  };
  const cases = {
    'the text to find': [
      (page) => page.getByLabel('Find', { exact: true }).fill('pele'),
      { text: 'kai koi kai kain koi' },
    ],
    'the match': [
      (page) => choose(page, page.getByRole('combobox'), 'is exactly (same case)'),
      { text: 'koi pele koi kain pele', form: 'koi' },
    ],
    'the replacement': [
      (page) => page.getByLabel('Replace with').fill('kei'),
      { text: 'kei pele kei kein pele', form: 'kei' },
    ],
    'morpheme forms': [
      (page) => page.getByLabel('Also respell morpheme forms').uncheck(),
      { text: 'koi pele koi koin pele' },
    ],
    'lexicon entries': [
      (page) => page.getByLabel('Also respell lexicon entries').check(),
      {
        text: 'koi pele koi koin pele',
        form: 'koi',
        entries: [
          ['koi', 'moa', 'pele'],
          ['nima', 'tolu'],
        ],
      },
    ],
  };
  for (const [what, [edit, written]] of Object.entries(cases))
    test(`changing ${what} drops the preview`, async ({ page }) => {
      await describeChange(page);
      await button(page, 'Preview').click();
      await editDrops(page, { previewed: 'Apply 3 changes', edit: () => edit(page), written });
    });

  test('an edit taken back does not bring the preview back', async ({ page }) => {
    await describeChange(page);
    await button(page, 'Preview').click();
    await editDrops(page, {
      previewed: 'Apply 3 changes',
      edit: async () => {
        await page.getByLabel('Replace with').fill('koin');
        await page.getByLabel('Replace with').fill('koi');
      },
      written: { text: 'koi pele koi koin pele', form: 'koi' },
    });
  });

  test('an edit while the preview runs keeps it off the screen', async ({ page }) => {
    await describeChange(page);
    await editDuringDrops(page, {
      running: 'Searching…',
      edit: () => page.getByLabel('Replace with').fill('kei'),
    });
  });
});

test.describe('Re-analyze a word', () => {
  const start = 'Find occurrences';
  const describeChange = async (page) => {
    await open(page, 'reanalyze');
    await page.getByLabel('Word form').fill('kai');
  };

  test('changing the word form drops the occurrences', async ({ page }) => {
    await describeChange(page);
    await button(page, start).click();
    await editDrops(page, {
      previewed: 'Apply 1 change',
      edit: () => page.getByLabel('Word form').fill('pele'),
      start,
      written: { gloss: ['and', 'lava', 'also', '', 'lava'] },
    });
  });

  test('the analysis picked in the preview is the one written', async ({ page }) => {
    await describeChange(page);
    await button(page, start).click();
    await expect(button(page, 'Apply 1 change')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('radio').nth(1).check();
    await apply(page);
    expect((await stored()).gloss).toEqual(['also', 'lava', 'also', '', 'fire']);
  });

  test('an edit while the preview runs keeps it off the screen', async ({ page }) => {
    await describeChange(page);
    await editDuringDrops(page, {
      start,
      running: 'Searching…',
      edit: () => page.getByLabel('Word form').fill('pele'),
    });
  });
});

test.describe('Merge lexicon entries', () => {
  const tick = (page, form) => page.getByLabel(`Merge ${form}`, { exact: true });
  const keep = (page, n) => page.getByRole('radio').nth(n);
  // kai is ticked first, so it is the one kept.
  const describeChange = async (page) => {
    await open(page, 'merge');
    await tick(page, 'kai').check({ timeout: 20_000 });
    await tick(page, 'pele').check();
  };
  const second = ['nima', 'tolu'];
  const cases = {
    'the ticked entries': [(page) => tick(page, 'moa').check(), { entries: [['kai'], second] }],
    'the survivor': [(page) => keep(page, 2).check(), { entries: [['moa', 'pele'], second] }],
    'the entries listed': [
      (page) => page.getByLabel('Find entries').fill('pel'),
      { entries: [['kai', 'moa'], second] },
    ],
    'the vocabulary': [(page) => choose(page, page.getByRole('combobox'), 'Second lexicon'), null],
  };
  for (const [what, [edit, written]] of Object.entries(cases))
    test(`changing ${what} drops the preview`, async ({ page }) => {
      await describeChange(page);
      await button(page, 'Preview').click();
      await editDrops(page, { previewed: 'Apply 1 change', edit: () => edit(page), written });
    });

  test('an edit while the preview runs keeps it off the screen', async ({ page }) => {
    await describeChange(page);
    await editDuringDrops(page, {
      running: 'Counting links…',
      edit: () => keep(page, 2).check(),
    });
  });
});

test.describe('Update from a spreadsheet', () => {
  // The two `kai` as Search downloads them, coded as a person would.
  const sheet = async (page, name, coding, status) => {
    const q = encodeURIComponent('w[form="kai"]');
    await page.goto(`/#/projects/${projectId}?tab=search&q=${q}`);
    await expect(page.getByText('2 hits in 1 sentence in 1 document')).toBeVisible({
      timeout: 20_000,
    });
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download CSV' }).click(),
    ]);
    const [header, ...rows] = parseDelimited(readFileSync(await file.path(), 'utf8'), ',').map(
      (r) => r.cells,
    );
    rows.forEach((r, i) => {
      r[header.indexOf('Coding')] = coding[i];
      r[header.indexOf('Status')] = status[i];
    });
    const text = [header, ...rows]
      .map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    return { name, mimeType: 'text/csv', buffer: Buffer.from(text) };
  };
  const upload = async (page, file) => {
    await page.getByTestId('sheet-file').setInputFiles(file);
    await expect(page.getByText(`${file.name} · 2 rows`)).toBeVisible();
  };
  const writeTo = (page, column, field) =>
    choose(page, page.getByRole('combobox', { name: `Write ${column} to` }), field);
  const describeChange = async (page) => {
    const first = await sheet(page, 'first.csv', ['TP', 'FP'], ['done', 'open']);
    await open(page, 'sheet');
    await upload(page, first);
    await writeTo(page, 'Coding', 'Coding (word)');
    return first;
  };
  const cases = {
    'where a column goes': [
      (page) => writeTo(page, 'Coding', 'Status (word)'),
      { status: ['TP', '', 'FP', '', ''] },
    ],
    'a second column': [
      (page) => writeTo(page, 'Status', 'Status (word)'),
      { coding: ['TP', '', 'FP', '', ''], status: ['done', '', 'open', '', ''] },
    ],
    'the only column to Leave out': [(page) => writeTo(page, 'Coding', 'Leave out'), null],
    'the file': [
      async (page, first) => {
        // Another file of the same name.
        const buffer = Buffer.from(String(first.buffer).replace('"TP"', '"XX"'));
        await upload(page, { ...first, buffer });
        await expect(applyButton(page)).toHaveCount(0);
        await writeTo(page, 'Coding', 'Coding (word)');
      },
      { coding: ['XX', '', 'FP', '', ''] },
    ],
    'the file to none': [(page) => button(page, 'Remove').click(), null],
  };
  for (const [what, [edit, written]] of Object.entries(cases))
    test(`changing ${what} drops the preview`, async ({ page }) => {
      const first = await describeChange(page);
      await button(page, 'Preview').click();
      await editDrops(page, {
        previewed: 'Apply 2 changes',
        edit: () => edit(page, first),
        written,
      });
    });

  test('an edit while the preview runs keeps it off the screen', async ({ page }) => {
    await describeChange(page);
    await editDuringDrops(page, {
      running: 'Reading…',
      edit: () => writeTo(page, 'Status', 'Status (word)'),
    });
  });
});
