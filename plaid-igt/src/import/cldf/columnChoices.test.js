import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GLOSS_SCOPES, READ_COMPONENTS, columnMapping, columnScopes } from './buildDocuments.js';
import { cldfProjectName, cldfSource } from './importEngine.js';
import { nativeProjectName, nativeSource } from '../native/importEngine.js';

// The CLDF review's own rules, shared with the converter.

describe('a column CLDF has no term for', () => {
  it('goes to a sentence, or for a list column to a word, morpheme or orthography too', () => {
    expect(columnScopes({ canBePerWord: false })).toEqual(['Sentence']);
    expect(columnScopes({ canBePerWord: true })).toEqual([
      'Sentence',
      'Word',
      'Morpheme',
      'Orthography',
    ]);
    expect(GLOSS_SCOPES).toEqual(['Morpheme', 'Word']);
  });

  it('keeps its scope and name when switched off, and its name when switched on', () => {
    const named = { scope: 'Word', name: 'Tags', enabled: true };
    expect(columnMapping(named, 'tags', null)).toEqual({ ...named, enabled: false });
    expect(columnMapping(named, 'tags', 'Sentence')).toEqual({
      scope: 'Sentence',
      name: 'Tags',
      enabled: true,
    });
    expect(columnMapping(undefined, 'tags', 'Sentence')).toEqual({
      scope: 'Sentence',
      name: 'tags',
      enabled: true,
    });
  });
});

describe('a new project from a dataset or an archive', () => {
  it("is named after the dataset's title, else the file", () => {
    expect(cldfProjectName({ title: 'Lake' }, 'x.zip')).toBe('Lake');
    expect(cldfProjectName({ title: '' }, 'lake-cldf.ZIP')).toBe('lake-cldf');
    expect([cldfSource({ title: 'Lake' }), cldfSource({})]).toEqual(['Lake', null]);
  });

  it("is named after the archive's project, else the file", () => {
    expect(nativeProjectName({ project: { name: 'Lake' } }, 'x.zip')).toBe('Lake');
    expect(nativeProjectName({}, 'lake.zip')).toBe('lake');
    expect([nativeSource({ project: { name: 'Lake' } }), nativeSource({})]).toEqual(['Lake', null]);
  });
});

describe('the components the import reads', () => {
  it('are the ones its code names, so a conversion reports the rest as not read', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const named = new Set();
    for (const f of fs
      .readdirSync(here)
      .filter((n) => /^[a-z]\w*\.js$/.test(n) && !n.includes('test'))) {
      const text = fs.readFileSync(path.join(here, f), 'utf8');
      for (const m of text.matchAll(/components\??\.([A-Z]\w+)/g)) named.add(m[1]);
    }
    expect([...named].sort()).toEqual([...READ_COMPONENTS].sort());
  });
});
