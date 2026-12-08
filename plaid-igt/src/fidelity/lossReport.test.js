import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXPORT_FORMATS } from '../export/presets.js';
import { FEATURES, FEATURE_KEYS } from './catalog.js';
import { FEATURE_COPY, LOSS_GROUPS, NOT_READ_COPY, lostSentence } from './lossCopy.js';
import {
  EXPORT_LOSS_LISTS,
  LOSS_LISTS,
  lossReport,
  projectFeatures,
  targetLosses,
} from './lossReport.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// A project of two documents, keyed as snapshot.js keys one: three words and
// two glosses in the first, one word in the second, and a lexicon of two
// entries linked from one word.
const snapshot = () => {
  const doc = (name, body, words, glosses = []) => ({
    key: `${name}#1`,
    name,
    metadata: {},
    media: null,
    texts: [{ layer: 'text:baseline', body, metadata: {} }],
    tokens: [
      { key: `sentence:0-${body.length}`, layer: 'token:sentence', begin: 0, end: body.length },
      ...words.map(([b, e]) => ({ key: `word:${b}-${e}`, layer: 'token:word', begin: b, end: e })),
    ].map((t) => ({ precedence: null, metadata: {}, ...t })),
    spans: glosses.map(([b, e], i) => ({
      key: `span:word/Gloss|word:${b}-${e}`,
      order: i,
      layer: 'span:word/Gloss',
      tokens: [`word:${b}-${e}`],
      value: 'x',
      metadata: {},
    })),
    relations: [],
    links: [],
    comments: [],
  });
  const one = doc(
    'Lake',
    'ab cd ef',
    [
      [0, 2],
      [3, 5],
      [6, 8],
    ],
    [
      [0, 2],
      [3, 5],
    ],
  );
  one.links.push({ vocab: 'Lex#1', item: 'ab#1', tokens: ['word:0-2'], metadata: {} });
  return {
    name: 'p',
    config: { igt: { serviceDefaults: { gloss: {} } } },
    layers: [
      { key: 'token:word', name: 'Word', position: 0, config: {} },
      { key: 'span:word/Gloss', name: 'Gloss', position: 0, config: { igt: { scope: 'Word' } } },
    ],
    vocabularies: [
      {
        key: 'Lex#1',
        name: 'Lex',
        config: {},
        items: [
          { key: 'ab#1', form: 'ab', metadata: { gloss: 'water' } },
          { key: 'cd#1', form: 'cd', metadata: {} },
        ],
        comments: [],
      },
    ],
    documents: [one, doc('River', 'gh', [[0, 2]])],
    guidelines: [],
  };
};

describe('the loss report’s sentences', () => {
  it('name every catalog feature, under a group that has a heading and a sentence', () => {
    expect(Object.keys(FEATURE_COPY).sort()).toEqual([...FEATURE_KEYS].sort());
    for (const [key, copy] of Object.entries(FEATURE_COPY)) {
      expect(LOSS_GROUPS[copy.group], key).toBeDefined();
      expect(copy.unit, key).toMatch(/^[a-z][A-Za-z]*$/);
      expect(copy.lost, key).toMatch(/^This format /);
    }
    for (const group of Object.values(LOSS_GROUPS)) {
      expect(typeof group.label).toBe('string');
      expect(group.lost).toContain('{n, plural');
    }
  });

  it('give every feature that counts more than one thing its count', () => {
    // A sentence may leave the number out only where the detector counts
    // one thing (a language, a setting) or a second of something.
    const uncounted = Object.entries(FEATURE_COPY)
      .filter(([, c]) => !c.lost.includes('{n, plural'))
      .map(([k]) => k)
      .sort();
    expect(uncounted).toEqual(
      [
        'comment.secondAuthor',
        'layers.ignoredTokensBlacklist',
        'layers.ignoredTokensPunctuation',
        'layers.morphemesHidden',
        'layers.splitOnSpace',
        'layers.tokenizeNewTextOff',
        'link.secondVocabulary',
        'project.autoAnalysis',
        'project.languageMeta',
        'project.languageObject',
        'project.plaidSettings',
        'project.researchOptIn',
        'project.reviewedMembers',
        'project.serviceDefaults',
        'vocab.duplicateName',
        'vocab.second',
      ].sort(),
    );
  });

  it('mark as an import’s stamps only the tool and its details named on a value or a link', () => {
    const stamps = Object.entries(FEATURE_COPY)
      .filter(([, c]) => c.stamp)
      .map(([k]) => k)
      .sort();
    expect(stamps).toEqual([
      'link.provDetail',
      'link.provSource',
      'span.provDetail',
      'span.provSource',
    ]);
  });

  it('state a count in the language’s own words', () => {
    expect(lostSentence({ id: 'span.wordValue', count: 214 })).toBe(
      'This format has no place for 214 word annotation values.',
    );
    expect(lostSentence({ id: 'link.word', count: 1 })).toBe(
      'This format has no place for 1 link from a word to the lexicon.',
    );
  });

  it('use no word a field linguist would not, and never "item"', () => {
    const all = [
      ...Object.values(FEATURE_COPY).map((c) => c.lost),
      ...Object.values(LOSS_GROUPS).flatMap((g) => [g.label, g.lost]),
      ...Object.values(NOT_READ_COPY).map((c) => c.sentence),
    ];
    for (const s of all) {
      expect(s).not.toMatch(
        /\b(item|items|layer|layers|span|spans|provenance|metadata key|config)\b/i,
      );
    }
  });
});

