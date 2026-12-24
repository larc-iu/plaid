import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';

// Trained models, as a program outside the app reports them: a status object
// (version 2) in the project's config, which this spec writes itself, and the
// project's control service, which a stand-in registered here answers (no
// trainer runs). The status has a gloss, a translation and a speech-to-text
// unit. A member reads the Models page and the test mark, a maintainer confirms the
// translation field's language in the field settings, flips each field's
// switch, asks for a training, puts a kept model in use, opens a training's
// scores, training details and report and sets a document's side, and an analysis
// service that asks to be preferred is the one Auto-analyze starts on. A
// throwaway project, deleted afterwards.

const READER = { email: 'alpha-reader@x.com', password: 'alpha-pass-1' };
const STAMP = Date.now().toString(36);
const CONTROL = {
  serviceId: `e2e-trained-models-${STAMP}`,
  serviceName: 'Trained models',
  description: 'The Models page',
};
const PLAIN = {
  serviceId: `e2e:aaa-plain-${STAMP}`,
  serviceName: 'Plain analyzer',
  description: 'Proposes segmentation and glosses',
};
const PREFERRED = {
  serviceId: `e2e:zzz-trained-${STAMP}`,
  serviceName: 'Trained on this project',
  description: 'Proposes segmentation and glosses',
};

let client;
let projectId;
let frogId;
let pearId;
let newId;
let glossId;
let translationId;
let alignmentId;
let control;
// What the stand-in control service was asked, in order.
const asked = [];
const registrations = [];

const glossFieldId = (project) =>
  project.textLayers
    .flatMap((tl) => tl.tokenLayers || [])
    .flatMap((tl) => tl.spanLayers || [])
    .find((sl) => sl.name === 'Gloss' && sl.config?.igt?.scope === 'Morpheme').id;

const translationFieldId = (project) =>
  project.textLayers
    .flatMap((tl) => tl.tokenLayers || [])
    .flatMap((tl) => tl.spanLayers || [])
    .find((sl) => sl.name === 'Translation' && sl.config?.igt?.scope === 'Sentence').id;

const alignmentLayerId = (project) =>
  project.textLayers
    .find((tl) => tl.config?.plaid?.role === 'baseline')
    .tokenLayers.find((tl) => tl.config?.plaid?.role === 'time-alignment').id;

const TR_RUN = '20261213T041000Z-dddd4444';
const SP_RUN = '20261213T051000Z-eeee5555';
const SP_SCORES = [
  { key: 'cer', value: 0.183 },
  { key: 'wer', value: 0.472 },
];

// The speech-to-text unit, on the time-alignment layer: lower is better.
const speechUnit = (unitId) => ({
  task: 'speech-to-text',
  layerId: unitId,
  state: 'ready',
  mainScore: 'cer',
  mainScoreBetter: 'lower',
  eligibleSentences: 412,
  minimumSentences: 100,
  nextTrainingSentences: 495,
  about: { name: 'MMS', description: 'Transcribes speech.', licence: 'CC-BY-NC 4.0' },
  model: {
    runId: SP_RUN,
    serviceId: `trained-${unitId}`,
    plugin: 'mms',
    trainedAt: '2026-12-13T05:10:00Z',
    trainSentences: 371,
    heldOutSentences: 41,
    split: 'document',
    scores: SP_SCORES,
  },
  history: [
    {
      runId: SP_RUN,
      plugin: 'mms',
      startedAt: '2026-12-13T05:00:00Z',
      finishedAt: '2026-12-13T05:10:00Z',
      trigger: 'no-model',
      outcome: 'promoted',
      eligibleSentences: 412,
      split: 'document',
      trainSentences: 371,
      heldOutSentences: 41,
      scores: SP_SCORES,
      inUse: true,
      canUse: false,
      report: true,
      recipe: false,
    },
  ],
});
const TR_SCORES = [
  { key: 'chrf', value: 41.37 },
  { key: 'bleu', value: 17.02 },
];

const entry = (runId, extra) => ({
  runId,
  plugin: 'cwomp',
  startedAt: '2026-12-13T03:00:00Z',
  finishedAt: '2026-12-13T03:12:09Z',
  trigger: 'grew',
  outcome: 'promoted',
  eligibleSentences: 403,
  split: 'document',
  trainSentences: 403,
  heldOutSentences: 21,
  wordAccuracy: 0.8125,
  heldOutWords: 96,
  heldOutCorrectWords: 78,
  inUse: false,
  canUse: false,
  report: true,
  recipe: true,
  ...extra,
});

