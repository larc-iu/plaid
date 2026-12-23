import { describe, it, expect } from 'vitest';
import { srtFaults, textGridFaults, vttFaults } from '../../../e2e/fidelity/timedText.mjs';

// The checks `bb fidelity` holds every TextGrid, SubRip and WebVTT export to
// (e2e/fidelity/timedText.mjs): each passes a sound file and finds each fault
// planted in it.

const GRID = [
  'File type = "ooTextFile"',
  'Object class = "TextGrid"',
  '',
  'xmin = 0 ',
  'xmax = 2.5 ',
  'tiers? <exists> ',
  'size = 1 ',
  'item []: ',
  '    item [1]:',
  '        class = "IntervalTier" ',
  '        name = "Words" ',
  '        xmin = 0 ',
  '        xmax = 2.5 ',
  '        intervals: size = 2 ',
  '        intervals [1]:',
  '            xmin = 0 ',
  '            xmax = 1.25 ',
  '            text = "say ""hi""" ',
  '        intervals [2]:',
  '            xmin = 1.25 ',
  '            xmax = 2.5 ',
  '            text = "" ',
  '',
].join('\n');

describe('a TextGrid', () => {
  it('passes when sound', () => {
    expect(textGridFaults(GRID)).toEqual([]);
  });

  it.each([
    ['a gap between intervals', 'xmin = 1.25', 'xmin = 1.5'],
    ['an interval of no length', 'xmax = 1.25', 'xmax = 0'],
    [
      'a tier shorter than the grid',
      '        xmax = 2.5 \n        intervals',
      '        xmax = 2 \n        intervals',
    ],
    ['a wrong count', 'intervals: size = 2', 'intervals: size = 3'],
    ['too small a count', 'intervals: size = 2', 'intervals: size = 1'],
    ['a bare quote', 'say ""hi""', 'say "hi"'],
    ['a missing header', 'File type = "ooTextFile"\n', ''],
  ])('fails on %s', (_name, from, to) => {
    expect(GRID).toContain(from);
    expect(textGridFaults(GRID.replace(from, to))).not.toEqual([]);
  });
});

const SRT =
  '1\n00:00:01,250 --> 00:00:03,500\nperros <3 & corren.\n\n2\n00:00:02,000 --> 00:00:04,000\nAna: sí\n';

describe('a SubRip file', () => {
  it('passes when sound, with no cue at all too', () => {
    expect(srtFaults(SRT)).toEqual([]);
    expect(srtFaults('')).toEqual([]);
  });

  it.each([
    ['a wrong number', '\n2\n', '\n3\n'],
    ['a dot in a time', '01,250', '01.250'],
    ['an end before the start', '00:00:03,500', '00:00:01,000'],
    ['a cue with no text', 'Ana: sí\n', ''],
    ['a blank line inside a cue', 'Ana: sí', 'Ana:\n\nsí'],
  ])('fails on %s', (_name, from, to) => {
    expect(SRT).toContain(from);
    expect(srtFaults(SRT.replace(from, to))).not.toEqual([]);
  });
});

const VTT =
  'WEBVTT\n\n00:00:01.250 --> 00:00:03.500\n<v Ana>a &lt; b &amp; c\n\n00:00:02.000 --> 00:00:04.000\nsí\n';

describe('a WebVTT file', () => {
  it('passes when sound, with no cue at all too', () => {
    expect(vttFaults(VTT)).toEqual([]);
    expect(vttFaults('WEBVTT\n')).toEqual([]);
  });

  it.each([
    ['no first line', 'WEBVTT\n\n', ''],
    ['no blank line after it', 'WEBVTT\n\n', 'WEBVTT\n'],
    ['a comma in a time', '01.250', '01,250'],
    ['an end before the start', '00:00:03.500', '00:00:01.000'],
    ['cues out of order', '00:00:02.000', '00:00:01.000'],
    ['a bare ampersand', '&amp;', '&'],
    ['a bare less-than sign', '&lt;', '<'],
    ['an arrow in the text', '\nsí', '\nsí --> no'],
    ['a cue with no text', 'sí\n', ''],
  ])('fails on %s', (_name, from, to) => {
    expect(VTT).toContain(from);
    expect(vttFaults(VTT.replace(from, to))).not.toEqual([]);
  });
});
