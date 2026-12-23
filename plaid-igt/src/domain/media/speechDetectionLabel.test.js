import { describe, it, expect } from 'vitest';
import { speechDetectionLabel } from './speechDetectionLabel.js';

// What History titles a write of the document's speech detection.

const of = (n) => (n ? { regions: Array.from({ length: n * 2 }, (_, i) => i) } : null);

describe('speechDetectionLabel', () => {
  it.each([
    ['a run', ['detect'], 41, 'Detect speech (41 proposed segments)'],
    ['a run of one', ['detect'], 1, 'Detect speech (1 proposed segment)'],
    ['a run that finds nothing', ['detect'], 0, 'Detect speech (no speech found)'],
    [
      'a run edited at once',
      ['dismiss', 'detect', 'split'],
      3,
      'Detect speech and edit proposals (3 proposed segments)',
    ],
    ['a run, its options changed', ['detect', 'options'], 3, 'Detect speech (3 proposed segments)'],
    [
      'a run whose one proposal went into a segment',
      ['detect', 'mergeIntoSegment'],
      0,
      'Detect speech and edit proposals (0 proposed segments)',
    ],
    ['a run discarded whole', ['detect', 'clear'], 0, 'Discard proposed segments'],
    ['a run after a discard of all', ['clear', 'detect'], 2, 'Detect speech (2 proposed segments)'],
    ['a discard of all', ['split', 'clear'], 0, 'Discard proposed segments'],
    ['a discard of all, then a new one', ['clear', 'add'], 1, 'Edit proposed segments'],
    ['one discarded', ['dismiss'], 4, 'Discard proposed segment'],
    ['two discarded', ['dismiss', 'dismiss'], 4, 'Discard 2 proposed segments'],
    ['a split', ['split'], 4, 'Split proposed segment'],
    ['a merge', ['merge'], 4, 'Merge proposed segments'],
    ['a merge into a segment', ['mergeIntoSegment'], 4, 'Merge proposed segment into segment'],
    ['an edge moved', ['retime'], 4, 'Change times of proposed segment'],
    ['a segment’s wordless half', ['add'], 4, 'Add proposed segment'],
    ['a channel’s speaker', ['speaker'], 4, 'Set speaker of proposed segments'],
    ['a channel’s speaker cleared', ['clearSpeaker'], 4, 'Clear speaker of proposed segments'],
    ['a discard and the options', ['dismiss', 'options'], 4, 'Edit proposed segments'],
    ['several kinds of edit', ['dismiss', 'split'], 4, 'Edit proposed segments'],
    [
      'the options',
      ['options', 'options'],
      4,
      'Change speech detection options (4 proposed segments)',
    ],
  ])('%s', (_, actions, n, label) => {
    expect(speechDetectionLabel(actions, of(n), n)).toBe(label);
  });

  // A run over a recording partly transcribed: the toast says 1.
  it('counts the proposals shown, not every stretch kept', () => {
    expect(speechDetectionLabel(['detect'], of(41), 1)).toBe('Detect speech (1 proposed segment)');
    expect(speechDetectionLabel(['detect'], of(41), 0)).toBe('Detect speech (0 proposed segments)');
  });
});
