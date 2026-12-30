import { describe, expect, it } from 'vitest';

import {
  analyzeNotice,
  analyzeParts,
  partsNotice,
  translateNotice,
  translateParts,
} from './analyzeNotice.js';

describe('analyzeNotice', () => {
  it('words an analyze step from its counts', () => {
    expect(analyzeNotice({ wordsWritten: 3, skipped: { protected: 0, unaligned: 0 } })).toEqual({
      level: 'success',
      title: 'Auto-analyze',
      message: 'Proposed analyses for 3 words.',
    });
  });

  it('says the sentences too long for the translation model apart, by their code', () => {
    const notice = translateNotice({
      sentencesWritten: 4,
      sentencesFailed: [
        { sentenceId: 's1', reason: 'too long for the model to translate whole', code: 'too-long' },
        { sentenceId: 's2', reason: 'too long for the model to translate whole', code: 'too-long' },
        { sentenceId: 's3', reason: 'model error' },
      ],
    });
    expect(notice.message).toBe(
      'Proposed translations for 4 sentences, could not translate 1 sentence, left 2 sentences untranslated, too long for the model to translate whole.',
    );
  });

  it('says a step whose model was down wrote nothing (REV-W3-SVC F2)', () => {
    const notice = analyzeNotice({
      wordsWritten: 0,
      sentencesFailed: [{ sentenceId: 's1', reason: 'model error' }, { sentenceId: 's2' }],
      sentencesNotAsked: ['s3', 's4', 's5'],
    });
    expect(notice.level).toBe('warning');
    expect(notice.message).toBe(
      'Could not analyze 2 sentences, stopped early: the model did not answer (3 sentences not asked).',
    );
  });

  it('names the words the model gave no analysis (REV-W3-SVC F10)', () => {
    const notice = analyzeNotice({ wordsWritten: 0, skipped: { unaligned: 4 } });
    expect(notice).toEqual({
      level: 'warning',
      title: 'Auto-analyze',
      message: 'Got no analysis for 4 words.',
    });
    expect(analyzeParts({ wordsWritten: 2, skipped: { unaligned: 1 } }).parts).toEqual([
      'proposed analyses for 2 words',
      'got no analysis for 1 word',
    ]);
  });

  it('names a context field the run went without', () => {
    expect(analyzeParts({ translationFieldMissing: 'Free' }).parts).toEqual([
      'read no translations (no sentence field “Free”)',
    ]);
  });
});

describe('words with an unconfirmed copy of an analysis', () => {
  it('are said as left alone, apart from a person’s own', () => {
    expect(analyzeParts({ skipped: { protected: 1, precedent: 2 } }, 'Replace').parts).toEqual([
      'left 1 word with a person’s morphemes or morpheme glosses alone (“Replace” replaces them)',
      'left 2 words with a copied analysis alone (“Replace” replaces them)',
    ]);
    expect(analyzeNotice({ skipped: { precedent: 1 } }).message).toBe(
      'Left 1 word with a copied analysis alone.',
    );
  });
});

describe('translateNotice', () => {
  it('words a translate step from its counts', () => {
    expect(translateNotice({ sentencesWritten: 1 }).message).toBe(
      'Proposed translations for 1 sentence.',
    );
    expect(translateParts({ sentencesNotAsked: ['s2'], glossFieldMissing: 'Gloss' }).parts).toEqual(
      [
        'stopped early: the model did not answer (1 sentence not asked)',
        'read no glosses (no morpheme field “Gloss”)',
      ],
    );
  });

  it('says the sentences left with a person’s translation, and the switch that replaces them', () => {
    const result = { sentencesWritten: 3, skipped: { protected: 7, empty: 0 } };
    expect(translateNotice(result).message).toBe(
      'Proposed translations for 3 sentences, left 7 sentences with a person’s translation alone.',
    );
    expect(translateParts({ skipped: { protected: 1 } }, 'Replace').parts).toEqual([
      'left 1 sentence with a person’s translation alone (“Replace” replaces them)',
    ]);
  });

  it('says nothing new when a run had nothing to report', () => {
    expect(partsNotice({ parts: [], wrote: false }).message).toBe('Nothing new to apply.');
    expect(translateNotice({}).level).toBe('warning');
  });
});
