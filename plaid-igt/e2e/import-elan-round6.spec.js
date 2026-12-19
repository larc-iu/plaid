import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, importAll, newElanProject, newPraatProject } from './elanWizard.js';
import { ROLES } from '@larc-iu/plaid-client';

// The hunters' own walks of role-play round 5 (RP17 to RP20), on synthetic
// files of their shapes: a word in a pause is not imported and is named on
// its row while the other words are (RP19 H1), a tier two speakers'
// sentences could hold waits for its holder (RP19 H4), each speaker read
// from a tier name has a tick box on the Overview and unticked is no
// speaker (RP18 H2, H3), a title tier is a field of the document (RP17 H3),
// and a transcription with one annotation per id is the sentences with the
// ids on every sentence (RP17 H1). Each project is deleted afterwards.

const grid = (tiers, end = 6) =>
  Buffer.from(
    [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      String(end),
      '<exists>',
      String(tiers.length),
      ...tiers.flatMap(([name, ivs]) => {
        const all = [];
        let at = 0;
        for (const [b, e, x] of ivs) {
          if (b > at) all.push([at, b, '']);
          all.push([b, e, x]);
          at = e;
        }
        if (at < end) all.push([at, end, '']);
        return [
          '"IntervalTier"',
          `"${name}"`,
          '0',
          String(end),
          String(all.length),
          ...all.flatMap(([b, e, x]) => [String(b), String(e), `"${x}"`]),
        ];
      }),
    ].join('\n'),
  );

