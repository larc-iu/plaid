import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import {
  newElanProject,
  openWizard,
  chooseFiles,
  toTable,
  importAll,
  becomes,
  menus,
  structure,
  structureTab,
  toStructure,
} from './elanWizard.js';

// A batch of .eaf files that differ: the sentence tier is "Phrase" in two
// files and "utterance" in a third, and `w` divides the sentences into words
// in some files and is missing in others. One tab for each structure of
// tiers, one setting for each tier, whatever file it is in. Through the
// import, into a new project and then into the same one again, every file is
// imported. A file that will import
// with no sentences is named before the import, which goes ahead. The
// projects are deleted afterwards.

const eaf = (sentences, w = null) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wTier =
    w === 'words'
      ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="words" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'amigos', 'w1')}</TIER>`
      : w === 'field'
        ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="free" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hello friends')}</TIER>`
        : '';
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="${sentences}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
${wTier}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });

// Two top tiers, ID and Pause, Pause left blank in one file: one tree shape,
// in which Pause is set to the sentences and ID to a value of each.
const pauses = (values) => {
  const slots = values
    .map(
      (_, i) =>
        `<TIME_SLOT TIME_SLOT_ID="t${i}a" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="t${i}b" TIME_VALUE="${i * 1000 + 900}"/>`,
    )
    .join('');
  const tier = (id, vs) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${vs
      .map(
        (v, i) =>
          `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}${i}" TIME_SLOT_REF1="t${i}a" TIME_SLOT_REF2="t${i}b"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
      )
      .join('')}</TIER>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${tier('ID', ['1', '2'])}
${tier('Pause', values)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);
};

const projectIds = [];

test.afterAll(async () => {
  for (const id of projectIds) {
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test('files whose tiers differ are each shown, and every file is imported', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  const projectId = await newElanProject(page, `elan differing ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('a.eaf', eaf('Phrase', 'words')),
    file('b.eaf', eaf('Phrase')),
    file('c.eaf', eaf('utterance')),
  ]);
  await toTable(page, ['Phrase', 'utterance'], { w: 'words' });
  // One tab for each structure, its drawing alone shown, each done.
  await expect(page.getByRole('tab')).toHaveCount(3);
  await expect(page.locator('[data-structure]')).toHaveCount(1);
  for (const i of [1, 2, 3]) {
    await toStructure(page, i);
    await expect(structureTab(page, i)).toContainText('Done');
    await expect(menus(page, 'Phrase').or(menus(page, 'utterance'))).toHaveValue('sentences');
  }
  await expect(page.getByText(/^3 documents · 3 sentences/)).toBeVisible();
  await importAll(page, 3);
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['a', 'b', 'c']);

  // Added to the project: the same differences.
  await openWizard(page, projectId);
  await chooseFiles(page, [file('d.eaf', eaf('Phrase', 'words')), file('e.eaf', eaf('utterance'))]);
  await toTable(page, ['Phrase', 'utterance'], { w: 'words' });
  await expect(page.getByText(/^2 documents · 2 sentences/)).toBeVisible();
  await importAll(page, 2);
  expect((await client.projects.listDocuments(projectId)).map((d) => d.name).sort()).toEqual([
    'a',
    'b',
    'c',
    'd',
    'e',
  ]);
});

test('a file that will import with no sentences is named before the import, which goes ahead', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan no sentences ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('x.eaf', pauses(['uh', 'um', 'hm'])),
    file('y.eaf', pauses(['ah', 'oh', 'eh'])),
    file('z.eaf', pauses(['', '', ''])),
  ]);
  await toTable(page, ['Pause']);
  await becomes(page, 'ID').selectOption('onSentence');
  // Said outside the fold: the file imports as an empty document.
  await page.getByRole('button', { name: '1 file without sentences' }).click();
  await expect(page.getByRole('complementary').getByText('z.eaf', { exact: true })).toBeVisible();
  await importAll(page, 3);
  const docs = await makeClient().projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['x', 'y', 'z']);
});