const translationUnit = (unitId) => ({
  task: 'translation',
  layerId: unitId,
  state: 'ready',
  mainScore: 'chrf',
  language: 'en',
  eligibleSentences: 64,
  minimumSentences: 10,
  nextTrainingSentences: 77,
  about: { name: 'NLLB', description: 'Translates between 200 languages.' },
  model: {
    runId: TR_RUN,
    serviceId: `trained-${unitId}`,
    plugin: 'nllb',
    trainedAt: '2026-12-13T04:10:00Z',
    trainSentences: 58,
    heldOutSentences: 6,
    split: 'document',
    scores: TR_SCORES,
    language: 'en',
  },
  history: [
    {
      runId: TR_RUN,
      plugin: 'nllb',
      startedAt: '2026-12-13T04:00:00Z',
      finishedAt: '2026-12-13T04:10:00Z',
      trigger: 'language-changed',
      outcome: 'promoted',
      eligibleSentences: 64,
      split: 'document',
      trainSentences: 58,
      heldOutSentences: 6,
      scores: TR_SCORES,
      inUse: true,
      canUse: false,
      report: true,
      recipe: false,
    },
  ],
});

const statusFor = (unitId) => ({
  version: 2,
  checkedAt: '2026-12-13T03:30:00Z',
  serviceId: CONTROL.serviceId,
  split: { unit: 'document', heldOutDocuments: [pearId] },
  units: {
    [translationId]: translationUnit(translationId),
    [alignmentId]: speechUnit(alignmentId),
    [unitId]: {
      task: 'gloss',
      layerId: unitId,
      state: 'ready',
      eligibleSentences: 319,
      minimumSentences: 10,
      nextTrainingSentences: 403,
      model: {
        runId: '20261213T031209Z-aaaa1111',
        serviceId: PREFERRED.serviceId,
        plugin: 'cwomp',
        trainedAt: '2026-12-13T03:12:09Z',
        trainSentences: 403,
        heldOutSentences: 21,
        wordAccuracy: 0.8125,
        heldOutWords: 96,
        heldOutCorrectWords: 78,
        split: 'document',
      },
      history: [
        entry('20261213T031209Z-aaaa1111', {
          inUse: true,
          segmentationCorrectWords: 85,
          glossCorrectAmongSegmentedWords: 78,
          glossMer: 0.2,
          segmentationF1: 0.91,
          incumbent: {
            runId: '20261206T031000Z-bbbb2222',
            wordAccuracy: 0.729,
            heldOutWords: 96,
            heldOutCorrectWords: 70,
          },
        }),
        entry('20261206T031000Z-bbbb2222', {
          startedAt: '2026-12-06T03:00:00Z',
          finishedAt: '2026-12-06T03:10:00Z',
          trigger: 'held-out-changed',
          trainSentences: 338,
          heldOutSentences: 18,
          heldOutWords: 90,
          heldOutCorrectWords: 69,
          canUse: true,
          recipe: false,
        }),
        entry('20261129T031000Z-cccc3333', {
          startedAt: '2026-11-29T03:00:00Z',
          finishedAt: null,
          trigger: null,
          outcome: 'failed',
          failure: 'out-of-memory',
          heldOutWords: undefined,
          heldOutCorrectWords: undefined,
          wordAccuracy: undefined,
          report: false,
          recipe: false,
        }),
      ],
    },
  },
});

// The report of the model in use: 60 held-out sentences, every third wrong.
const SENTENCES = () =>
  Array.from({ length: 60 }, (_, i) => ({
    documentId: pearId,
    sentenceId: `s${i}`,
    // Its number in the document, as the trainer writes it.
    position: i + 1,
    wrongWords: i % 3 === 0 ? 1 : 0,
    words: [
      {
        form: 'ev',
        expected: { morphemes: 'ev', glosses: 'house' },
        predicted: { morphemes: 'ev', glosses: 'house' },
        correct: true,
      },
      {
        form: 'geliyor',
        expected: { morphemes: 'gel-iyor', glosses: 'come-PROG' },
        predicted:
          i % 3 === 0
            ? { morphemes: 'gel-di', glosses: 'come-PST' }
            : { morphemes: 'gel-iyor', glosses: 'come-PROG' },
        correct: i % 3 !== 0,
      },
    ],
  }));

// What the stand-in says waits or runs, as a test sets it.
let live = { trainings: [], otherProject: null };

