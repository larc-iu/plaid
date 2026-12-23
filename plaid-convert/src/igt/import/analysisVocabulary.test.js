import { describe, expect, it } from 'vitest';
import { markedTypeOf, readMorphForm } from './elan/buildDocuments.js';
import {
  analysisCounts,
  entryFieldNames,
  entryFieldTies,
  entryKey,
  glossFieldOf,
  groupAnalysis,
  planEntries,
  vocabularyFields,
  vocabularyTarget,
} from './analysisVocabulary.js';

// A vocabulary from the import's own analysis: the key entries are matched
// by, the grouping of morphemes, and which vocabulary and fields it uses.

const marked = (written) => {
  if (written == null) return { form: written };
  const { form } = readMorphForm(written);
  const markedType = markedTypeOf(written);
  return markedType ? { form, markedType } : { form };
};

// A built document of one sentence: each word `[text, [[form, gloss, type,
// pos]...]]`, the text laid out with a space between words.
const doc = (words) => {
  let body = '';
  const out = [];
  for (const [text, morphemes] of words) {
    if (body) body += ' ';
    const begin = [...body].length;
    body += text;
    out.push({
      begin,
      end: begin + [...text].length,
      fields: {},
      // A form written with "-" or "=" is read as the ELAN build reads it:
      // the markers off, the type they give as `markedType`.
      morphemes: morphemes.map(([written, gloss, morphType = null, pos]) => ({
        ...marked(written),
        morphType,
        fields: { ...(gloss != null ? { Gloss: gloss } : {}), ...(pos ? { POS: pos } : {}) },
      })),
    });
  }
  return { body, words: out, sentences: [{ begin: 0, end: [...body].length }] };
};
const opts = { glossFields: ['Gloss'], glossKey: 'gloss' };
const shape = (groups) => groups.map((g) => [g.form, g.morphType, g.gloss, g.uses.length]);

describe('the entry key', () => {
  it('sets case and composition aside in the form, and keeps the type and the gloss', () => {
    const composed = 'café';
    const decomposed = 'café';
    expect(entryKey(composed, null, 'x')).toBe(entryKey(decomposed.toUpperCase(), null, 'x'));
    expect(entryKey('s', 'suffix', 'PL')).not.toBe(entryKey('s', null, 'PL'));
    expect(entryKey('s', null, 'PL')).not.toBe(entryKey('s', null, 'pl'));
    expect(entryKey(' s ', null, ' PL ')).toBe(entryKey('s', null, 'PL'));
    // Spaces inside a gloss count as one, but a space is never dropped.
    expect(entryKey('s', null, 'go  out')).toBe(entryKey('s', null, 'go out'));
    expect(entryKey('s', null, 'go\tout')).toBe(entryKey('s', null, 'go out'));
    expect(entryKey('s', null, '3SG. PL')).not.toBe(entryKey('s', null, '3SG.PL'));
  });
});

