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

const eaf = () => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="words" PARENT_REF="tx">${ref('w0', 'a1', 'hola')}${ref('w1', 'a1', 'amigos', 'w0')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx">${ref('f1', 'a1', 'hi friends')}</TIER>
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