const answer = (data) => {
  asked.push(data);
  const action = data?.action;
  if (action === 'trainings') return live;
  if (action === 'documents')
    return {
      unit: 'document',
      heldOutDocuments: [pearId],
      updatedAt: '2026-12-13T03:30:00Z',
      documents: [
        {
          documentId: frogId,
          side: 'train',
          override: null,
          eligibleSentences: [{ unitId: glossId, count: 40 }],
          heldOutSentences: [{ unitId: glossId, count: 0 }],
        },
        {
          documentId: pearId,
          side: 'held-out',
          override: null,
          eligibleSentences: [{ unitId: glossId, count: 60 }],
          heldOutSentences: [{ unitId: glossId, count: 60 }],
        },
      ],
    };
  if (action === 'report' && data.runId === SP_RUN)
    return {
      unitId: alignmentId,
      runId: SP_RUN,
      task: 'speech-to-text',
      heldOutSegments: 2,
      scores: SP_SCORES,
      total: 2,
      offset: 0,
      nextOffset: null,
      segments: [
        {
          documentId: frogId,
          segmentId: 'seg1',
          start: 1.2,
          end: 3.5,
          reference: 'uno dos tres',
          prediction: 'uno do tres',
          cer: 0.083,
        },
        {
          documentId: frogId,
          segmentId: 'seg2',
          start: 4,
          end: 5,
          reference: 'dos',
          prediction: '',
          cer: 1,
        },
      ],
    };
  if (action === 'report' && data.runId === TR_RUN) {
    const all = Array.from({ length: 6 }, (_, i) => ({
      documentId: pearId,
      sentenceId: `t${i}`,
      position: i + 1,
      source: 'ev geliyor',
      glosses: 'house come-PROG',
      reference: 'it comes home',
      prediction: i % 2 ? '' : 'he comes home',
      chrf: i % 2 ? 0 : 63.2,
    }));
    return {
      unitId: translationId,
      runId: TR_RUN,
      task: 'translation',
      heldOutSentences: all.length,
      scores: TR_SCORES,
      total: all.length,
      offset: 0,
      nextOffset: null,
      sentences: all,
    };
  }
  if (action === 'report') {
    const all = SENTENCES();
    const wrongOnly = data.wrongOnly !== false;
    const chosen = wrongOnly ? all.filter((s) => s.wrongWords) : all;
    const offset = data.offset ?? 0;
    const page = chosen.slice(offset, offset + (data.limit ?? 50));
    const end = offset + page.length;
    return {
      unitId: glossId,
      runId: data.runId,
      heldOutSentences: all.length,
      wrongSentences: all.filter((s) => s.wrongWords).length,
      heldOutWords: 120,
      heldOutCorrectWords: 100,
      mixUps: [
        {
          expected: { morphemes: 'gel-iyor', glosses: 'come-PROG' },
          predicted: { morphemes: 'gel-di', glosses: 'come-PST' },
          count: 20,
        },
      ],
      total: chosen.length,
      offset,
      nextOffset: end < chosen.length ? end : null,
      sentences: page,
    };
  }
  if (action === 'train') return { started: true, startedAt: '2026-12-13T04:00:00Z' };
  if (action === 'use') return { unitId: data.unitId, runId: data.runId };
  if (action === 'recipe')
    return {
      unitId: glossId,
      runId: data.runId,
      rows: [
        { group: 'run', key: 'trigger', value: 'grew' },
        { group: 'plugin', key: 'id', value: 'cwomp' },
        { group: 'settings', key: 'history_length', value: 10 },
        { group: 'settings', key: 'cwomp.epochs', value: 3 },
        { group: 'split', key: 'unit', value: 'document' },
        { group: 'split', key: 'heldOutShare', value: 0.1 },
        { group: 'split', key: 'heldOutIds', value: 2 },
        { group: 'code', key: 'plaidModels', value: null },
      ],
    };
  throw new Error(`Unknown action '${action}'. One of: documents, report, recipe, train, use.`);
};

const serveControl = () => {
  control = client.messages.serve(
    projectId,
    CONTROL,
    (data, helper) => {
      try {
        helper.complete(answer(data));
      } catch (err) {
        helper.error(err.message);
      }
    },
    { schemaVersion: 1, tasks: [], delegation: true },
  );
  registrations.push(control);
};

const online = async (serviceId) =>
  (await client.messages.discoverServices(projectId)).some(
    (s) => s.serviceId === serviceId && s.online !== false,
  );

test.beforeAll(async () => {
  client = makeClient();
  ({ projectId, documentId: frogId } = await createScratchProject({
    name: `trained models ${STAMP}`,
    docName: 'Frog story',
    body: 'uno dos tres',
  }));
  pearId = (await client.documents.create(projectId, 'Pear story')).id;
  newId = (await client.documents.create(projectId, 'New story')).id;
  const made = await client.projects.get(projectId);
  glossId = glossFieldId(made);
  translationId = translationFieldId(made);
  alignmentId = alignmentLayerId(made);
  // The fixture's Translation field holds the translation, and no language
  // is confirmed for it yet. Its export tag says fr, which confirms nothing.
  await client.spanLayers.setConfig(translationId, 'igt', 'sentenceRole', 'translation');
  await client.spanLayers.setConfig(translationId, 'igt', 'lang', 'fr');
  // Training starts off: a maintainer of this project turned it on for the
  // gloss field.
  await client.projects.setConfig(projectId, 'igt', 'trainedModels', {
    fields: { [glossId]: true },
  });
  await client.projects.setConfig(projectId, 'igt', 'trainedModelsStatus', statusFor(glossId));
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(projectId, READER.email);
  serveControl();
  await expect.poll(() => online(CONTROL.serviceId), { timeout: 15000 }).toBe(true);
});

