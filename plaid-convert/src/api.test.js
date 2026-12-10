// The adapters are pure: each id source and time is the caller's, and a call
// without one is refused. The tool's entry gives the defaults
// (test/public.test.js).

import { describe, expect, it } from 'vitest';
import { planBuiltDocument, planNewProject, read, write } from './api.js';

const srt = () => [
  {
    name: 'story.srt',
    bytes: new TextEncoder().encode('1\n00:00:01,000 --> 00:00:02,000\nHello.\n'),
  },
];

describe('the adapters', () => {
  it('refuse a call with no id source or no time', async () => {
    await expect(read(srt(), { from: 'srt' })).rejects.toThrow(TypeError);
    expect(() => planNewProject({ projectName: 'P' })).toThrow(TypeError);
    expect(() => planBuiltDocument({ body: '' }, { textLayers: [] }, { name: 'D' })).toThrow(
      TypeError,
    );
    await expect(write({ project: {} }, { to: 'vtt' })).rejects.toThrow(TypeError);
  });
});
