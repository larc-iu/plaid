import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { operationOf } from '@ui/domain/writeLabel.js';

// A segment's writes are named for what people know them as. Their labels are
// the toast's title when one is refused and, through operationOf, the name of
// the History entry, where "Create alignment" said a word the tab never uses
// (MEDIAHUNT MH-4). The stored audit kinds and the code keep their names.
const HERE = dirname(fileURLToPath(import.meta.url));

const labelsIn = (file) =>
  [...readFileSync(join(HERE, file), 'utf8').matchAll(/msg\(\s*'([^']*)'/g)].map((m) => m[1]);

describe('segment write labels', () => {
  it('never say alignment', () => {
    const labels = labelsIn('alignment.js');
    expect(labels.length).toBeGreaterThan(10);
    expect(labels.filter((label) => /align/i.test(label))).toEqual([]);
  });

  it('name the History entry of a new segment Create segment', () => {
    expect(labelsIn('alignment.js')).toContain('Failed to create segment');
    expect(operationOf('Failed to create segment')).toBe('Create segment');
    expect(operationOf('Failed to update segment times')).toBe('Update segment times');
  });
});