test.afterAll(async () => {
  for (const r of registrations) r.stop();
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

const asReader = async (page) => {
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page, { token, userId: READER.email, displayName: READER.email, isAdmin: false });
};

const gloss = (page) => page.locator('[data-unit-id]').filter({ hasText: 'Gloss' });

test('a member reads the Models page, with no switch and no buttons', async ({ page }) => {
  await asReader(page);
  await page.goto(`/#/projects/${projectId}`);
  await page.getByRole('tab', { name: 'Models' }).click();
  await expect(page).toHaveURL(/\?tab=models/);
  await expect(page.getByRole('tab', { name: 'Word analysis' })).toBeVisible();
  await expect(
    page.getByRole('tablist', { name: 'Models' }).getByRole('tab', { name: 'Documents' }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Word analysis' }).click();

  const block = gloss(page);
  await expect(block.locator('[data-unit-state]')).toHaveCount(0);
  await expect(block.getByTestId('model-in-use')).toHaveText(
    'Current model: trained Dec 13, 2026 on 403 sentences. On the current 21 test sentences it analyzes 78 of 96 words correctly (81%). Higher is better.',
  );
  await expect(block.getByTestId('next-training')).toHaveText(
    '84 more checked sentences until the next training.',
  );
  const rows = block.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText('Test set changed');
  await expect(rows.nth(2)).toContainText('No score');
  await expect(rows.nth(2)).toContainText('Failed · Out of GPU memory');
  // Its page says why.
  await rows.nth(2).getByRole('link').first().click();
  await expect(page.getByTestId('training-failure')).toHaveText('Training ran out of GPU memory.');
  await page.goBack();

  await expect(page.getByRole('switch')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Train now' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Translation' }).click();
  await expect(page.locator(`[data-field="${translationId}"]`)).toContainText(
    'Training is off for this field.',
  );
  await expect(page.locator(`[data-field="${translationId}"]`)).toContainText(
    "This field's language is not set.",
  );
  await expect(page.getByTestId('maintainers-note')).toHaveText(
    'Project maintainers manage training.',
  );
  // Nothing of the plumbing.
  await expect(page.locator('body')).not.toContainText(/cwomp|e2e-trained|e2e:zzz|20261213T/i);
});

test('a member sees the test mark in the Documents list', async ({ page }) => {
  await asReader(page);
  await page.goto(`/#/projects/${projectId}`);
  const row = (name) => page.getByRole('row').filter({ hasText: name });
  await expect(row('Pear story').locator('[data-held-out]')).toHaveText(/^Test/);
  await expect(row('Frog story').locator('[data-held-out]')).toHaveCount(0);
});

test('a member opens a training and reads its report', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await asReader(page);
  await page.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
  await gloss(page).locator('tbody tr').first().getByRole('link').first().click();
  await expect(page).toHaveURL(/training=20261213T031209Z-aaaa1111/);
  await expect(page.getByRole('heading', { name: 'Training of Dec 13, 2026' })).toBeVisible();
  const scores = page.getByTestId('scores');
  await expect(scores.locator('[data-metric="heldOutCorrectWords"]')).toContainText(
    /Whole words right\s*78 of 96 \(81%\)\s*70 of 96 \(73%\)/,
  );
  await expect(scores.locator('[data-metric="glossMer"]')).toContainText(
    'Gloss morpheme error rate',
  );
  await expect(page.getByTestId('same-test')).toHaveText(
    'Both models were scored on the same test sentences.',
  );
  // The details wait behind their disclosure, in plain words.
  await expect(page.getByTestId('recipe')).toHaveCount(0);
  await page.getByRole('button', { name: 'Training details' }).click();
  await expect(page.getByTestId('method-settings')).toContainText('Epochs');
  await expect(page.getByTestId('method-settings')).not.toContainText('History length');
  await expect(page.getByTestId('training-data')).toContainText('Reason: More training data');
  await expect(page.getByTestId('training-data')).toContainText(
    '2 test documents. About 10% of the documents are set aside for testing.',
  );
  await expect(page.getByTestId('versions')).toContainText('Not known');
  expect(asked.filter((d) => d.action !== 'trainings').at(-1)).toMatchObject({
    action: 'recipe',
    runId: '20261213T031209Z-aaaa1111',
  });
  await expect(page.getByTestId('mix-ups')).toContainText('gel-di');
  const sentences = page.locator('[data-sentence]');
  await expect(sentences).toHaveCount(20);
  await expect(
    sentences.first().getByRole('link', { name: 'Pear story, sentence 1' }),
  ).toHaveAttribute(
    'href',
    `#/projects/${projectId}/documents/${pearId}?tab=analyze&focusSentence=s0`,
  );
  await page.getByRole('button', { name: /^All/ }).click();
  await expect(sentences).toHaveCount(50);
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(sentences).toHaveCount(60);

  await page.getByRole('button', { name: 'Copy sentences' }).click();
  await expect(page.getByText('Copied 120 words.')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const lines = copied.trimEnd().split('\n');
  expect(lines).toHaveLength(121);
  expect(lines[2]).toBe('Pear story\t1\tgeliyor\tgel-iyor\tcome-PROG\tgel-di\tcome-PST\twrong');

  await page.getByRole('link', { name: 'Word analysis' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?tab=models&models=gloss$`));
  await expect(gloss(page)).toBeVisible();
});

test('a member reads the translation section and a translation training', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await asReader(page);
  await page.goto(`/#/projects/${projectId}?tab=models`);
  const tabs = page.getByRole('tablist', { name: 'Models' }).getByRole('tab');
  await expect(tabs).toHaveText(['Documents', 'Speech-to-text', 'Translation', 'Word analysis']);
  await page.getByRole('tab', { name: 'Translation' }).click();
  await expect(page.getByTestId('model-about')).toContainText('NLLB');
  const block = page.locator(`[data-unit-id="${translationId}"]`);
  // The field is off, so its card keeps only its past trainings.
  await expect(block.getByTestId('training-off')).toHaveText('Training is off for this field.');
  await expect(block.getByTestId('off-model')).toHaveText(
    'Its model is not offered in Auto-analyze while training is off.',
  );
  await expect(block.getByTestId('model-in-use')).toHaveCount(0);
  const row = block.locator('tbody tr').first();
  await expect(row).toContainText('41.4');
  await expect(row).toContainText('Language changed');
  await row.getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`training=${TR_RUN}`));
  await expect(page.getByTestId('scores')).toContainText(/chrF\s*41\.4/);
  await expect(page.getByRole('button', { name: /^All/ })).toHaveCount(0);
  const sentences = page.locator('[data-sentence]');
  await expect(sentences).toHaveCount(6);
  await expect(sentences.first()).toContainText('he comes home');
  await expect(sentences.nth(1)).toContainText('No translation');
  await page.getByRole('button', { name: 'Copy sentences' }).click();
  await expect(page.getByText('Copied 6 sentences.')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.split('\n')[1]).toBe(
    'Pear story\t1\tev geliyor\thouse come-PROG\tit comes home\the comes home\t63.2',
  );
});

test('a maintainer asks for a training and puts a kept model in use', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
  const block = gloss(page);
  const train = block.getByRole('button', { name: 'Train now' });
  await expect(train).toBeEnabled();
  await train.click();
  await expect(page.getByText('Training initiated')).toBeVisible();
  expect(asked.filter((d) => d.action !== 'trainings').at(-1)).toMatchObject({
    action: 'train',
    unitId: glossId,
  });

  // The table has no action column: a kept model goes into use from its page.
  const rows = block.locator('tbody tr');
  await expect(block.getByRole('button', { name: 'Make this the current model' })).toHaveCount(0);
  await rows.nth(1).getByRole('link').first().click();
  await page.getByRole('button', { name: 'Make this the current model' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('The model trained on Dec 6, 2026');
  await dialog.getByRole('button', { name: 'Make current' }).click();
  await expect(page.getByText('Current model changed', { exact: true })).toBeVisible();
  expect(asked.filter((d) => d.action !== 'trainings').at(-1)).toMatchObject({
    action: 'use',
    unitId: glossId,
    runId: '20261206T031000Z-bbbb2222',
  });
});

test('a maintainer sets a document to always test and back to automatic', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}?tab=models&models=documents`);
  const row = (name) => page.getByRole('row').filter({ hasText: name });
  await expect(row('Frog story')).toContainText('Training');
  await expect(row('Frog story').locator('td').last()).toHaveText('40');
  await expect(row('New story')).toContainText('Decided at the next training');
  // A document is found by part of its name.
  const search = page.getByPlaceholder('Search documents…');
  await search.fill('fro');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(row('Frog story')).toBeVisible();
  await search.fill('');

  const stored = async () =>
    (await client.projects.get(projectId)).config?.igt?.trainedModelsSplit ?? null;
  await expect(page.getByTestId('documents-intro')).toHaveText(
    'All models use the same test documents, whose sentences are kept out of training.',
  );
  await row('Frog story').getByRole('button', { name: 'Always test' }).click();
  await expect.poll(stored).toEqual({ [frogId]: 'held-out' });
  await expect(row('Frog story')).toContainText('Changes at the next training');
  await row('Frog story').getByRole('button', { name: 'Automatic' }).click();
  await expect.poll(stored).toEqual({});
  await expect(row('Frog story')).not.toContainText('Changes at the next training');
  expect(newId).toBeTruthy();
});

test("a maintainer confirms the translation field's language, then switches each field", async ({
  page,
  browser,
}) => {
  await seedAuth(page);
  const fieldRow = (id) => page.locator(`[data-field="${id}"]`);
  const trSwitch = fieldRow(translationId).getByRole('switch');
  const glossSwitch = fieldRow(glossId).getByRole('switch');
  await page.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
  await expect(glossSwitch).toBeChecked();
  await page.goto(`/#/projects/${projectId}?tab=models&models=translation`);
  await expect(trSwitch).toBeDisabled();

  // The line is a link to where the language is set.
  await fieldRow(translationId)
    .getByRole('link', { name: "Set this field's language to train a model" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/annotation`));
  // In the Language column, a box, empty although the export tag says fr.
  const box = page.getByRole('combobox', {
    name: /^Language of Sentence Translation$/,
  });
  await expect(box).toHaveValue('');
  // The link lands on the box.
  await expect(box).toBeFocused();
  const igt = async () =>
    (await client.projects.get(projectId)).textLayers
      .flatMap((tl) => tl.tokenLayers || [])
      .flatMap((tl) => tl.spanLayers || [])
      .find((sl) => sl.id === translationId).config?.igt;
  // A value no list names is kept as typed.
  await box.fill('qaa-x-test');
  await box.press('Enter');
  await expect
    .poll(async () => [(await igt()).language, (await igt()).lang])
    .toEqual(['qaa-x-test', 'qaa-x-test']);
  // A plain English name puts the language it means first.
  await box.fill('chinese');
  await expect(page.getByRole('option').first()).toHaveText('Mandarin Chinese · cmn · mand1415');
  // The first row is the active one, so Enter picks it.
  await expect(page.getByRole('option').first()).toHaveAttribute('data-active', 'true');
  await box.press('Enter');
  await expect
    .poll(async () => [(await igt()).language, (await igt()).lang])
    .toEqual(['cmn', 'cmn']);
  await expect(box).toHaveValue('cmn');
  // A name typed finds the language, and the pick writes its ISO 639-3 code.
  await box.fill('English');
  await page.getByRole('option', { name: 'English · eng · stan1293' }).click();
  await expect
    .poll(async () => [(await igt()).language, (await igt()).lang])
    .toEqual(['eng', 'eng']);
  await expect(box).toHaveValue('eng');
  await expect(page.getByTestId('language-name').filter({ hasText: /^English$/ })).toBeVisible();

  await page.goto(`/#/projects/${projectId}?tab=models&models=translation`);
  await expect(trSwitch).toBeEnabled();
  const stored = async () => (await client.projects.get(projectId)).config?.igt?.trainedModels;
  await trSwitch.click();
  await expect(trSwitch).toBeChecked();
  await expect.poll(stored).toEqual({ fields: { [glossId]: true, [translationId]: true } });

  await page.getByRole('tab', { name: 'Word analysis' }).click();
  await glossSwitch.click();
  await expect(glossSwitch).not.toBeChecked();
  await expect.poll(stored).toEqual({ fields: { [translationId]: true } });
  await expect(gloss(page).getByTestId('training-off')).toHaveText(
    'Training is off for this field.',
  );

  // A reader now reads the field as off, with no switch, and the server
  // refuses them the write. In a browser of their own: one browser holds one
  // sign-in, and a second person's ends the first's in every tab.
  const theirs = await browser.newContext();
  try {
    const readerPage = await theirs.newPage();
    await asReader(readerPage);
    await readerPage.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
    await expect(gloss(readerPage).getByTestId('training-off')).toBeVisible();
    await expect(readerPage.getByRole('switch')).toHaveCount(0);
  } finally {
    await theirs.close();
  }
  const reader = await PlaidClient.login(CORE, READER.email, READER.password);
  await expect(
    reader.projects.setConfig(projectId, 'igt', 'trainedModels', { fields: { [glossId]: true } }),
  ).rejects.toMatchObject({ status: 403 });
  expect(await stored()).toEqual({ fields: { [translationId]: true } });

  await glossSwitch.click();
  await expect(glossSwitch).toBeChecked();
  await expect.poll(stored).toEqual({ fields: { [glossId]: true, [translationId]: true } });
});

test('Auto-analyze starts on the service that asks to be preferred', async ({ page }) => {
  const serve = (info, extras) =>
    registrations.push(
      client.messages.serve(projectId, info, (_data, helper) => helper.error('not served'), {
        schemaVersion: 1,
        tasks: ['analyze'],
        writes: ['morphemes', 'glosses'],
        ...extras,
      }),
    );
  serve(PLAIN, {});
  serve(PREFERRED, { preferWhenNoDefault: true });
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).filter(
          (s) => [PLAIN.serviceId, PREFERRED.serviceId].includes(s.serviceId) && s.online !== false,
        ).length,
      { timeout: 15000 },
    )
    .toBe(2);

  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${frogId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /Auto-analyze/ }).click();
  const dialog = page.getByRole('dialog', { name: /Auto-analyze/ });
  const step = dialog.getByRole('checkbox', { name: 'Segment and gloss' });
  await expect(step).toBeEnabled({ timeout: 15000 });
  await step.setChecked(true);
  const line = dialog.getByRole('group', { name: 'Segment and gloss' });
  await expect(line.getByRole('combobox', { name: 'Method' })).toHaveText(
    'Trained on this project',
  );
});

