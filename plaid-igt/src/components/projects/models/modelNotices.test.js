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
      title: 'First word analysis model for Gloss in use',
      body: 'Score: 86%.',
    });
    expect(
      modelNoticeText(notice('new-model', { ...gloss, score: 0.9, previousScore: 0.8 })),
    ).toEqual({
      title: 'New word analysis model for Gloss in use',
      body: 'Score: 90%, previously 80%.',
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
      title: 'New translation model for Free not better',
      body: 'Score: chrF 38.0. Current model: chrF 41.4.',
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
    ).toEqual({ title: 'New speech-to-text model in use', body: 'Score: CER 18.3%.' });
  });

  it('say why a training failed, an error with its own line', () => {
    expect(
      modelNoticeText(
        notice('training-failed', { task: 'gloss', field: 'Gloss', failure: 'out-of-memory' }),
      ),
    ).toEqual({
      title: 'Word analysis model for Gloss failed to train',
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
      title: 'Speech-to-text model failed to train',
      body: 'Its model transcribed nothing, so it was not used.',
    });
  });

  it('word them in French', async () => {
    await i18nTest.switchLanguage('fr', projectToolsFr);
    expect(
      modelNoticeText(notice('new-model', { ...gloss, score: 0.9, previousScore: 0.8 })),
    ).toEqual({
      title: 'Nouveau modèle d’analyse des mots pour Gloss en service',
      body: `Score${nbsp}: 90${nbsp}%, contre 80${nbsp}% auparavant.`,
    });
    expect(
      modelNoticeText(
        notice('training-failed', { task: 'gloss', field: 'Gloss', failure: 'interrupted' }),
      ),
    ).toEqual({
      title: 'Échec de l’entraînement du modèle d’analyse des mots pour Gloss',
      body: 'Il a été arrêté avant la fin.',
    });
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
      'First word analysis model for Gloss in use',
    );
  });
});
