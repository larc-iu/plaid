import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';
import { openWizard, chooseFiles, importAll } from './elanWizard.js';

// The assistant leads the ELAN wizard: the real IGT assistant on a scripted
// model answers each turn's fill request. Its first answers show before Yes,
// a reply makes a second turn, and Yes with nothing open goes to Review,
// which imports what the turns made. The project is deleted afterwards.

const eaf = ({
  sentence = 'hola amigos',
  words = ['hola', 'amigos'],
  free = 'ft',
  translation = 'hi friends',
} = {}) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${sentence}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="words" PARENT_REF="tx">${words.map((w, i) => ref(`w${i}`, 'a1', w, i ? `w${i - 1}` : null)).join('')}</TIER>
<TIER TIER_ID="${free}" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx">${ref('f1', 'a1', translation)}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

// The turns: the questions are q1 (sentences), q2 (words) and q3 (ft), the
// tiers t1 (tx) and t2 (wd), in each request.
const answer = (args) => ({ calls: [{ name: 'answer', arguments: args }] });
const SCRIPT = [
  answer({
    say: 'Is “hi friends” worth keeping?',
    answers: [
      { question: 'q1', value: 't1' },
      { question: 'q2', value: 't2' },
      { question: 'q3', value: 'skip' },
    ],
  }),
  answer({
    say: 'Then “hi friends” goes in Translation.',
    answers: [
      { question: 'q1', value: 't1' },
      { question: 'q2', value: 't2' },
      { question: 'q3', value: 'sentence field', name: 'Translation' },
    ],
  }),
];

// Two files whose translation tiers are named differently, two layouts: the
// first turn is about a.eaf, a reply changes one answer and keeps the
// rest, and after Yes the next turn is about b.eaf. ELAN_ASSIST_SHOTS names
// a folder for screenshots of the reply turn and the second layout's turn.
const TWO_LAYOUTS = [
  answer({
    say: 'Is “hi friends” worth keeping?',
    answers: [
      { question: 'q1', value: 't1' },
      { question: 'q2', value: 't2' },
      { question: 'q3', value: 'skip' },
    ],
  }),
  answer({
    say: 'Then “hi friends” goes in Translation.',
    answers: [{ question: 'q3', value: 'sentence field', name: 'Translation' }],
  }),
  answer({
    say: 'Does “bye friends” go in Translation too?',
    answers: [{ question: 'q1', value: 'sentence field', name: 'Translation' }],
  }),
];
// One turn over a file with pause marks standing as words: the answers and
// one thing noticed.
const NOTICED = [
  answer({
    say: 'Does the sentence look right?',
    answers: [
      { question: 'q1', value: 't1' },
      { question: 'q2', value: 't2' },
      { question: 'q3', value: 'sentence field', name: 'Translation' },
    ],
    noticed: [{ what: 'Pause marks stand as words', example: '<p:>' }],
  }),
];
const shots = process.env.ELAN_ASSIST_SHOTS || null;
const shoot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

let client;
let userId;
let projectId;

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await assistantProject('elan wizard assistant'));
});

test.afterAll(() => deleteAssistantProject(client, userId, projectId));