test('a member reads the speech-to-text section and a training, then a maintainer switches it on', async ({
  page,
  context,
  browser,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await asReader(page);
  await page.goto(`/#/projects/${projectId}?tab=models&models=speech-to-text`);
  await expect(page.getByTestId('model-licence')).toHaveText('Licence: CC-BY-NC 4.0');
  const block = page.locator(`[data-unit-id="${alignmentId}"]`);
  await expect(block.locator('h3')).toHaveText('Transcription');
  await expect(block.locator('h3').locator('xpath=preceding-sibling::div')).toHaveText('Segments');
  await expect(block.getByTestId('training-off')).toHaveText('Training is off.');
  const row = block.locator('tbody tr').first();
  await expect(row).toContainText('18.3%');
  await expect(block.locator('thead')).toContainText('Segments');
  await row.getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`training=${SP_RUN}`));
  await expect(page.getByTestId('training-facts')).toContainText(
    'Trained on 371 segments, scored on 41 test segments.',
  );
  await expect(page.getByTestId('scores')).toContainText(/CER\s*18\.3%/);
  const segments = page.locator('[data-segment]');
  await expect(segments).toHaveCount(2);
  await expect(segments.first().getByRole('link')).toHaveText('Frog story, 0:01.2\u20130:03.5');
  await expect(page.getByTestId('diff-legend')).toHaveText(
    'Red: left out by the model. Green: added by the model.',
  );
  await expect(segments.first().locator('mark')).toHaveText(['s (left out)']);
  await expect(segments.nth(1)).toContainText('No transcription');
  await page.getByRole('button', { name: 'Copy segments' }).click();
  await expect(page.getByText('Copied 2 segments.')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.split('\n')[1]).toBe('Frog story\t1.20\t3.50\tuno dos tres\tuno do tres\t8.3');
  await segments.first().getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/documents/${frogId}\\?tab=media`));

  // A maintainer switches it on, under the layer's id, in a browser of their own.
  const theirs = await browser.newContext();
  try {
    const admin = await theirs.newPage();
    await seedAuth(admin);
    await admin.goto(`/#/projects/${projectId}?tab=models&models=speech-to-text`);
    const toggle = admin.locator(`[data-unit-id="${alignmentId}"]`).getByRole('switch');
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect
      .poll(async () => (await client.projects.get(projectId)).config?.igt?.trainedModels?.fields)
      .toMatchObject({ [alignmentId]: true });
    await expect(
      admin.locator(`[data-unit-id="${alignmentId}"]`).getByTestId('model-in-use'),
    ).toContainText(
      'character error rate (CER) 18.3% and word error rate (WER) 47.2%. Lower is better.',
    );
  } finally {
    await theirs.close();
  }
});