describe('the grouping', () => {
  it('makes one entry of morphemes alike in form, type and gloss, with the most frequent spelling', () => {
    const groups = groupAnalysis(
      [
        doc([
          ['Kai', [['Kai', 'go']]],
          ['kai', [['kai', 'go']]],
        ]),
        doc([['kai', [['kai', 'go']]]]),
      ],
      opts,
    );
    expect(shape(groups)).toEqual([['kai', null, 'go', 3]]);
    expect(groups[0].uses).toEqual([
      { document: 0, morpheme: 0 },
      { document: 0, morpheme: 1 },
      { document: 1, morpheme: 0 },
    ]);
  });

  it('keeps homonyms with different glosses, and one form under two types, apart', () => {
    const groups = groupAnalysis(
      [
        doc([
          ['kai', [['kai', 'go']]],
          ['kai', [['kai', 'eat']]],
          [
            'nas',
            [
              ['na', 'see'],
              ['s', 'PL', 'suffix'],
            ],
          ],
          ['s', [['s', 'PL']]],
        ]),
      ],
      opts,
    );
    expect(shape(groups)).toEqual([
      ['kai', null, 'go', 1],
      ['kai', null, 'eat', 1],
      ['na', null, 'see', 1],
      ['s', 'suffix', 'PL', 1],
      ['s', null, 'PL', 1],
    ]);
  });

  it('leaves out a morpheme with no gloss or an empty one, and takes its word for a missing form', () => {
    const d = doc([
      ['kai', [['kai', '  ']]],
      [
        'nas',
        [
          ['na', null],
          ['', 'PL'],
        ],
      ],
      ['lo', [[null, 'the']]],
    ]);
    const groups = groupAnalysis([d], opts);
    // The empty form is not its word's: only a form that is null is.
    expect(shape(groups)).toEqual([['lo', null, 'the', 1]]);
    expect(groups[0].uses).toEqual([{ document: 0, morpheme: 3 }]);
  });

  it('makes no entry of a mark in angle brackets, such as a pause (RP27 M3)', () => {
    const d = doc([
      ['<p:>', [['<p:>', '<p:>']]],
      ['kai', [['kai', 'go']]],
      ['<p:>', [['<p:>', '<p:>']]],
    ]);
    const groups = groupAnalysis([d], opts);
    expect(shape(groups)).toEqual([['kai', null, 'go', 1]]);
    expect(groups[0].uses).toEqual([{ document: 0, morpheme: 1 }]);
  });

  it('takes the first gloss field with a value, and each entry field’s most frequent value', () => {
    const d = doc([
      ['kai', [['kai', 'go', null, 'v']]],
      ['kai', [['kai', 'go', null, 'v']]],
      ['kai', [['kai', 'go', null, 'n']]],
      ['kai', [['kai', 'go']]],
    ]);
    const [g] = groupAnalysis([d], {
      ...opts,
      glossFields: ['Other', 'Gloss'],
      entryFields: [{ name: 'POS', key: 'pos' }],
    });
    expect(g.values).toEqual({ pos: 'v' });
    expect(g.uses).toHaveLength(4);
  });

  it('links to the entry already there of the same key, and makes the rest', () => {
    const existing = [
      { id: 'e1', form: 'Kai', metadata: { gloss: 'go' } },
      { id: 'e2', form: 'kai', metadata: { gloss: 'go' } },
      { id: 'h', form: 's', metadata: { morphType: 'suffix' } },
      { id: 'e3', form: 's', metadata: { gloss: 'PL', parent: 'h' } },
      { id: 'e4', form: 'na', metadata: {} },
    ];
    const groups = groupAnalysis(
      [
        doc([
          ['kai', [['kai', 'go']]],
          [
            'nas',
            [
              ['na', 'see'],
              ['s', 'PL', 'suffix'],
            ],
          ],
        ]),
      ],
      { ...opts, existing },
    );
    // The first of two alike, and a sense going by its headword's type.
    expect(groups.map((g) => g.item)).toEqual(['e1', null, 'e3']);
    expect(analysisCounts(groups)).toEqual({ entries: 1, links: 2 });
  });
});

describe('the entries', () => {
  it('are made for the keys no entry has, in key order, with gloss, type and entry fields', () => {
    let n = 0;
    const mint = () => `id${(n += 1)}`;
    const groups = groupAnalysis(
      [
        doc([
          [
            'nas',
            [
              ['na', 'see', null, 'v'],
              ['s', 'PL', 'suffix'],
            ],
          ],
        ]),
      ],
      { ...opts, entryFields: [{ name: 'POS', key: 'pos' }] },
    );
    groups.push({ ...groups[0], key: 'zz', item: 'old' });
    const { items, itemOf } = planEntries(groups, { glossKey: 'gloss', mint });
    expect(items).toEqual([
      { id: 'id1', form: 'na', metadata: { gloss: 'see', pos: 'v' } },
      { id: 'id2', form: 's', metadata: { gloss: 'PL', morphType: 'suffix' } },
    ]);
    expect(itemOf.get('zz')).toBe('old');
    expect(itemOf.get(groups[0].key)).toBe('id1');
  });
});

// A project read: its own vocabularies and a borrowed one, and a morpheme
// field tied to `gloss`.
const project = (vocabs, fields = []) => ({
  id: 'p',
  vocabs,
  textLayers: [
    {
      id: 'tl',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          id: 'm',
          config: { plaid: { role: 'morpheme' } },
          spanLayers: fields.map(([name, lexiconField]) => ({
            id: name,
            name,
            config: { igt: { scope: 'Morpheme', ...(lexiconField ? { lexiconField } : {}) } },
          })),
        },
      ],
    },
  ],
});
const vocab = (id, home, fields = {}, extra = {}) => ({
  id,
  name: id,
  project: home,
  config: { igt: { fields, ...extra } },
});