test('the assistant leads the ELAN wizard to Review, a reply making a second turn', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  const serviceId = 'igt:assist:e2e-elan';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: SCRIPT,
  });
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.serviceId === serviceId && s.online,
          ),
        { timeout: 90_000, message: () => `the assistant never came online:\n${service.log()}` },
      )
      .toBe(true);
    await page.goto('about:blank');
    await seedAuth(page);
    await openWizard(page, projectId);
    await expect(page.getByLabel('Assistant')).toHaveValue(serviceId);
    await chooseFiles(page, [{ name: 'story.eaf', mimeType: 'text/xml', buffer: eaf() }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();

    const card = page.locator('form');
    await expect(card.getByText('Is “hi friends” worth keeping?')).toBeVisible({
      timeout: 60_000,
    });
    await expect(card.locator('li')).toHaveText(['tx→Sentences', 'wd→Words', 'ft→Skip']);
    const preview = page.getByRole('region', { name: 'Preview' });
    await expect(preview.getByText('amigos', { exact: true })).toBeVisible();
    await expect(preview.getByText('hi friends')).toHaveCount(0);

    await card.getByLabel('Reply').fill('Keep it, it is the translation');
    await card.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(card.getByText('Then “hi friends” goes in Translation.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(card.getByText('Keep it, it is the translation')).toBeVisible();
    await expect(preview.getByText('hi friends')).toBeVisible();
    await card.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(card.locator('h2').first()).toHaveText('Review');

    // Each turn was one forced call of the answer tool, with the reply in
    // the second.
    const asked = service.asked();
    expect(asked).toHaveLength(2);
    expect(asked.every((b) => b.tool_choice?.function?.name === 'answer')).toBe(true);
    expect(JSON.stringify(asked[1].messages)).toContain('Keep it, it is the translation');

    await importAll(page, 1);
    const project = await client.projects.get(projectId);
    const sentenceFields = project.textLayers
      .flatMap((t) => t.tokenLayers)
      .find((l) => roleOf(l) === 'sentence')
      .spanLayers.map((l) => l.name);
    expect(sentenceFields).toContain('Translation');
    expect(sentenceFields).not.toContain('ft');
  } finally {
    await service.stop();
  }
});

test('the assistant takes two layouts one at a time, a reply keeping the answers it does not change', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const serviceId = 'igt:assist:e2e-elan-layouts';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: TWO_LAYOUTS,
  });
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.serviceId === serviceId && s.online,
          ),
        { timeout: 90_000, message: () => `the assistant never came online:\n${service.log()}` },
      )
      .toBe(true);
    await page.goto('about:blank');
    await seedAuth(page);
    await openWizard(page, projectId);
    await page.getByLabel('Assistant').selectOption(serviceId);
    await chooseFiles(page, [
      { name: 'a.eaf', mimeType: 'text/xml', buffer: eaf() },
      {
        name: 'b.eaf',
        mimeType: 'text/xml',
        buffer: eaf({
          sentence: 'adios amigos',
          words: ['adios', 'amigos'],
          free: 'free',
          translation: 'bye friends',
        }),
      },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();

    const card = page.locator('form');
    const preview = page.getByRole('region', { name: 'Preview' });
    await expect(card.getByText('Is “hi friends” worth keeping?')).toBeVisible({
      timeout: 60_000,
    });
    await expect(card.getByText('a.eaf', { exact: true })).toBeVisible();
    await expect(card.locator('li')).toHaveText(['tx→Sentences', 'wd→Words', 'ft→Skip']);

    // The reply turn gives only what changes, and the list keeps the rest.
    await card.getByLabel('Reply').fill('Keep it, it is the translation');
    await card.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(card.getByText('Then “hi friends” goes in Translation.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(card.locator('li')).toHaveText(['tx→Sentences', 'wd→Words', 'ft→Translation']);
    await expect(preview.getByText('hi friends')).toBeVisible();
    await shoot(page, '6-reply-turn');

    // Yes: the next layout, its files named, its sentence in the preview.
    await card.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(card.getByText('Does “bye friends” go in Translation too?')).toBeVisible({
      timeout: 60_000,
    });
    await expect(card.getByText('b.eaf', { exact: true })).toBeVisible();
    await expect(card.locator('li')).toHaveText(['free→Translation']);
    await expect(preview.getByText('adios', { exact: true })).toBeVisible();
    await expect(preview.getByText('Nothing yet.')).toHaveCount(0);
    await shoot(page, '7-second-layout');
    await card.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(card.locator('h2').first()).toHaveText('Review');

    const asked = service.asked();
    expect(asked).toHaveLength(3);
    // The reply's request carries the answers proposed before it.
    expect(JSON.stringify(asked[1].messages)).toContain('proposed');
  } finally {
    await service.stop();
  }
});

test('what the assistant noticed is offered for cleanup, the Assistant tab opening with it in the box', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const serviceId = 'igt:assist:e2e-elan-noticed';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: NOTICED,
  });
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.serviceId === serviceId && s.online,
          ),
        { timeout: 90_000, message: () => `the assistant never came online:\n${service.log()}` },
      )
      .toBe(true);
    await page.goto('about:blank');
    await seedAuth(page);
    await openWizard(page, projectId);
    await page.getByLabel('Assistant').selectOption(serviceId);
    await chooseFiles(page, [
      {
        name: 'pauses.eaf',
        mimeType: 'text/xml',
        buffer: eaf({
          sentence: 'hola &lt;p:&gt; amigos',
          words: ['hola', '&lt;p:&gt;', 'amigos'],
          translation: 'hi friends',
        }),
      },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const card = page.locator('form');
    await expect(card.getByText('Does the sentence look right?')).toBeVisible({ timeout: 60_000 });
    // Not shown during the turns.
    await expect(page.getByText('Pause marks stand as words')).toHaveCount(0);
    await card.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(card.locator('h2').first()).toHaveText('Review');
    await importAll(page, 1);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'To clean up' })).toBeVisible();
    await expect(main.getByText('Pause marks stand as words: “<p:>”')).toBeVisible();
    const clean = main.getByRole('link', { name: 'Clean up', exact: true });
    await expect(clean).toHaveAttribute('href', `#/projects/${projectId}?tab=assistant`);
    await shoot(page, 'd1-finished');

    await clean.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?tab=assistant`));
    const box = page.getByRole('textbox').last();
    await expect(box).toHaveValue(
      'Help me clean up “pauses”, a document just imported from ELAN.\nWhat looks odd:\n- Pause marks stand as words: “<p:>”',
      { timeout: 30_000 },
    );
    await shoot(page, 'd2-assistant');
    // Put in the box, not sent: the one request is the wizard's turn.
    expect(service.asked()).toHaveLength(1);
  } finally {
    await service.stop();
  }
});
