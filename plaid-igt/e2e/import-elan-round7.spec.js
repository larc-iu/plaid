import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, importAll, newElanProject } from './elanWizard.js';

// The hunters' own walks of role-play round 6 (RP21 to RP24), in their
// order of clicks, on synthetic files of the real files' shapes: a novice
// sets the first tier they see to Sentences. Each project is deleted
// afterwards.

const ids = [];
test.afterAll(async () => {
  for (const id of ids) {
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

// An .eaf of `body`, its time slots `ms` (t0, t1, ... in that order).
const eaf = (ms, body) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${ms.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="t${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="tsub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sym" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<CONSTRAINT STEREOTYPE="Time_Subdivision"/><CONSTRAINT STEREOTYPE="Symbolic_Subdivision"/><CONSTRAINT STEREOTYPE="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
const al = (id, a, b, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${a}" TIME_SLOT_REF2="t${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const rf = (id, ref, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${ref}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const tier = (id, type, anns, parent) =>
  `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${anns.join('')}</TIER>`;

// ELAN_ASSIST_SHOTS names a folder for screenshots, as in the assistant spec.
const shots = process.env.ELAN_ASSIST_SHOTS || null;
const shoot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

const docsOf = async (projectId) => {
  const client = makeClient();
  const docs = await client.projects.listDocuments(projectId);
  return Promise.all(
    docs.map(async (d) => {
      const raw = await client.documents.get(d.id, true);
      const [tl] = raw.textLayers;
      const chars = [...tl.text.body];
      const layer = (role) => tl.tokenLayers.find((l) => roleOf(l) === role);
      const of = (role) =>
        (layer(role)?.tokens ?? [])
          .slice()
          .sort((a, b) => a.begin - b.begin)
          .map((x) => chars.slice(x.begin, x.end).join('').trim());
      const json = JSON.stringify(raw);
      return { name: d.name, raw, of, json };
    }),
  );
};

test('RP21 H1 to H3: the transcription under the ids, set to Sentences after them, swaps with them, and its gloss line and a top tier on their times are kept', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newElanProject(page, `round7 myaamia ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'myaamia.eaf',
      mimeType: 'application/xml',
      buffer: eaf(
        [0, 1800, 2100, 3600],
        [
          tier('ref@SP1', 'top', [al('r1', 0, 1, 'U1'), al('r2', 2, 3, 'U2')]),
          tier('orth@SP1', 'sub', [rf('o1', 'r1', 'ama maka'), rf('o2', 'r2', 'buru')], 'ref@SP1'),
          tier(
            'morph@SP1',
            'sub',
            [rf('m1', 'o1', 'ama  maka'), rf('m2', 'o2', 'bur-u')],
            'orth@SP1',
          ),
          tier(
            'gloss@SP1',
            'sub',
            [rf('g1', 'm1', 'dog  eat'), rf('g2', 'm2', 'eat-NPST')],
            'morph@SP1',
          ),
          tier(
            'trans-en@SP1',
            'sym',
            [rf('e1', 'r1', 'The dog eats.'), rf('e2', 'r2', 'It eats.')],
            'ref@SP1',
          ),
          tier('psych@SP1', 'top', [al('p1', 0, 1, 'F0 180'), al('p2', 2, 3, 'F0 175')]),
        ].join('\n'),
      ),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // The transcription is a row of its own, not folded away (rule E).
  await expect(becomes(page, 'orth')).toBeVisible();
  // The first row the novice sees, then the transcription in its own menu.
  await becomes(page, 'ref').selectOption('sentences');
  await becomes(page, 'orth').selectOption('sentences');
  await expect(becomes(page, 'ref')).toHaveValue('onSentence');
  await expect(page.getByText('ref is now on every sentence.')).toBeVisible();
  // H3: the top tier on the sentences' times is offered On every sentence.
  await becomes(page, 'psych').selectOption('onSentence');
  // H2: the morph line on each sentence, and its gloss line with it.
  await becomes(page, 'morph').selectOption('onSentence');
  await becomes(page, 'gloss').selectOption('onSentence');
  await becomes(page, 'trans-en').selectOption('onSentence');
  await importAll(page, 1);
  const [doc] = await docsOf(id);
  expect(doc.of('sentence')).toEqual(['ama maka', 'buru']);
  for (const v of ['U1', 'U2', 'F0 180', 'F0 175', 'dog  eat', 'eat-NPST', 'The dog eats.'])
    expect(doc.json).toContain(v);
});

test('RP21 H4: a morpheme tier with no word tier says why it is not Morphemes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newElanProject(page, `round7 sample3 ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'sample3.eaf',
      mimeType: 'application/xml',
      buffer: eaf(
        [0, 1000, 1500, 2500],
        [
          tier('text', 'top', [al('s1', 0, 1, 'nkjaa=n'), al('s2', 2, 3, 'uja=tu')]),
          tier(
            'morph',
            'sub',
            [
              rf('m1', 's1', 'nkjaa'),
              rf('m2', 's1', '=n', 'm1'),
              rf('m3', 's2', 'uja'),
              rf('m4', 's2', '=tu', 'm3'),
            ],
            'text',
          ),
          tier(
            'gloss',
            'sym',
            [
              rf('g1', 'm1', 'old'),
              rf('g2', 'm2', 'TOP'),
              rf('g3', 'm3', 'father'),
              rf('g4', 'm4', 'too'),
            ],
            'morph',
          ),
        ].join('\n'),
      ),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'text').selectOption('sentences');
  await expect(page.getByText('Morphemes need a tier of words above them.')).toBeVisible();
  await expect(becomes(page, 'morph').locator('option[value="morphemes"]')).toHaveCount(0);
});

test('RP21 H5 and H6: a translation a few ms off the sentences keeps each value, joins two in one sentence, names the one over two sentences, and a title among pause marks is on the document', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newElanProject(page, `round7 beja ${Date.now()}`);
  ids.push(id);
  // Sentences 0-1000, 1000-2000, 2000-3000, 3000-4000. Mft: one on the
  // first a few ms off, a pause mark and a translation in the second, one
  // over the third and fourth. A title between two pause marks.
  await chooseFiles(page, [
    {
      name: 'beja.eaf',
      mimeType: 'application/xml',
      buffer: eaf(
        [0, 200, 1000, 1012, 1300, 2000, 3000, 3800, 4000, 4010],
        [
          tier('ref@MA', 'top', [
            al('r1', 0, 2, 'one'),
            al('r2', 2, 5, 'two'),
            al('r3', 5, 6, 'three'),
            al('r4', 6, 8, 'four'),
          ]),
          tier('Mft@SP', 'top', [
            al('f1', 0, 3, 'Hamad Mouthful'),
            al('f2', 3, 4, '&lt;p:&gt;'),
            al('f3', 4, 5, 'while tiptoeing'),
            al('f4', 5, 9, 'he does not look for other wood'),
          ]),
          tier('title', 'top', [
            al('h1', 0, 1, '&lt;p:&gt;'),
            al('h2', 1, 7, 'pearstory01'),
            al('h3', 7, 8, '&lt;p:&gt;'),
          ]),
        ].join('\n'),
      ),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'ref').selectOption('sentences');
  await becomes(page, 'Mft').selectOption('onSentence');
  await expect(page.getByText('1 value not within one sentence, not imported.')).toBeVisible();
  // RP25 M1: the value in no sentence can be found.
  await expect(page.getByRole('button', { name: 'Show one', exact: true })).toHaveCount(1);
  await expect(becomes(page, 'title').locator('option[value="onDocument"]')).toHaveCount(1);
  await becomes(page, 'title').selectOption('onDocument');
  // RP25 H1, rule O: every value of the title tier in one field, a field
  // name box, and In Plaid shows it.
  await expect(page.getByText('3 values in one field, each on a line of its own.')).toBeVisible();
  await expect(page.getByLabel('Field name for title', { exact: true })).toHaveValue('title');
  await expect(
    page.getByRole('region', { name: 'In Plaid' }).getByText('pearstory01'),
  ).toBeVisible();
  await shoot(page, 'r9-beja-title-doc');
  // RP29 M1: Show one shows the value itself, marked as not imported.
  await page.getByRole('button', { name: 'Show one', exact: true }).click();
  const marked = page.locator('[data-marked]');
  await expect(marked).toHaveCount(1);
  await expect(marked).toBeVisible();
  await expect(marked).toHaveAttribute('title', /: not imported$/);
  await importAll(page, 1);
  const [doc] = await docsOf(id);
  expect(doc.json).toContain('Hamad Mouthful');
  // RP25 M2: the pause mark is not joined into the translation.
  expect(doc.json).toContain('while tiptoeing');
  expect(doc.json).not.toContain('<p:> while tiptoeing');
  expect(doc.json).toContain('<p:>\\npearstory01\\n<p:>');
  expect(doc.json).not.toContain('he does not look for other wood');
});

test('RP23 H1: a tier of no speaker over two speakers’ turns keeps every value of both, with no holder to pick', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newElanProject(page, `round7 two speakers ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'S1-at.eaf',
      mimeType: 'application/xml',
      buffer: eaf(
        [500, 2000, 2500, 4000, 4500, 5500],
        [
          tier('utterance@Ana', 'top', [al('a1', 0, 1, 'hola Ben'), al('a2', 4, 5, 'bien')]),
          tier('utterance@Ben', 'top', [al('b1', 2, 3, 'como estas Ana')]),
          tier('trans', 'top', [
            al('x1', 0, 1, 'hello Ben'),
            al('x2', 2, 3, 'how are you Ana'),
            al('x3', 4, 5, 'fine'),
          ]),
        ].join('\n'),
      ),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'utterance').first().selectOption('sentences');
  for (const menu of await becomes(page, 'utterance').all()) {
    if ((await menu.inputValue()) === '') await menu.selectOption('sentences');
  }
  await becomes(page, 'trans').selectOption('onSentence');
  await expect(page.getByLabel('Tier holding trans', { exact: true })).toHaveCount(0);
  await importAll(page, 1);
  const [doc] = await docsOf(id);
  for (const v of ['hello Ben', 'how are you Ana', 'fine']) expect(doc.json).toContain(v);
});

test('RP24 H1 and H2: an empty word tier in one file leaves its words from the text, and a gloss on the very times of the signs is On every word', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newElanProject(page, `round7 news ${Date.now()}`);
  ids.push(id);
  const news = (words, gloss) =>
    eaf(
      [0, 1000, 2000, 500],
      [
        tier('Utterance', 'top', [al('u1', 0, 1, 'uno dos'), al('u2', 1, 2, 'tres')]),
        tier(
          'Word',
          'tsub',
          words ? [al('w1', 0, 3, 'uno'), al('w2', 3, 1, 'dos'), al('w3', 1, 2, 'tres')] : [],
          'Utterance',
        ),
        tier(
          'Gloss',
          'top',
          gloss ? [al('g1', 0, 3, 'one'), al('g2', 3, 1, 'two'), al('g3', 1, 2, 'three')] : [],
        ),
      ].join('\n'),
    );
  await chooseFiles(page, [
    { name: 'news-a.eaf', mimeType: 'application/xml', buffer: news(true, true) },
    { name: 'news-n1.eaf', mimeType: 'application/xml', buffer: news(false, false) },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'Utterance').first().selectOption('sentences');
  await becomes(page, 'Word').first().selectOption('words');
  // H2: on the words' very times, a value on each word, never words again.
  const gloss = becomes(page, 'Gloss').first();
  await expect(gloss.locator('option[value="onWord"]')).toHaveCount(1);
  await expect(gloss.locator('option[value="words"]')).toHaveCount(0);
  await gloss.selectOption('onWord');
  await importAll(page, 2);
  const docs = await docsOf(id);
  const a = docs.find((d) => d.name.includes('news-a'));
  const n1 = docs.find((d) => d.name.includes('news-n1'));
  expect(a.of('word')).toEqual(['uno', 'dos', 'tres']);
  expect(a.json).toContain('three');
  // H1: the file whose Word tier is empty has its words from the text.
  expect(n1.of('word')).toEqual(['uno', 'dos', 'tres']);
});