describe('the vocabulary', () => {
  it('is new for a project with none of its own', () => {
    expect(vocabularyTarget(project([]))).toBeNull();
    expect(vocabularyTarget(project([vocab('shared', 'other')]))).toBeNull();
    expect(vocabularyTarget(project([vocab('busy', 'p', {}, { import: {} })]))).toBeNull();
  });

  it('is the first of the project’s own, else the one declaring the key its gloss field is tied to', () => {
    const a = vocab('a', 'p', { meaning: { role: 'definition' } });
    const b = vocab('b', 'p', { meaning: { role: 'gloss' } });
    expect(vocabularyTarget(project([a, b])).id).toBe('a');
    expect(vocabularyTarget(project([a, b], [['Gloss', 'meaning']])).id).toBe('b');
  });

  it('fills the keys the chosen fields are tied to, else the vocabulary’s gloss key and each field’s own name', () => {
    const p = project(
      [vocab('a', 'p', { meaning: { role: 'gloss' }, cat: { role: 'pos' } })],
      [
        ['Gloss', 'meaning'],
        ['Cat', 'cat'],
      ],
    );
    expect(
      vocabularyFields(p, p.vocabs[0], { glossFields: ['Gloss'], entryFields: ['Cat'] }),
    ).toEqual({
      glossFields: ['Gloss'],
      glossKey: 'meaning',
      entryFields: [{ name: 'Cat', key: 'cat' }],
    });
    // Fields tied to nothing: the vocabulary's gloss key, and each entry
    // field under its own name.
    const q = project([vocab('a', 'p', { Gloss: { role: 'gloss' }, Kind: { role: 'pos' } })]);
    expect(
      vocabularyFields(q, q.vocabs[0], { glossFields: ['gl'], entryFields: ['ps'] }),
    ).toMatchObject({ glossKey: 'Gloss', entryFields: [{ name: 'ps', key: 'ps' }] });
    // A new vocabulary: its own gloss key.
    expect(
      vocabularyFields(project([]), null, { glossFields: ['ge'], entryFields: ['ps'] }),
    ).toEqual({
      glossFields: ['ge'],
      glossKey: 'gloss',
      entryFields: [{ name: 'ps', key: 'ps' }],
    });
  });

  it('takes no entry field unless one is chosen, nor one tied to the gloss or the morpheme type', () => {
    const p = project([vocab('a', 'p', { pos: { role: 'pos' } })], [['pos', 'pos']]);
    expect(vocabularyFields(p, p.vocabs[0], { glossFields: ['gl'] })).toMatchObject({
      entryFields: [],
    });
    const q = project([], [['Gloss', 'gloss']]);
    expect(
      vocabularyFields(q, null, { glossFields: ['gl'], entryFields: ['Gloss', 'morphType'] })
        .entryFields,
    ).toEqual([]);
  });
});

describe('the entry fields a tier kept once per entry may fill', () => {
  it('are a new vocabulary’s standard ones, the part of speech among them, by key', () => {
    // Never the status, a closed list a tier's values would not fit.
    expect(entryFieldNames(project([]))).toEqual(['pos', 'definition']);
    // A name chosen among them fills that very key.
    expect(
      vocabularyFields(project([]), null, { glossFields: ['ge'], entryFields: ['pos'] })
        .entryFields,
    ).toEqual([{ name: 'pos', key: 'pos' }]);
  });

  it('are the target vocabulary’s, its gloss and morpheme type left out', () => {
    const p = project([
      vocab('a', 'p', { meaning: { role: 'gloss' }, cat: { role: 'pos' }, morphType: {} }),
    ]);
    expect(entryFieldNames(p)).toEqual(['cat']);
  });

  it('are named by the project’s morpheme field tied to them, which fills the same key', () => {
    const v = vocab('a', 'p', { gloss: { role: 'gloss' }, pos: { role: 'pos' }, def: {} });
    const tied = project(
      [v],
      [
        ['Gloss', 'gloss'],
        ['POS', 'pos'],
      ],
    );
    expect(entryFieldNames(tied)).toEqual(['POS', 'def']);
    expect(entryFieldTies(tied)).toEqual({ pos: 'POS' });
    expect(
      vocabularyFields(tied, v, { glossFields: ['Gloss'], entryFields: ['POS'] }).entryFields,
    ).toEqual([{ name: 'POS', key: 'pos' }]);
    // A morpheme field of the key's own name keeps it.
    const own = project(
      [v],
      [
        ['POS', 'pos'],
        ['pos', null],
      ],
    );
    expect(entryFieldTies(own)).toEqual({});
  });

  it('leave out a field of a closed list, and keep one of a list open to more', () => {
    const v = vocab('a', 'p', {
      gloss: { role: 'gloss' },
      cat: { tagset: 'cats' },
      kind: { tagset: 'kinds' },
    });
    v.config.igt.tagsets = { cats: { mode: 'closed', values: [] }, kinds: { mode: 'suggest' } };
    expect(entryFieldNames(project([v]))).toEqual(['kind']);
  });
});