test('a project with nothing switched on shows the switches while a server runs', async ({
  page,
}) => {
  // A second project: no field switched on, the status all off, as the
  // trainer writes it, and a model server's control service on it.
  const { projectId: offId } = await createScratchProject({
    name: `trained models off ${STAMP}`,
    docName: 'Frog story',
    body: 'uno dos tres',
  });
  const offGloss = glossFieldId(await client.projects.get(offId));
  const offControl = { ...CONTROL, serviceId: `e2e-trained-models-off-${STAMP}` };
  let reg;
  try {
    await client.projects.setConfig(offId, 'igt', 'trainedModelsStatus', {
      version: 2,
      checkedAt: '2026-12-13T03:30:00Z',
      serviceId: offControl.serviceId,
      units: {
        [offGloss]: {
          task: 'gloss',
          layerId: offGloss,
          state: 'off',
          eligibleSentences: 0,
          minimumSentences: 10,
          model: null,
          history: [],
        },
      },
    });
    reg = client.messages.serve(
      offId,
      offControl,
      (data, helper) =>
        helper.complete({ unit: null, heldOutDocuments: [], updatedAt: null, documents: [] }),
      { schemaVersion: 1, tasks: [], delegation: true },
    );
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(offId)).some(
            (s) => s.serviceId === offControl.serviceId && s.online !== false,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    await seedAuth(page);
    await page.goto(`/#/projects/${offId}?tab=models&models=gloss`);
    const card = page.locator(`[data-field="${offGloss}"]`);
    await expect(card.getByRole('switch')).not.toBeChecked();
    await expect(card.getByRole('switch')).toBeEnabled();
    await expect(card).toContainText('Training is off for this field.');
    await expect(page.getByTestId('empty-state')).toHaveCount(0);
  } finally {
    reg?.stop();
    await client.projects.delete(offId).catch(() => {});
  }
});