// Two files shaped as two DoReCo corpora are, made up: sentences `ref` in
// time with `tx` and `ft` on them and words `wd` in time under them. Under the
// words, s.eaf has a tier of single sounds `ph` only, and m.eaf has morphemes
// `mb` in time with `gl` on them and its `ph` under the morphemes.
const timed = (withMorphs) => {
  const words = [
    [
      'los',
      0,
      800,
      [
        ['lo', 'the'],
        ['-s', 'PL'],
      ],
    ],
    [
      'perros',
      1000,
      2000,
      [
        ['perro', 'dog'],
        ['-s', 'PL'],
      ],
    ],
  ];
  const slots = [];
  const tiers = { ref: [], tx: [], ft: [], wd: [], mb: [], gl: [], ph: [] };
  let id = 0;
  const span = (tier, from, to, value) => {
    const a = `a${++id}`;
    slots.push(
      `<TIME_SLOT TIME_SLOT_ID="${a}s" TIME_VALUE="${from}"/><TIME_SLOT TIME_SLOT_ID="${a}e" TIME_VALUE="${to}"/>`,
    );
    tiers[tier].push(
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${a}" TIME_SLOT_REF1="${a}s" TIME_SLOT_REF2="${a}e"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    );
    return a;
  };
  const on = (tier, of, value) =>
    tiers[tier].push(
      `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a${++id}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
    );
  const sounds = (text, from, to) => {
    const letters = [...text.replace('-', '')];
    const step = Math.floor((to - from) / letters.length);
    letters.forEach((l, i) => span('ph', from + i * step, from + (i + 1) * step, l));
  };
  const ref = span('ref', 0, 2000, '1');
  on('tx', ref, 'los perros');
  on('ft', ref, 'the dogs');
  for (const [form, from, to, morphs] of words) {
    span('wd', from, to, form);
    if (!withMorphs) {
      sounds(form, from, to);
      continue;
    }
    const half = Math.floor((to - from) / 2);
    morphs.forEach(([m, g], i) => {
      const [a, b] = [from + i * half, i ? to : from + half];
      on('gl', span('mb', a, b, m), g);
      sounds(m, a, b);
    });
  }
  const tier = (t, parent) =>
    `<TIER TIER_ID="${t}" LINGUISTIC_TYPE_REF="${t}"${parent ? ` PARENT_REF="${parent}"` : ''}>${tiers[t].join('')}</TIER>`;
  const type = (t, c) =>
    `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${t}" TIME_ALIGNABLE="${!c || c === 'Included_In'}"${c ? ` CONSTRAINTS="${c}"` : ''}/>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.join('')}</TIME_ORDER>
${tier('ref')}${tier('tx', 'ref')}${tier('ft', 'ref')}${tier('wd', 'ref')}
${withMorphs ? `${tier('mb', 'wd')}${tier('gl', 'mb')}${tier('ph', 'mb')}` : tier('ph', 'wd')}
${type('ref')}${type('tx', 'Symbolic_Association')}${type('ft', 'Symbolic_Association')}${type('wd', 'Included_In')}${type('mb', 'Included_In')}${type('ph', 'Included_In')}${type('gl', 'Symbolic_Association')}
</ANNOTATION_DOCUMENT>`);
};

test('two kinds of file that differ under the words each get their own morphemes, and import together', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan under the words ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [file('s.eaf', timed(false)), file('m.eaf', timed(true))]);
  await toTable(page, ['ref']);
  // A tier in time under another is not chosen: wd set to the words, mb to
  // the morphemes, and the rest left out in one step.
  // Each file its own structure, each drawn in its tab.
  await expect(structure(page, 1, 2).getByLabel('File', { exact: true })).toHaveValue('s.eaf');
  await becomes(page, 'wd').selectOption('words');
  await toStructure(page, 2);
  await expect(structure(page, 2, 2).getByLabel('File', { exact: true })).toHaveValue('m.eaf');
  await expect(becomes(page, 'wd')).toHaveValue('words');
  await becomes(page, 'mb').selectOption('morphemes');
  // gl, under the morphemes, is assigned by no preset (2026-12-21).
  await expect(becomes(page, 'gl')).toHaveValue('');
  await becomes(page, 'gl').selectOption('onMorpheme');
  // ph is under the words in one and under the morphemes in the other: two
  // tiers, each left out at the foot of its own pattern. The button leaves
  // out this pattern's tiers and goes to the next pattern open.
  await page.getByRole('button', { name: /^Leave out \d+ unassigned, go to pattern 1$/ }).click();
  await expect(structureTab(page, 1)).toHaveAttribute('aria-selected', 'true');
  await expect(becomes(page, 'ph')).toHaveValue('');
  await page.getByRole('button', { name: /^Leave out \d+ unassigned$/ }).click();
  await expect(becomes(page, 'ph')).toHaveValue('out');
  await expect(page.locator('[data-leave-out]')).toHaveCount(0);
  await toStructure(page, 2);
  await expect(becomes(page, 'ph')).toHaveValue('out');
  await importAll(page, 2);
  const client = makeClient();
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['m', 's']);
  // m.eaf's four morphemes, and none for s.eaf.
  const morphemesOf = async (name) => {
    const doc = await client.documents.get(docs.find((d) => d.name === name).id, true);
    const layer = doc.textLayers
      .flatMap((t) => t.tokenLayers)
      .find((l) => roleOf(l) === 'morpheme');
    return (layer?.tokens ?? []).length;
  };
  expect(await morphemesOf('m')).toBe(4);
  expect(await morphemesOf('s')).toBe(0);
});

test('a tier of one file alone is in a structure of its own, a tab with its file count', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan one file's tier ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('a.eaf', eaf('Phrase')),
    file('b.eaf', eaf('Phrase')),
    file('c.eaf', eaf('Phrase', 'field')),
  ]);
  await toTable(page, ['Phrase']);
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(structureTab(page, 1)).toContainText('2 files');
  await expect(structureTab(page, 2)).toContainText('1 file');
  // The tab says the file count, the drawing does not say it again.
  await expect(structure(page, 1, 2).getByText('2 files', { exact: true })).toHaveCount(0);
  await toStructure(page, 2);
  const own = structure(page, 2, 2);
  await expect(own.getByLabel('File')).toHaveValue('c.eaf');
  await expect(
    own.locator('[data-row-name="w"]').getByText('hello friends', { exact: true }),
  ).toBeVisible();
});

test('a setting made in one tab shows in every tab, in the counts and in each In Plaid', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan two drawings ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('a.eaf', eaf('Phrase', 'words')),
    file('b.eaf', eaf('Phrase')),
    file('c.eaf', eaf('Phrase', 'field')),
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // Three structures: w divides Phrase in a and is one to one with it in
  // c, so they are two tiers, each with a setting of its own.
  const [one, two, three] = [1, 2, 3].map((i) => structure(page, i, 3));
  await expect(one).toBeVisible();
  // The tab shown is the one selected, on arrival, after a click and after
  // the button to the next structure.
  await expect(structureTab(page, 1)).toHaveAttribute('aria-selected', 'true');
  await expect(structureTab(page, 1)).toContainText('2 unassigned');
  await expect(structureTab(page, 2)).toContainText('1 unassigned');
  await toStructure(page, 2);
  await expect(two.getByLabel('File')).toHaveValue('b.eaf');
  const phrase = (s) => s.locator('[data-row-name="Phrase"] select[data-becomes]');
  await phrase(two).selectOption('sentences');
  // Phrase set in one structure is set in the others, their counts with it.
  await expect(structureTab(page, 2)).toContainText('Done');
  await expect(structureTab(page, 1)).toContainText('1 unassigned');
  await expect(structureTab(page, 3)).toContainText('Done');
  await expect(two.getByRole('region', { name: 'In Plaid' }).getByText('amigos')).toBeVisible();
  // The one-to-one w is a field of the sentences by the presets, the w
  // that divides them is unassigned.
  await expect(page.getByRole('button', { name: '1 tier unassigned', exact: true })).toBeVisible();
  await expect(page.locator('[data-leave-out]')).toHaveCount(0);
  // Done here, the tab offers the next structure with tiers unassigned.
  await page.locator('[data-next-structure]').click();
  await expect(structureTab(page, 1)).toHaveAttribute('aria-selected', 'true');
  await expect(structureTab(page, 2)).toHaveAttribute('aria-selected', 'false');
  await expect(phrase(one)).toHaveValue('sentences');
  // Both are "w under Phrase" on screen: a tab shows one of them.
  const words = one.getByLabel('Destination for w under Phrase', { exact: true });
  const free = three.getByLabel('Destination for w under Phrase', { exact: true });
  await expect(words).toHaveValue('');
  await words.selectOption('words');
  await expect(structureTab(page, 1)).toContainText('Done');
  // None left: no next structure, the Import card is what is offered.
  await expect(page.locator('[data-next-structure]')).toHaveCount(0);
  await toStructure(page, 3);
  await expect(phrase(three)).toHaveValue('sentences');
  await expect(free).toHaveValue('onSentence');
  await free.selectOption('onWord');
  await toStructure(page, 1);
  await expect(words).toHaveValue('words');
  await toStructure(page, 3);
  await free.selectOption('onSentence');
  await expect(three.getByLabel('Field name for w under Phrase', { exact: true })).toHaveValue('w');
  await expect(page.getByText(/^3 documents · 3 sentences/)).toBeVisible();
  await expect(
    three.getByRole('region', { name: 'In Plaid' }).getByText('hello friends'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /tiers? unassigned$/ })).toHaveCount(0);
});

test('In Plaid folds to its title line and opens again', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan fold ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [file('a.eaf', eaf('Phrase', 'words'))]);
  await toTable(page, ['Phrase'], { w: 'words' });
  const plaid = page.locator('[data-structure="1"]');
  const open = await plaid.boundingBox();
  await page.getByRole('button', { name: 'Hide preview' }).click();
  expect((await plaid.boundingBox()).height).toBeLessThan(open.height);
  await expect(page.getByRole('button', { name: 'Show preview' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(
    plaid.getByRole('region', { name: 'In Plaid' }).getByText('amigos', { exact: true }),
  ).toBeVisible();
});
