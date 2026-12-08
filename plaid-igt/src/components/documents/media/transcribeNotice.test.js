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

  it('leaves a service that reports no counts to the fixed copy', () => {
    expect(transcribeNotice({ tokensCreated: 2 })).toBeNull();
    expect(transcribeNotice(null)).toBeNull();
  });
});
