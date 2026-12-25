import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, sourceFiles, withMoved } from '@ui/test/apps.js';

// Unknown progress is null, never 0, and a new step starts with its fraction
// unknown (memory plaid_igt_service_run_idiom). A bar at 0% while the first
// answer is awaited reads as hung (beta review R4-5-7). Read off the source
// of igt and plaid-ui, their code in plaid-convert included.

const ROOTS = withMoved(['plaid-igt/src', 'plaid-ui/src']).map((t) => path.join(repoRoot(), t));

describe('progress', () => {
  it('never starts a step at a literal 0', () => {
    const found = ROOTS.flatMap((dir) => sourceFiles(dir)).flatMap((f) =>
      fs
        .readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) => (/\bpercent: 0(?![\d.])/.test(line) ? [`${f}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
