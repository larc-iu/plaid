import { describe, it, expect } from 'vitest';
import { maintainedLexicons } from './lexicon.js';

// FLEx "Add to a lexicon you maintain": the import's new project borrows the
// lexicon and writes its entries and fields, which takes a maintainer of the
// project the lexicon belongs to (core judges by that project's role, not by
// the project the import makes).
describe('maintainedLexicons', () => {
  const user = { id: 'me@x.org', isAdmin: false };
  const PROJECTS = [
    { id: 'pm', name: 'Mine', maintainers: ['me@x.org'] },
    { id: 'pw', name: 'Written', writers: ['me@x.org'] },
    { id: 'pr', name: 'Read', readers: ['me@x.org'] },
  ];
  const VOCABS = [
    { id: 'v-m', name: 'Maintained', project: 'pm' },
    { id: 'v-w', name: 'Written', project: 'pw' },
    { id: 'v-r', name: 'Read', project: 'pr' },
    { id: 'v-x', name: 'Elsewhere', project: 'px' },
    { id: 'v-half', name: 'Half', project: 'pm', config: { igt: { import: { projectId: 'pm' } } } },
  ];

  it('lists only the vocabularies of projects the user maintains, an unfinished import’s left out', () => {
    expect(maintainedLexicons(VOCABS, PROJECTS, user).map((v) => v.id)).toEqual(['v-m']);
  });

  it('lists every vocabulary whose project an admin has', () => {
    const admin = { id: 'a@x.org', isAdmin: true };
    expect(maintainedLexicons(VOCABS, PROJECTS, admin).map((v) => v.id)).toEqual([
      'v-m',
      'v-w',
      'v-r',
    ]);
  });
});