describe('the loss lists', () => {
  it('are every list in ./formats, and every export format answers to one or to none', () => {
    const files = fs
      .readdirSync(path.join(here, 'formats'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => f.replace(/\.js$/, ''));
    expect(
      Object.values(LOSS_LISTS)
        .map((l) => l.id)
        .sort(),
    ).toEqual(files.sort());
    expect(Object.keys(EXPORT_LOSS_LISTS).sort()).toEqual(EXPORT_FORMATS.map((f) => f.id).sort());
    for (const id of Object.values(EXPORT_LOSS_LISTS)) {
      if (id !== null) expect(LOSS_LISTS[id]).toBeDefined();
    }
  });

  it('are read by no module that needs Node or React', () => {
    const shared = fs
      .readdirSync(here)
      .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
      .map((f) => path.join(here, f))
      .concat(fs.readdirSync(path.join(here, 'formats')).map((f) => path.join(here, 'formats', f)));
    for (const file of shared) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/from 'node:|from 'react|\.jsx'/);
    }
  });
});

describe('projectFeatures', () => {
  it('counts what the project holds, and names the documents where each count is theirs', () => {
    const features = projectFeatures(snapshot());
    const byId = Object.fromEntries(features.map((f) => [f.id, f]));
    expect(byId['token.word']).toEqual({
      id: 'token.word',
      group: 'words',
      unit: 'word',
      count: 4,
      documents: [
        { document: 1, name: 'Lake', count: 3 },
        { document: 2, name: 'River', count: 1 },
      ],
      inDocuments: 2,
    });
    expect(byId['span.wordValue'].documents).toEqual([{ document: 1, name: 'Lake', count: 2 }]);
    // An entry nothing links to is a fact of the lexicon, not of a document.
    expect(byId['item.unlinked']).toEqual({
      id: 'item.unlinked',
      group: 'entries',
      unit: 'entry',
      count: 1,
    });
    expect(byId['token.morphemeForm']).toBeUndefined();
  });

  it('leaves Plaid’s own settings and an import’s stamps out for a project a conversion made', () => {
    expect(projectFeatures(snapshot()).map((f) => f.id)).toContain('project.serviceDefaults');
    expect(projectFeatures(snapshot(), { fromPlaid: false }).map((f) => f.id)).not.toContain(
      'project.serviceDefaults',
    );
  });

  it('counts nothing in an empty project', () => {
    const empty = { config: {}, layers: [], vocabularies: [], documents: [], guidelines: [] };
    expect(projectFeatures(empty)).toEqual([]);
  });
});

describe('targetLosses', () => {
  it('says what a format with a loss list keeps, changes and loses, by group', () => {
    const features = projectFeatures(snapshot(), { fromPlaid: false });
    const elan = targetLosses(features, 'elan');
    expect(elan.list).toBe('elan');
    expect(elan.summary.checked).toBe(true);
    expect(elan.summary.present).toBe(features.length);
    const { kept, changed, lost: lostCount, unknown } = elan.summary;
    expect(kept + changed + lostCount + unknown).toBe(features.length);
    const lost = elan.lost.map((f) => f.id);
    // An .eaf holds no lexicon (formats/elan.js).
    expect(lost).toEqual(expect.arrayContaining(['vocab.linked', 'link.word', 'item.gloss']));
    expect(lost).not.toContain('token.word');
    const links = elan.lost.find((f) => f.id === 'link.word');
    expect(links.sentence).toBe('This format has no place for 1 link from a word to the lexicon.');
    expect(links.kind).toBe('inherent');
    expect(elan.groups.find((g) => g.id === 'links')).toEqual({
      id: 'links',
      label: 'Links to the lexicon',
      lost: 1,
      sentence: 'Links to the lexicon: 1 kind of data lost.',
    });
    expect(elan.sentence).toMatch(/^Of the \d+ kinds of data in this project, this format keeps/);
  });

  it('loses nothing to the archive, and gives no verdict where there is no list', () => {
    const features = projectFeatures(snapshot());
    expect(targetLosses(features, 'plaid-igt-json').lost).toEqual([]);
    for (const to of ['textgrid', 'srt', 'vtt']) {
      const r = targetLosses(features, to);
      expect(r.summary).toMatchObject({ checked: false, kept: 0, lost: 0 });
      expect(r.unknown).toEqual(features.map((f) => f.id));
      expect(r.sentence).toBe('What this format keeps has not been checked.');
    }
    expect(() => targetLosses(features, 'docx')).toThrow(/No export format "docx"/);
  });

  it('gives the report as plain data', () => {
    const report = lossReport(projectFeatures(snapshot()), {
      targets: Object.keys(EXPORT_LOSS_LISTS),
      notRead: [{ id: 'textsOff', count: 2 }],
    });
    expect(structuredClone(report)).toEqual(report);
    expect(report.catalog).toBe(FEATURES.length);
    expect(report.scope).toBe(
      `Only the ${FEATURES.length} kinds of data Plaid checks for are counted.`,
    );
    expect(report.notRead).toEqual([
      { id: 'textsOff', count: 2, unit: 'text', sentence: '2 texts not read.' },
    ]);
  });
});