// Last, since it stops the control service, then starts it again.
test('without a model server the tab shows only that, and its content once one starts', async ({
  page,
}) => {
  control.stop();
  await expect.poll(() => online(CONTROL.serviceId), { timeout: 15000 }).toBe(false);
  await seedAuth(page);
  const empty = page.getByTestId('empty-state');
  const notRunning = async () => {
    await expect(empty).toContainText('The model server is not running.');
    await expect(empty).toContainText('Start it as the manual says.');
    await expect(page.getByRole('tablist', { name: 'Models' })).toHaveCount(0);
    await expect(page.locator('[data-unit-id]')).toHaveCount(0);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Train now' })).toHaveCount(0);
    await expect(page.getByRole('table')).toHaveCount(0);
  };
  await page.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
  await notRunning();
  await page.goto(`/#/projects/${projectId}?tab=models`);
  await notRunning();
  // A deep link to a training's page, as a notice's.
  await page.goto(`/#/projects/${projectId}?tab=models&training=20261213T031209Z-aaaa1111`);
  await notRunning();
  await expect(page.getByTestId('training-facts')).toHaveCount(0);
  // The tab itself stays in the bar.
  await expect(page.getByRole('tab', { name: 'Models' })).toBeVisible();

  // A server starts: the page shows the training at its next look, no reload.
  serveControl();
  await expect.poll(() => online(CONTROL.serviceId), { timeout: 15000 }).toBe(true);
  await expect(page.getByTestId('training-facts')).toBeVisible({ timeout: 25000 });
  await expect(empty).toHaveCount(0);
  await page.getByRole('link', { name: 'Word analysis' }).click();
  await expect(gloss(page).getByRole('button', { name: 'Train now' })).toBeEnabled();
});

