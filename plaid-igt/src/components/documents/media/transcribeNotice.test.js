import { describe, expect, it } from 'vitest';
import { transcribeNotice } from './transcribeNotice.js';

describe('transcribeNotice', () => {
  it('says nothing new was transcribed when every segment overlapped one already here', () => {
    expect(transcribeNotice({ segmentsAdded: 0, segmentsSkipped: 2 })).toEqual({
      level: 'warning',
      title: 'Nothing new to transcribe',
      message: 'Every segment heard overlaps one already here.',
    });
  });

  it('counts what was added, and what was skipped', () => {
    expect(transcribeNotice({ segmentsAdded: 1, segmentsSkipped: 0 }).message).toBe(
      'Added 1 segment.',
    );
    expect(transcribeNotice({ segmentsAdded: 3, segmentsSkipped: 1 })).toEqual({
      level: 'success',
      title: 'Transcription complete',
      message: 'Added 3 segments. Skipped 1 segment that overlaps segments already here.',
    });
  });

  it('says a recording with no speech in it gave nothing to transcribe', () => {
    expect(transcribeNotice({ segmentsAdded: 0, segmentsSkipped: 0, reason: 'no-speech' })).toEqual(
      {
        level: 'warning',
        title: 'Nothing to transcribe',
        message: 'No speech found in the recording.',
      },
    );
  });

  it('counts the proposed segments it heard nothing in', () => {
    expect(transcribeNotice({ segmentsAdded: 2, segmentsSkipped: 0, segmentsEmpty: 1 })).toEqual({
      level: 'success',
      title: 'Transcription complete',
      message: 'Added 2 segments. No speech found in 1 proposed segment.',
    });
    expect(
      transcribeNotice({ segmentsAdded: 1, segmentsSkipped: 1, segmentsEmpty: 3 }).message,
    ).toBe(
      'Added 1 segment. Skipped 1 segment that overlaps segments already here. No speech found in 3 proposed segments.',
    );
    expect(
      transcribeNotice({ segmentsAdded: 0, segmentsSkipped: 2, segmentsEmpty: 1 }).message,
    ).toBe('Every segment heard overlaps one already here. No speech found in 1 proposed segment.');
    expect(
      transcribeNotice({ segmentsAdded: 3, segmentsSkipped: 0, segmentsEmpty: 0 }).message,
    ).toBe('Added 3 segments.');
  });

  it('says proposed segments with no speech in any gave nothing to transcribe', () => {
    expect(
      transcribeNotice({
        segmentsAdded: 0,
        segmentsSkipped: 0,
        segmentsEmpty: 2,
        reason: 'no-speech',
      }),
    ).toEqual({
      level: 'warning',
      title: 'Nothing to transcribe',
      message: 'No speech found in the proposed segments.',
    });
  });

  it('counts the proposed segments shorter than a second, which were not heard', () => {
    expect(
      transcribeNotice({
        segmentsAdded: 2,
        segmentsSkipped: 0,
        segmentsEmpty: 1,
        segmentsShort: 3,
      }),
    ).toEqual({
      level: 'success',
      title: 'Transcription complete',
      message:
        'Added 2 segments. No speech found in 1 proposed segment. Skipped 3 proposed segments shorter than a second.',
    });
    expect(
      transcribeNotice({ segmentsAdded: 1, segmentsSkipped: 0, segmentsShort: 1 }).message,
    ).toBe('Added 1 segment. Skipped 1 proposed segment shorter than a second.');
  });

  it('says proposed segments all shorter than a second gave nothing to transcribe', () => {
    expect(
      transcribeNotice({
        segmentsAdded: 0,
        segmentsShort: 2,
        segmentsEmpty: 0,
        reason: 'no-speech',
      }),
    ).toEqual({
      level: 'warning',
      title: 'Nothing to transcribe',
      message: 'Skipped 2 proposed segments shorter than a second.',
    });
    expect(
      transcribeNotice({
        segmentsAdded: 0,
        segmentsShort: 1,
        segmentsEmpty: 2,
        reason: 'no-speech',
      }).message,
    ).toBe(
      'No speech found in 2 proposed segments. Skipped 1 proposed segment shorter than a second.',
    );
  });

  it('counts the proposed segments longer than a trained model can transcribe', () => {
    expect(
      transcribeNotice({ segmentsAdded: 4, segmentsSkipped: 0, segmentsShort: 1, segmentsLong: 2 })
        .message,
    ).toBe(
      'Added 4 segments. Skipped 1 proposed segment shorter than a second. Skipped 2 proposed segments longer than the model can transcribe.',
    );
    expect(
      transcribeNotice({ segmentsAdded: 0, segmentsLong: 1, reason: 'no-speech' }).message,
    ).toBe('Skipped 1 proposed segment longer than the model can transcribe.');
    expect(
      transcribeNotice({ segmentsAdded: 0, segmentsSkipped: 0, segmentsLong: 3 }).message,
    ).toBe(
      'No speech was added to the transcript. Skipped 3 proposed segments longer than the model can transcribe.',
    );
  });

  it('says what a second run replaced and what it left alone', () => {
    expect(
      transcribeNotice({
        segmentsAdded: 3,
        segmentsReplaced: 2,
        segmentsKept: 1,
        segmentsTangled: 0,
        segmentsUnchanged: 0,
        segmentsSkipped: 1,
      }),
    ).toEqual({
      level: 'success',
      title: 'Transcription complete',
      message:
        'Added 3 segments. Replaced 2 segments already here. Left 1 segment alone that a person made, checked or annotated, or whose sentence holds other text (“Replace segments a person made, checked or annotated” replaces it).',
    });
    expect(
      transcribeNotice({
        segmentsAdded: 1,
        segmentsReplaced: 1,
        segmentsTangled: 2,
        segmentsUnchanged: 4,
        segmentsSkipped: 2,
      }).message,
    ).toBe(
      'Added 1 segment. Replaced 1 segment already here. Left 2 segments alone that cannot be taken out without changing the text beside them. Kept 4 segments that came out the same.',
    );
  });

  it('says how many stretches beside a kept segment now have no text', () => {
    expect(
      transcribeNotice({
        segmentsAdded: 4,
        segmentsReplaced: 5,
        segmentsKept: 1,
        segmentsGaps: 2,
        segmentsSkipped: 3,
      }).message,
    ).toBe(
      'Added 4 segments. Replaced 5 segments already here. Left 1 segment alone that a person made, checked or annotated, or whose sentence holds other text (“Replace segments a person made, checked or annotated” replaces it). 2 stretches beside kept segments now have no text.',
    );
  });

  it('says why a second run wrote nothing', () => {
    expect(transcribeNotice({ segmentsAdded: 0, segmentsKept: 2, segmentsSkipped: 2 })).toEqual({
      level: 'warning',
      title: 'Nothing new to transcribe',
      message:
        'Left 2 segments alone that a person made, checked or annotated, or whose sentence holds other text (“Replace segments a person made, checked or annotated” replaces them).',
    });
    expect(
      transcribeNotice({ segmentsAdded: 0, segmentsUnchanged: 3, segmentsSkipped: 0 }).message,
    ).toBe('Kept 3 segments that came out the same.');
  });

  it('leaves a service that reports no counts to the fixed copy', () => {
    expect(transcribeNotice({ tokensCreated: 2 })).toBeNull();
    expect(transcribeNotice(null)).toBeNull();
  });
});