const ids = [];
test.afterAll(async () => {
  for (const id of ids) {
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const tokensOf = async (projectId) => {
  const client = makeClient();
  const docs = await client.projects.listDocuments(projectId);
  const raw = await client.documents.get(docs[0].id, true);
  const [tl] = raw.textLayers;
  const chars = [...tl.text.body];
  const of = (role) =>
    (tl.tokenLayers.find((l) => roleOf(l) === role)?.tokens ?? [])
      .slice()
      .sort((a, b) => a.begin - b.begin)
      .map((x) => chars.slice(x.begin, x.end).join('').trim());
  return { raw, of };
};

test('a word in a pause is named on its row and the rest are words, and a tier two speakers could hold waits for its holder', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newPraatProject(page, `round6 times ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'K2-gapword.TextGrid',
      mimeType: 'text/plain',
      buffer: grid([
        [
          'utterance@Ana',
          [
            [0.5, 2.0, 'uno dos tres'],
            [3.0, 4.5, 'cuatro cinco'],
          ],
        ],
        [
          'words@Ana',
          [
            [0.5, 1.0, 'uno'],
            [1.0, 1.5, 'dos'],
            [1.5, 2.0, 'tres'],
            [2.4, 2.8, 'eh'],
            [3.0, 3.8, 'cuatro'],
            [3.8, 4.5, 'cinco'],
          ],
        ],
        ['laugh', [[1.2, 1.4, 'risa']]],
        ['utterance@Ben', [[1.0, 2.0, 'ya']]],
      ]),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'utterance').first().selectOption('sentences');
  for (const menu of await becomes(page, 'utterance').all()) {
    if ((await menu.inputValue()) === '') await menu.selectOption('sentences');
  }
  await becomes(page, 'words').selectOption('words');
  await expect(page.getByText('1 value in no sentence, not imported.')).toBeVisible();
  await becomes(page, 'laugh').selectOption('onSentence');
  // Two speakers' sentences hold it: not chosen until one is picked.
  const holder = page.getByLabel('Tier holding laugh', { exact: true });
  await expect(holder).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Import 1 document', exact: true })).toBeDisabled();
  const options = await holder
    .locator('option')
    .evaluateAll((os) => os.filter((o) => o.value).map((o) => o.value));
  await holder.selectOption(options[0]);
  await importAll(page, 1);
  const { of } = await tokensOf(id);
  expect(of('word')).toEqual(expect.arrayContaining(['uno', 'dos', 'tres', 'cuatro', 'cinco']));
  expect(of('word')).not.toContain('eh');
});

const al = (id, a, b, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${a}" TIME_SLOT_REF2="t${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const rf = (id, ref, v) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${ref}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const eaf = (body) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1200"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/></TIME_ORDER>
${body}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sym" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<CONSTRAINT STEREOTYPE="Symbolic_Subdivision"/><CONSTRAINT STEREOTYPE="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);

test('a transcription with one annotation per id is the sentences, a title is on the document, and a speaker from a name can be unticked', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newElanProject(page, `round6 shapes ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'myaamia.eaf',
      mimeType: 'application/xml',
      buffer:
        eaf(`<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="top">${al('r1', 0, 1, 'U1')}${al('r2', 2, 3, 'U2')}</TIER>
<TIER TIER_ID="orth" LINGUISTIC_TYPE_REF="sub" PARENT_REF="ref">${rf('o1', 'r1', 'ama maka')}${rf('o2', 'r2', 'buru')}</TIER>
<TIER TIER_ID="trans@en" LINGUISTIC_TYPE_REF="sym" PARENT_REF="ref">${rf('e1', 'r1', 'the dog eats')}${rf('e2', 'r2', 'it eats')}</TIER>
<TIER TIER_ID="title" LINGUISTIC_TYPE_REF="top">${al('h1', 0, 3, 'The dog')}</TIER>`),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // One line for the speakers read from names: "en" is no speaker.
  const en = page.getByRole('checkbox', { name: 'en', exact: true });
  await expect(en).toBeChecked();
  await en.uncheck();
  await expect(en).not.toBeChecked();
  // The ids first, as the first row, then the transcription in its own
  // menu: the two swap (the owner's rule E).
  await becomes(page, 'ref').selectOption('sentences');
  await becomes(page, 'orth').selectOption('sentences');
  await expect(becomes(page, 'ref')).toHaveValue('onSentence');
  await expect(page.getByText('ref is now on every sentence.')).toBeVisible();
  await becomes(page, 'trans@en').selectOption('onSentence');
  await becomes(page, 'title').selectOption('onDocument');
  await expect(page.getByText(/speakers?: en/)).toHaveCount(0);
  await importAll(page, 1);
  const { raw, of } = await tokensOf(id);
  expect(of('sentence')).toEqual(['ama maka', 'buru']);
  expect(JSON.stringify(raw.metadata ?? {})).toContain('The dog');
});

test('a pause mark among a Times only tier’s segments is skipped and counted on its row, and the other segments keep their times', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newPraatProject(page, `round7 word times ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'pause.TextGrid',
      mimeType: 'text/plain',
      buffer: grid([
        ['tx', [[0.5, 2.0, 'uno dos tres']]],
        [
          'wd',
          [
            [0.5, 0.7, '<p:>'],
            [0.7, 1.0, 'uno'],
            [1.0, 1.5, 'dos'],
            [1.5, 2.0, 'tres'],
          ],
        ],
      ]),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'tx').selectOption('sentences');
  await becomes(page, 'wd').selectOption('times');
  await expect(
    page.getByText('1 segment matches no word of its sentence, not imported.'),
  ).toBeVisible();
  await importAll(page, 1);
  const { raw } = await tokensOf(id);
  const [tl] = raw.textLayers;
  const chars = [...tl.text.body];
  const segments = tl.tokenLayers
    .find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT)
    .tokens.slice()
    .sort((a, b) => a.begin - b.begin)
    .map((t) => [chars.slice(t.begin, t.end).join(''), t.metadata.timeBegin, t.metadata.timeEnd]);
  // The sentence now runs from 0.7 s, its pause at the edge left out.
  expect(segments).toEqual([
    ['uno', 0.7, 1],
    ['dos', 1, 1.5],
    ['tres', 1.5, 2],
  ]);
});