describe('the project’s gloss field', () => {
  it('is the morpheme field tied to a key of the gloss role, else none', () => {
    const v = vocab('a', 'p', { meaning: { role: 'gloss' }, note: { role: 'definition' } });
    expect(
      glossFieldOf(
        project(
          [v],
          [
            ['Notes', 'note'],
            ['Gloss', 'meaning'],
          ],
        ),
      ),
    ).toBe('Gloss');
    expect(glossFieldOf(project([v], [['Gloss', null]]))).toBeNull();
    expect(glossFieldOf(project([]))).toBeNull();
  });
});

describe('morpheme types from the dashes (owner, 2026-12-18: "Form and gloss, type from the dashes")', () => {
  it('tells "-s" from "s-" within one import, each entry with the type its dashes give', () => {
    const groups = groupAnalysis(
      [
        doc([
          [
            'nas',
            [
              ['na', 'see'],
              ['-s', 'PL'],
            ],
          ],
          [
            'sna',
            [
              ['s-', 'PL'],
              ['na', 'see'],
            ],
          ],
          [
            'nas',
            [
              ['na', 'see'],
              ['-s', 'PL'],
            ],
          ],
        ]),
      ],
      opts,
    );
    expect(shape(groups)).toEqual([
      ['na', null, 'see', 3],
      ['s', 'suffix', 'PL', 2],
      ['s', 'prefix', 'PL', 1],
    ]);
    const { items } = planEntries(groups, {
      glossKey: 'gloss',
      mint: (() => {
        let i = 0;
        return () => `i${++i}`;
      })(),
    });
    expect(items.map((it) => [it.form, it.metadata.morphType ?? null])).toEqual([
      ['na', null],
      ['s', 'prefix'],
      ['s', 'suffix'],
    ]);
  });

  // Entries as the FLEx importer writes them (lexiconPlan: FLEx's type in
  // metadata, the form bare) and as the bulk import does (entryForm: "-s"
  // the suffix "s").
  const FLEX = [
    { id: 'f1', form: 'kai', metadata: { gloss: 'go', morphType: 'stem' } },
    { id: 'f2', form: 's', metadata: { gloss: 'PL', morphType: 'suffix' } },
  ];
  const BULK = [
    { id: 'b1', form: 'kai', metadata: { gloss: 'go', morphType: 'root' } },
    { id: 'b2', form: 's', metadata: { gloss: 'PL', morphType: 'prefix' } },
    { id: 'b3', form: 's', metadata: { gloss: 'PL', morphType: 'suffix' } },
  ];
  const nas = [
    doc([
      [
        'kaias',
        [
          ['kai', 'go'],
          ['-s', 'PL'],
        ],
      ],
      [
        'skai',
        [
          ['s-', 'PL'],
          ['kai', 'go'],
        ],
      ],
    ]),
  ];

  it('links a morpheme with no type to the first entry of its form and gloss, whatever its type', () => {
    expect(
      groupAnalysis(nas, { ...opts, existing: FLEX }).map((g) => [g.form, g.morphType, g.item]),
    ).toEqual([
      ['kai', null, 'f1'],
      ['s', 'suffix', 'f2'],
      ['s', 'prefix', null],
    ]);
    expect(groupAnalysis(nas, { ...opts, existing: BULK }).map((g) => g.item)).toEqual([
      'b1',
      'b3',
      'b2',
    ]);
  });

  it('links a typed morpheme to an entry of its form and gloss with no type, its own type first', () => {
    const untyped = [
      { id: 'u1', form: 's', metadata: { gloss: 'PL' } },
      { id: 'u2', form: 's', metadata: { gloss: 'PL', morphType: 'prefix' } },
    ];
    const one = [doc([['nas', [['-s', 'PL']]]])];
    expect(groupAnalysis(one, { ...opts, existing: untyped })[0].item).toBe('u1');
    const typedToo = [
      ...untyped,
      { id: 'u3', form: 's', metadata: { gloss: 'PL', morphType: 'suffix' } },
    ];
    expect(groupAnalysis(one, { ...opts, existing: typedToo })[0].item).toBe('u3');
  });

  it('never links a typed morpheme to an entry of another type', () => {
    const typed = [doc([['kai', [['kai', 'go', 'root']]]])];
    expect(groupAnalysis(typed, { ...opts, existing: FLEX })[0].item).toBeNull();
    expect(groupAnalysis(typed, { ...opts, existing: BULK })[0].item).toBe('b1');
  });
});
