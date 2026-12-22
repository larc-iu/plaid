import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// Every import in the folder is relative, so node loads it with no aliases.
it('loads in plain node', () => {
  const code = `const m = await import('./index.js'); console.log(typeof m.compileSearch)`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: resolve(import.meta.dirname),
    encoding: 'utf8',
  });
  expect(out.trim()).toBe('function');
});
