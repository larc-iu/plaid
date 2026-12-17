// The model host's notices in the bell, in the reader's language: each kind's
// title and body from its data, the Models tab's score format, and a notice
// whose data does not read shown as sent.
import { afterEach, describe, expect, it } from 'vitest';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import { noticeText } from '@ui/components/notifications/notificationKinds.js';
import projectToolsFr from '@/locales/fr/project-tools.json';
import { modelNoticeText, registerModelNotices } from './modelNotices.js';

const notice = (kind, data) => ({
  kind: `models.${kind}`,
  title: 'Sent title',
  body: 'Sent body',
  data: { unitId: 'u1', runId: 'r1', ...data },
});

const gloss = { task: 'gloss', field: 'Gloss', metric: 'wordAccuracy' };
const nbsp = '\u00a0';

afterEach(() => i18nTest.switchLanguage('en'));

describe('model notices', () => {
  it('word each kind in English, with the field and the scores as the Models tab shows them', () => {
    expect(modelNoticeText(notice('first-model', { ...gloss, score: 0.856 }))).toEqual({
      title: 'The first word analysis model for Gloss is in use',
      body: 'Score: 86%.',
    });
    expect(
      modelNoticeText(notice('new-model', { ...gloss, score: 0.9, previousScore: 0.8 })),
    ).toEqual({
      title: 'A new word analysis model for Gloss is in use',
      body: 'Score: 90%. Previous model: 80%.',
    });
    expect(
      modelNoticeText(
        notice('not-better', {
          task: 'translation',
          field: 'Free',
          metric: 'chrf',
          score: 38,
          previousScore: 41.44,
        }),
      ),
    ).toEqual({
      title: 'The translation model for Free was trained again',
      body: 'The current model stays. New model: chrF 38.0. Current model: chrF 41.4.',
    });
    expect(
      modelNoticeText(
        notice('new-model', {
          task: 'speech-to-text',
          field: 'Alignment',
          metric: 'cer',
          score: 0.183,
        }),
      ),
    ).toEqual({ title: 'A new speech-to-text model is in use', body: 'Score: CER 18.3%.' });
  });

  it('say what the score is over, beside it', () => {
    // Word analysis counts test sentences, as the Models tab's Test column does, with their words.
    expect(
      modelNoticeText(notice('first-model', { ...gloss, score: 1, testCount: 6, testSentences: 2 }))
        .body,
    ).toBe('Score: 100%. Tested on 2 sentences (6 words).');
    expect(
      modelNoticeText(
        notice('new-model', {
          ...gloss,
          score: 1,
          previousScore: 0.5,
          testCount: 1,
          testSentences: 1,
        }),
      ).body,
    ).toBe('Score: 100%. Previous model: 50%. Both tested on 1 sentence (1 word).');
    // Words alone say nothing of the size the Test column gives.
    expect(modelNoticeText(notice('first-model', { ...gloss, score: 1, testCount: 6 })).body).toBe(
      'Score: 100%.',
    );
    expect(
      modelNoticeText(
        notice('not-better', {
          task: 'translation',
          field: 'Free',
          metric: 'chrf',
          score: 38,
          previousScore: 41.44,
          testCount: 1,
        }),
      ).body,
    ).toBe(
      'The current model stays. New model: chrF 38.0. Current model: chrF 41.4. Both tested on 1 sentence.',
    );
    expect(
      modelNoticeText(
        notice('new-model', {
          task: 'speech-to-text',
          metric: 'cer',
          score: 0.183,
          testCount: 'x',
        }),
      ).body,
    ).toBe('Score: CER 18.3%.');
  });

  it('word a tagging notice, its score a share of words or morphemes right', () => {
    const tag = { task: 'tag', field: 'POS', metric: 'wordAccuracy' };
    expect(
      modelNoticeText(
        notice('new-model', { ...tag, score: 0.85, previousScore: 0.8, testCount: 120 }),
      ),
    ).toEqual({
      title: 'A new tagging model for POS is in use',
      body: 'Score: 85%. Previous model: 80%.',
    });
    expect(
      modelNoticeText(notice('training-failed', { ...tag, failure: 'predicts-nothing' })),
    ).toEqual({
      title: 'The tagging model for POS failed to train',
      body: 'Its model proposed no value, so it will not be used.',
    });
  });

  it('say that the current model stays even with no score to show', () => {
    expect(modelNoticeText(notice('not-better', gloss)).body).toBe('The current model stays.');
    expect(modelNoticeText(notice('not-better', { ...gloss, score: 0.7 })).body).toBe(
      'The current model stays. New model: 70%.',
    );
    expect(modelNoticeText(notice('first-model', gloss)).body).toBeNull();
  });

  it('say why a training failed, an error with its own line', () => {
    expect(
      modelNoticeText(
        notice('training-failed', { task: 'gloss', field: 'Gloss', failure: 'out-of-memory' }),
      ),
    ).toEqual({
      title: 'The word analysis model for Gloss failed to train',
      body: 'Training ran out of GPU memory.',
    });
    expect(
      modelNoticeText(
        notice('training-failed', {
          task: 'gloss',
          field: 'Gloss',
          failure: 'error',
          failureDetail: 'ValueError: bad',
        }),
      ).body,
    ).toBe('It stopped on an error: ValueError: bad');
    expect(
      modelNoticeText(
        notice('training-failed', { task: 'speech-to-text', failure: 'predicts-nothing' }),
      ),
    ).toEqual({
      title: 'The speech-to-text model failed to train',
      body: 'Its model transcribed nothing, so it will not be used.',
    });
  });

  it('word them in French', async () => {
    await i18nTest.switchLanguage('fr', projectToolsFr);
    expect(
      modelNoticeText(notice('new-model', { ...gloss, score: 0.9, previousScore: 0.8 })),
    ).toEqual({
      title: 'Un nouveau modèle d’analyse des mots pour Gloss est en service',
      body: `Score${nbsp}: 90${nbsp}%. Modèle précédent${nbsp}: 80${nbsp}%.`,
    });
    expect(
      modelNoticeText(
        notice('training-failed', { task: 'gloss', field: 'Gloss', failure: 'interrupted' }),
      ),
    ).toEqual({
      title: 'Le modèle d’analyse des mots pour Gloss n’a pas pu être entraîné',
      body: 'Il a été arrêté avant la fin.',
    });
    expect(
      modelNoticeText(
        notice('first-model', { task: 'tag', field: 'POS', metric: 'wordAccuracy', score: 0.5 }),
      ).title,
    ).toBe('Le premier modèle d’étiquetage pour POS est en service');
  });

  it('leave a notice whose data does not read to the bell, which shows it as sent', () => {
    expect(modelNoticeText(notice('first-model', { task: 'ocr', field: 'X' }))).toBeNull();
    expect(modelNoticeText(notice('first-model', { task: 'gloss' }))).toBeNull();
    expect(modelNoticeText({ kind: 'models.first-model', data: null })).toBeNull();
    registerModelNotices();
    expect(noticeText(notice('first-model', { task: 'ocr' }))).toEqual({
      title: 'Sent title',
      body: 'Sent body',
    });
    expect(noticeText(notice('first-model', { ...gloss, score: 0.5 })).title).toBe(
      'The first word analysis model for Gloss is in use',
    );
  });
});
