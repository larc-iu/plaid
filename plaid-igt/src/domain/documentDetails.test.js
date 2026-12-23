import { describe, it, expect } from 'vitest';
import { detailChanges } from './documentDetails.js';

// A document detail the app itself writes, in words. What is stored is as
// useVadProposals, the channel list and the direction setting store it.

const cuts = (over = {}) => ({
  media: '4096:abc',
  method: 'builtin:silero',
  methodName: 'Default',
  regions: [1.356, 2.868, 3.02, 4],
  dismissed: [],
  ...over,
});

describe('detailChanges', () => {
  it('says speech detection’s proposals, their method, the discarded and the speech', () => {
    expect(detailChanges('speechDetection', undefined, cuts())).toEqual([
      {
        label: 'Speech detection',
        before: '',
        after: '2 proposed segments from “Default”, 0 discarded, 0:02.492 of speech',
      },
    ]);
    expect(
      detailChanges('speechDetection', cuts(), cuts({ dismissed: ['vad-3.020-4.000'] })),
    ).toEqual([
      {
        label: 'Speech detection',
        before: '2 proposed segments from “Default”, 0 discarded, 0:02.492 of speech',
        after: '1 proposed segment from “Default”, 1 discarded, 0:01.512 of speech',
      },
    ]);
  });

  it('names a service by the name kept, and no method when none was kept', () => {
    const [by] = detailChanges(
      'speechDetection',
      cuts({ method: 'service:x', methodName: 'Pyannote' }),
      cuts({ method: 'service:x', methodName: undefined }),
    );
    expect(by.before).toBe('2 proposed segments from “Pyannote”, 0 discarded, 0:02.492 of speech');
    expect(by.after).toBe('2 proposed segments, 0 discarded, 0:02.492 of speech');
  });

  it('says a change its summary does not count', () => {
    expect(detailChanges('speechDetection', cuts(), cuts({ speakers: ['Ana', null] }))).toEqual([
      {
        label: 'Speech detection',
        before: '',
        after:
          '2 proposed segments from “Default”, 0 discarded, 0:02.492 of speech. Times or speakers changed.',
      },
    ]);
  });

  it('says the speaker on each channel', () => {
    expect(detailChanges('channelSpeakers', ['Ana', ''], ['Ana', 'Ben'])).toEqual([
      {
        label: 'Speakers per channel',
        before: 'Channel 1: Ana, Channel 2: no speaker',
        after: 'Channel 1: Ana, Channel 2: Ben',
      },
    ]);
    expect(detailChanges('channelSpeakers', ['Ana'], undefined)[0].after).toBe('');
  });

  it('says the text direction, and shows the rest of its key as stored', () => {
    expect(detailChanges('plaid', undefined, { textDirection: 'rtl' })).toEqual([
      { label: 'Text direction', before: 'Automatic', after: 'Right to left' },
    ]);
    expect(
      detailChanges(
        'plaid',
        { textDirection: 'ltr', other: 1 },
        { textDirection: 'ltr', other: 2 },
      ),
    ).toEqual([{ label: 'plaid', before: '{"other":1}', after: '{"other":2}' }]);
  });

  it('shows a key the app does not know, and a shape it does not write, as stored', () => {
    expect(detailChanges('mystery', { a: 1 }, 'x')).toEqual([
      { label: 'mystery', before: '{"a":1}', after: 'x' },
    ]);
    expect(detailChanges('speechDetection', null, { regions: [{ timeBegin: 1 }] })).toEqual([
      { label: 'speechDetection', before: '', after: '{"regions":[{"timeBegin":1}]}' },
    ]);
    expect(detailChanges('mystery', { a: 1 }, { a: 1 })).toEqual([]);
  });
});
