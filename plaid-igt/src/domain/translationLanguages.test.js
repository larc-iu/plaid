import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translationLanguageName, translationLanguages } from './translationLanguages.js';

// The picker's list is a hand copy of the NLLB plug-in's language table in
// plaid-models. Read that file by path, so a language added to or dropped
// from one side fails here (the copy went stale once, round 2026-12-13).
const NLLB = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../plaid-models/src/plaid_models/plugins/nllb.py',
  ),
  'utf8',
);

// The body of a Python dict literal `NAME = {...}`, written on one line or
// closed by a `}` alone on a line.
const dictBody = (name) => {
  const m =
    NLLB.match(new RegExp(`^${name} = \\{(.*)\\}$`, 'm')) ??
    NLLB.match(new RegExp(`^${name} = \\{\n([\\s\\S]*?)^\\}`, 'm'));
  if (!m) throw new Error(`no ${name} in nllb.py`);
  return m[1];
};

const backendTags = () => {
  const languages = [
    ...dictBody('LANGUAGES').matchAll(/'([a-z]{2,3})':\s*'[a-z]{3}_[A-Za-z]{4}'/g),
  ].map((m) => m[1]);
  // (primary, script) pairs, which a tag names as primary-Script.
  const scripts = [...dictBody('SCRIPTS').matchAll(/\('([a-z]{2,3})',\s*'([A-Z][a-z]{3})'\)/g)].map(
    (m) => `${m[1]}-${m[2]}`,
  );
  return [...languages, ...scripts];
};

describe('the translation language list', () => {
  it('is exactly the NLLB plug-in’s languages and scripts', () => {
    const backend = backendTags();
    expect(backend.length).toBeGreaterThan(100);
    const app = translationLanguages('en').map((l) => l.tag);
    expect(new Set(app).size).toBe(app.length);
    expect([...app].sort()).toEqual([...new Set(backend)].sort());
  });

  it('names every language, sorted by name', () => {
    const list = translationLanguages('en');
    expect(list.find((l) => l.tag === 'en').name).toBe('English');
    const names = list.map((l) => l.name);
    expect(names).toEqual([...names].sort(new Intl.Collator('en').compare));
    expect(translationLanguageName('', 'en')).toBe('');
  });
});