test('every member follows a training from waiting to its result on the card, without a reload', async ({
  page,
}) => {
  test.setTimeout(90000);
  const RUN = '20261214T080000Z-ffff6666';
  const before = await client.projects.get(projectId);
  const stored = before.config.igt.trainedModelsStatus;
  try {
    live = {
      trainings: [
        {
          unitId: glossId,
          runId: RUN,
          state: 'waiting',
          askedAt: new Date().toISOString(),
          trigger: 'asked',
        },
      ],
      otherProject: { since: '2026-12-14T07:00:00Z' },
    };
    await asReader(page);
    await page.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
    const block = gloss(page);
    const line = block.getByTestId('unit-live');
    await expect(line).toContainText('Waiting to train since');
    await expect(block.getByTestId('other-project')).toContainText(
      "The model server is training another project's model, since",
    );
    await expect(block.locator('tbody tr').first()).toContainText('Waiting');

    // A server that counts the trainings ahead: the count, and no line of another project.
    live = { ...live, trainings: [{ ...live.trainings[0], ahead: 2 }] };
    await expect(line).toContainText('2 trainings ahead.', { timeout: 20000 });
    await expect(block.getByTestId('other-project')).toHaveCount(0);

    // It starts: the card says so at the next look.
    live = {
      trainings: [
        {
          unitId: glossId,
          runId: RUN,
          state: 'training',
          askedAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
          trigger: 'asked',
          trainSentences: 410,
          heldOutSentences: 22,
        },
      ],
      otherProject: null,
    };
    await expect(line).toContainText('Training since', { timeout: 20000 });
    await expect(block.locator('[data-unit-state]')).toHaveText('Training now');
    await expect(block.locator('tbody tr').first()).toContainText('410');
    await expect(block.getByTestId('other-project')).toHaveCount(0);

    // It ends: the trainer publishes its result, and the card shows it.
    const unit = stored.units[glossId];
    const done = {
      ...unit,
      history: [
        {
          runId: RUN,
          plugin: 'cwomp',
          startedAt: '2026-12-14T08:00:00Z',
          finishedAt: '2026-12-14T08:20:00Z',
          trigger: 'asked',
          outcome: 'kept-incumbent',
          outcomeReason: 'not-better',
          trainSentences: 410,
          heldOutSentences: 22,
          heldOutWords: 100,
          heldOutCorrectWords: 70,
          inUse: false,
          canUse: false,
          report: false,
          recipe: false,
        },
        ...unit.history,
      ],
    };
    await client.projects.setConfig(projectId, 'igt', 'trainedModelsStatus', {
      ...stored,
      units: { ...stored.units, [glossId]: done },
    });
    live = { trainings: [], otherProject: null };
    await expect(line).toHaveCount(0, { timeout: 25000 });
    await expect(block.locator('tbody tr').first()).toContainText('No improvement', {
      timeout: 25000,
    });
  } finally {
    live = { trainings: [], otherProject: null };
    await client.projects.setConfig(projectId, 'igt', 'trainedModelsStatus', stored);
  }
});

test('a maintainer switches a field on and its training is asked for', async ({ page }) => {
  await client.projects.setConfig(projectId, 'igt', 'trainedModels', { fields: {} });
  try {
    await seedAuth(page);
    await page.goto(`/#/projects/${projectId}?tab=models&models=gloss`);
    await gloss(page).getByRole('switch').click();
    await expect
      .poll(() => asked.some((d) => d.action === 'train' && d.unitId === glossId))
      .toBe(true);
  } finally {
    await client.projects.setConfig(projectId, 'igt', 'trainedModels', {
      fields: { [glossId]: true },
    });
  }
});
