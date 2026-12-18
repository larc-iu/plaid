import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';
import { openWizard, chooseFiles, importAll, toReview, becomes } from './elanWizard.js';

// The assistant beside the ELAN wizard: the real IGT assistant on a scripted
// model answers each turn's fill request. Its turns run after Files with no
// click, its answers land as the steps' selections, its words sit in the chat
// box beside the steps with what each turn set, a reply makes one more turn,
// and Review imports what the turns made. The project is deleted afterwards.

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
// first turn is about a.eaf, the second, with no click, about b.eaf, and a
// reply then changes one answer of a.eaf's and keeps the rest.
// ELAN_ASSIST_SHOTS names a folder for screenshots.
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
    say: '“bye friends” goes in Translation.',
    answers: [{ question: 'q1', value: 'sentence field', name: 'Translation' }],
  }),
  answer({
    say: 'Then “hi friends” goes in Translation.',
    answers: [{ question: 'q3', value: 'sentence field', name: 'Translation' }],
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

test('the assistant fills the ELAN wizard’s steps from its chat, a reply making a second turn', async ({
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
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('Is “hi friends” worth keeping?')).toBeVisible({
      timeout: 60_000,
    });
    // What the turn set, from the answers applied, under its words.
    await expect(chat.getByText('Left out', { exact: true })).toBeVisible();
    await expect(chat).toContainText('Sentences: tx.Words: wd.Left out: ft.');
    // The step, filled, the person's again, with nothing of the assistant's.
    await expect(card.locator('h2').first()).toHaveText('Sentences');
    await expect(card.getByRole('radio', { checked: true })).toHaveAccessibleName(/^tx/);
    await expect(card.getByRole('radio', { checked: true })).toBeEnabled();
    await expect(card.getByText('Is “hi friends” worth keeping?')).toHaveCount(0);
    const preview = page.getByRole('region', { name: 'Preview' });
    await expect(preview.getByText('amigos', { exact: true })).toBeVisible();
    await expect(preview.getByText('hi friends')).toHaveCount(0);

    await chat.getByLabel('Reply').fill('Keep it, it is the translation');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(chat.getByText('Then “hi friends” goes in Translation.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(chat.getByText('Keep it, it is the translation')).toBeVisible();
    // The preview shows the steps up to the one on screen: on to Other tiers.
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(card.locator('h2').first()).toHaveText('Other tiers');
    await expect(preview.getByText('hi friends')).toBeVisible();
    await toReview(page);
    await expect(becomes(page, 'ft')).toHaveValue('sentenceField');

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

test('the assistant takes two layouts one after the other with no click, a reply keeping the answers it does not change', async ({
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
    const chat = page.getByRole('region', { name: 'Assistant' });
    const preview = page.getByRole('region', { name: 'Preview' });
    // Both layouts' turns, one after the other with no click, each message
    // headed by its files.
    await expect(chat.getByText('“bye friends” goes in Translation.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(chat.getByText('Is “hi friends” worth keeping?')).toBeVisible();
    await expect(chat.getByText('a.eaf', { exact: true })).toBeVisible();
    await expect(chat.getByText('b.eaf', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
    await expect(card.locator('h2').first()).toHaveText('Sentences');
    await shoot(page, '6-after-turns');

    // The reply turn gives only what changes, and the rest stands.
    await chat.getByLabel('Reply').fill('Keep it, it is the translation');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(chat.getByText('Then “hi friends” goes in Translation.')).toBeVisible({
      timeout: 60_000,
    });
    // A step's name in the chat goes to it.
    await chat.getByRole('button', { name: 'Fields', exact: true }).last().click();
    await expect(card.locator('h2').first()).toHaveText('Other tiers');
    await expect(preview.getByText('hi friends')).toBeVisible();
    await expect(card.getByLabel('Field for ft')).toHaveValue('Translation');
    await shoot(page, '7-other-tiers');
    await toReview(page);
    await expect(becomes(page, 'free')).toHaveValue('sentenceField');
    await expect(becomes(page, 'ft')).toHaveValue('sentenceField');

    const asked = service.asked();
    expect(asked).toHaveLength(3);
    // The reply's request carries the answers that stand.
    expect(JSON.stringify(asked[2].messages)).toContain('proposed');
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
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('Does the sentence look right?')).toBeVisible({ timeout: 60_000 });
    // Not shown during the turns.
    await expect(page.getByText('Pause marks stand as words')).toHaveCount(0);
    await toReview(page);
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
