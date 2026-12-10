// What `validate` (src/validate.js) says of a plan against what a real core's
// `POST /api/v1/imports` does with it, as cases: each makes a plan (and,
// for a plan that adds to a project, the plan of that project first) and
// says where `validate`'s first problem is (`at`, absent when the plan is
// taken) and where core's refusal is (`coreAt`: the same unless given, null
// when core names no part). The unit test (src/validate.test.js) checks
// `validate`, and the parity run (e2e/parity.mjs) sends each plan to a
// private core as one body and checks core refuses or takes it alike, at a
// part that is `coreAt` and the start of `validate`'s `at`.
//
// `unchecked: true` says validate takes the plan and names what it did not
// check, and `coreRefuses: true` that core refuses it for that part.
// `snapshotEdit(snapshot)` changes the snapshot validate is given, as a
// caller's partial one.
//
// Most cases are core's own refusal list (plaid-core's imports_test.clj,
// the-small-routes-refusals and the tests after it), on the project and
// document it builds there, shaped as Plaid IGT sets a project up.

import { uuidv7 } from '../src/client/ids.js';

let n = 0;
const unique = (s) => `${s} ${Date.now() % 1e6}-${(n += 1)}`;
const id = () => uuidv7();
/** A UUID that is not a v7, as core's `random-uuid` makes one. */
const v4 = () => crypto.randomUUID();

/** The ids of a project shaped as Plaid IGT sets one up. */
const idsOf = () =>
  Object.fromEntries(
    [
      'project',
      'textLayer',
      'sentences',
      'words',
      'morphemes',
      'alignment',
      'translation',
      'gloss',
      'pos',
    ].map((k) => [k, id()]),
  );

/**
 * Sentences, words, morphemes, time alignment, a translation on the
 * sentences, a gloss on the words and a part of speech with a closed list.
 */
const igtProject = (ids, name = unique('Imported')) => ({
  id: ids.project,
  name,
  config: { igt: { initialized: true, documentMetadata: [{ name: 'Speaker' }] } },
  textLayers: [
    {
      id: ids.textLayer,
      name: 'Main Text',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          id: ids.sentences,
          name: 'Sentences',
          overlapMode: 'partitioning',
          config: { plaid: { role: 'sentence' } },
          spanLayers: [
            {
              id: ids.translation,
              name: 'Translation',
              config: { igt: { scope: 'Sentence' } },
              constraints: { igt: [{ type: 'single-span' }] },
            },
          ],
        },
        {
          id: ids.words,
          name: 'Main Tokens',
          overlapMode: 'non-overlapping',
          parentTokenLayer: ids.sentences,
          config: { plaid: { role: 'word' } },
          constraints: { igt: [{ type: 'single-link' }] },
          spanLayers: [
            {
              id: ids.gloss,
              name: 'Gloss',
              config: { igt: { scope: 'Word' } },
              constraints: { igt: [{ type: 'single-span' }] },
            },
            {
              id: ids.pos,
              name: 'POS',
              config: { igt: { scope: 'Word' } },
              constraints: {
                igt: [
                  { type: 'single-span' },
                  { type: 'value-set', values: ['N', 'V'], delimiters: '', parts: 'all' },
                ],
              },
            },
          ],
        },
        {
          id: ids.morphemes,
          name: 'Main Morphemes',
          overlapMode: 'any',
          parentTokenLayer: ids.words,
          config: { plaid: { role: 'morpheme' } },
          constraints: { igt: [{ type: 'coextensive' }, { type: 'single-link' }] },
        },
        {
          id: ids.alignment,
          name: 'Time Alignment',
          overlapMode: 'non-overlapping',
          config: { plaid: { role: 'time-alignment' } },
        },
      ],
    },
  ],
});

/**
 * One document: "ab cd. ef" in two sentences, three words, a morpheme on
 * the first, one alignment token, a translation on each sentence, a gloss
 * on each word and a part of speech on the first.
 */
const igtDocument = (ids, name = 'Story') => {
  const [s1, s2, w1, w2, w3] = [id(), id(), id(), id(), id()];
  return {
    id: id(),
    name,
    metadata: { Speaker: 'A' },
    textLayers: [
      {
        id: ids.textLayer,
        text: { id: id(), body: 'ab cd. ef' },
        tokenLayers: [
          {
            id: ids.sentences,
            tokens: [
              { id: s1, begin: 0, end: 7 },
              { id: s2, begin: 7, end: 9 },
            ],
            spanLayers: [
              {
                id: ids.translation,
                spans: [
                  { id: id(), tokens: [s1], value: 'one' },
                  { id: id(), tokens: [s2], value: 'two' },
                ],
              },
            ],
          },
          {
            id: ids.words,
            tokens: [
              { id: w1, begin: 0, end: 2, metadata: { Ortho: 'AB' } },
              { id: w2, begin: 3, end: 5 },
              { id: w3, begin: 7, end: 9 },
            ],
            spanLayers: [
              {
                id: ids.gloss,
                spans: [
                  { id: id(), tokens: [w1], value: 'x' },
                  { id: id(), tokens: [w2], value: 'y' },
                  { id: id(), tokens: [w3], value: 'z' },
                ],
              },
              { id: ids.pos, spans: [{ id: id(), tokens: [w1], value: 'N' }] },
            ],
          },
          {
            id: ids.morphemes,
            tokens: [{ id: id(), begin: 0, end: 2, precedence: 1, metadata: { form: 'ab' } }],
          },
          {
            id: ids.alignment,
            tokens: [{ id: id(), begin: 0, end: 7, metadata: { timeBegin: 0.5, timeEnd: 1.25 } }],
          },
        ],
      },
    ],
  };
};

const tokenLayer = (d, i) => d.textLayers[0].tokenLayers[i];

/** A vocabulary made in the plan: an entry, a sense under it, a second entry, a comment. */
const lexicon = (vid, name = 'Lexicon') => {
  const [e1, s1, e2] = [id(), id(), id()];
  return {
    id: vid,
    name: unique(name),
    config: { igt: { fields: { gloss: { inline: true, role: 'gloss' } } } },
    items: [
      { id: e1, form: 'ab', metadata: { morphType: 'root' } },
      { id: s1, form: 'ab', metadata: { parent: e1, senseOrder: 1, gloss: 'x' } },
      { id: e2, form: 'cd' },
    ],
    comments: [
      { id: id(), entityType: 'vocab-item', entityId: e1, body: 'check', anchorLabel: 'ab' },
    ],
  };
};

/** A plan of a new project and one document, `change` applied to the document. */
const withDoc = (change = () => {}) => {
  const ids = idsOf();
  const d = igtDocument(ids);
  change(d, ids);
  return { plan: { project: igtProject(ids), documents: [d] } };
};

/** The same with a lexicon, links from the document's words and comments on it. */
const withLexicon = (change = () => {}) => {
  const ids = idsOf();
  const lex = lexicon(id());
  const d = igtDocument(ids);
  const [w1, w2, w3] = tokenLayer(d, 1).tokens.map((t) => t.id);
  d.vocabLinks = [
    {
      id: id(),
      vocabItem: lex.items[1].id,
      tokens: [w1],
      metadata: { provenance: { by: 'human' } },
    },
    { id: id(), vocabItem: lex.items[2].id, tokens: [w2, w3] },
  ];
  d.comments = [
    { id: id(), entityType: 'document', entityId: d.id, body: 'a note' },
    { id: id(), entityType: 'token', entityId: w1, body: 'on a word' },
  ];
  const plan = { project: { ...igtProject(ids), vocabs: [lex] }, documents: [d] };
  change(plan, lex);
  return { plan };
};

/** A new project with no document, `change` applied to the project. */
const projectOnly = (change = () => {}) => {
  const ids = idsOf();
  const project = igtProject(ids);
  change(project, ids);
  return { plan: { project } };
};

/** A project made first (`before`), then `addition(ids, before)` sent to it. */
const addition = (addition) => {
  const ids = idsOf();
  const before = { project: igtProject(ids), documents: [igtDocument(ids)] };
  return { before, plan: addition(ids, before) };
};

/**
 * A new project whose gloss layer has a relation layer under it with
 * `rule`, and a document whose glosses `rels(a, b, c)` relate.
 */
const withRelations = (rule, rels) => {
  const ids = idsOf();
  const project = igtProject(ids);
  const relationLayer = id();
  project.textLayers[0].tokenLayers[1].spanLayers[0].relationLayers = [
    { id: relationLayer, name: 'Deps', ...(rule ? { constraints: { igt: [rule(ids)] } } : {}) },
  ];
  const d = igtDocument(ids);
  const glosses = tokenLayer(d, 1).spanLayers[0];
  const [a, b, c] = glosses.spans.map((sp) => sp.id);
  glosses.relationLayers = [
    {
      id: relationLayer,
      relations: rels(a, b, c).map(([source, target]) => ({
        id: id(),
        source,
        target,
        value: 'r',
      })),
    },
  ];
  return { plan: { project, documents: [d] } };
};

/**
 * A project with a lexicon made first (`before`), then a new project that
 * borrows it, `change(plan, lexicon)` applied.
 */
const borrowing = (change = () => {}) => {
  const before = withLexicon().plan;
  const [lex] = before.project.vocabs;
  const { plan } = withDoc();
  plan.project.vocabs = [{ id: lex.id, link: true }];
  change(plan, lex);
  return { before, plan };
};

const DOC = 'documents[0]';
const WORDS = `${DOC}.text-layers[0].token-layers[1]`;

export const VALIDATE_SCENARIOS = [
  // Taken.
  { name: 'a project and a document shaped as Plaid IGT sets one up', make: () => withDoc() },
  { name: 'a whole lexicon, links and comments', make: () => withLexicon() },
  {
    name: 'an off-list part of speech an import writes',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).spanLayers[1].spans[0].value = 'ADJ';
      }),
  },
  {
    name: 'offsets in code points: a token to the end of a text with a character past U+FFFF',
    make: () =>
      withDoc((d) => {
        d.textLayers[0].text.body = 'ab cd. e\u{1D538}';
      }),
  },

  // core's refusal list, the small routes' own.
  {
    name: 'a token past the end of its text',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).tokens[2].end = 99;
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'two words overlapping on a non-overlapping layer',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).tokens[1].begin = 1;
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'sentences that do not tile the text',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 0).tokens[1].end = 8;
      }),
    at: `${DOC}.text-layers[0].token-layers[0].tokens`,
  },
  {
    name: 'a word across two sentences',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).tokens[2].begin = 5;
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'a zero-width word',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).tokens[2].end = 7;
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'a morpheme narrower than its word on a coextensive layer',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 2).tokens[0].end = 1;
      }),
    // The layer rules are checked once at the end, and core names no part.
    at: DOC,
    coreAt: null,
  },
  {
    name: 'two glosses on one word',
    make: () =>
      withDoc((d) => {
        const words = tokenLayer(d, 1);
        words.spanLayers[0].spans.push({ id: id(), tokens: [words.tokens[0].id], value: 'w' });
      }),
    // The layer rules are checked once at the end, and core names no part.
    at: DOC,
    coreAt: null,
  },
  {
    name: 'an id dated before 2020',
    make: () =>
      withDoc((d) => {
        // 2019-12-31T23:59:59.999Z.
        d.id = `016f5e66-e7ff-7${id().slice(15)}`;
      }),
    at: DOC,
  },
  {
    // Composed, "e" and U+0301 are one character, so the text is a code
    // point shorter than the offsets were counted on.
    name: 'offsets counted on a text before it is composed',
    make: () =>
      withDoc((d) => {
        d.textLayers[0].text.body = 'ab cd. e\u0301f';
        tokenLayer(d, 0).tokens[1].end = 10;
        tokenLayer(d, 1).tokens[2].end = 10;
      }),
    at: `${DOC}.text-layers[0].token-layers[0].tokens`,
  },
  {
    name: 'a span on a token that does not exist',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).spanLayers[0].spans[0].tokens = [id()];
      }),
    at: `${WORDS}.span-layers[0].spans[0]`,
    coreAt: `${WORDS}.span-layers[0].spans`,
  },
  {
    name: 'an id that is not a UUIDv7',
    make: () =>
      withDoc((d) => {
        d.id = v4();
      }),
    at: DOC,
  },
  {
    name: 'an id already used',
    make: () => {
      const ids = idsOf();
      const d = igtDocument(ids);
      const other = { ...igtDocument(ids, 'Other'), id: d.id };
      return { plan: { project: igtProject(ids), documents: [d, other] } };
    },
    at: 'documents[1]',
  },
  {
    name: 'two documents of one name',
    make: () => {
      const ids = idsOf();
      return {
        plan: { project: igtProject(ids), documents: [igtDocument(ids), igtDocument(ids)] },
      };
    },
    at: 'documents[1]',
  },
  {
    name: 'a document name of nothing but spaces',
    make: () =>
      withDoc((d) => {
        d.name = '   ';
      }),
    at: DOC,
  },
  {
    name: 'a metadata key past its length',
    make: () =>
      withDoc((d) => {
        d.metadata = { ['k'.repeat(201)]: 1 };
      }),
    at: DOC,
  },
  {
    name: 'a metadata key with a control character',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).tokens[0].metadata = { 'a\u0001b': 1 };
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'a project name of nothing but spaces',
    make: () =>
      projectOnly((p) => {
        p.name = ' ';
      }),
    at: 'project',
  },
  {
    name: 'a nested layer that partitions',
    make: () =>
      projectOnly((p) => {
        p.textLayers[0].tokenLayers[1].overlapMode = 'partitioning';
      }),
    at: 'project.text-layers[0].token-layers[1]',
  },
  {
    name: 'an unknown constraint type',
    make: () =>
      projectOnly((p) => {
        p.textLayers[0].tokenLayers[1].constraints = { igt: [{ type: 'nonsense' }] };
      }),
    at: 'project.text-layers[0].token-layers[1]',
  },
  {
    name: 'a vocabulary name of nothing but spaces',
    make: () =>
      withLexicon((plan) => {
        plan.project.vocabs[0].name = '  ';
      }),
    at: 'project.vocabs[0]',
  },
  {
    name: 'an entry id used twice',
    make: () =>
      withLexicon((plan, lex) => {
        lex.items[2].id = lex.items[0].id;
      }),
    at: 'project.vocabs[0].items[2]',
    coreAt: 'project.vocabs[0].items',
  },
  {
    name: 'an entry id that is not a UUIDv7',
    make: () =>
      withLexicon((plan, lex) => {
        lex.items[2].id = v4();
        plan.documents[0].vocabLinks[1].vocabItem = lex.items[2].id;
      }),
    at: 'project.vocabs[0].items[2]',
    coreAt: 'project.vocabs[0].items',
  },
  {
    name: 'an entry whose metadata key has a control character',
    make: () =>
      withLexicon((plan, lex) => {
        lex.items[0].metadata = { 'a\u0001b': 1 };
      }),
    at: 'project.vocabs[0].items',
  },
  {
    name: 'a link to an entry that does not exist',
    make: () =>
      withLexicon((plan) => {
        plan.documents[0].vocabLinks[0].vocabItem = id();
      }),
    at: `${DOC}.vocab-links`,
  },
  {
    name: 'a link on a token that does not exist',
    make: () =>
      withLexicon((plan) => {
        plan.documents[0].vocabLinks[0].tokens = [id()];
      }),
    at: `${DOC}.vocab-links[0]`,
    coreAt: `${DOC}.vocab-links`,
  },
  {
    name: 'two links on one word, which holds one',
    make: () =>
      withLexicon((plan, lex) => {
        const [first] = plan.documents[0].vocabLinks;
        plan.documents[0].vocabLinks.push({
          id: id(),
          vocabItem: lex.items[0].id,
          tokens: [first.tokens[0]],
        });
      }),
    // The layer rules are checked once at the end, and core names no part.
    at: DOC,
    coreAt: null,
  },
  {
    name: 'a comment’s caption past 200 characters',
    make: () =>
      withLexicon((plan) => {
        plan.documents[0].comments[0].anchorLabel = 'a'.repeat(201);
      }),
    at: `${DOC}.comments[0]`,
  },
  {
    name: 'a comment id used twice',
    make: () =>
      withLexicon((plan) => {
        const [c0, c1] = plan.documents[0].comments;
        c1.id = c0.id;
      }),
    at: `${DOC}.comments[1]`,
  },
  {
    name: 'a guideline with no title',
    make: () =>
      withLexicon((plan) => {
        plan.project.guidelines = [{ id: id(), title: '   ' }];
      }),
    at: 'project.guidelines[0]',
  },
  {
    name: 'a guideline id that is not a UUIDv7',
    make: () =>
      withLexicon((plan) => {
        plan.project.guidelines = [{ id: v4(), title: 'T' }];
      }),
    at: 'project.guidelines[0]',
  },

  // The route's own refusals before anything is written.
  {
    name: 'a borrowed vocabulary with config of its own',
    make: () =>
      projectOnly((p) => {
        p.vocabs = [{ id: id(), link: true, config: { igt: { x: 1 } } }];
      }),
    at: 'project.vocabs[0]',
  },
  {
    name: 'a vocabulary both made and borrowed',
    make: () =>
      withLexicon((plan) => {
        plan.project.vocabs[0].link = true;
      }),
    at: 'project.vocabs[0]',
  },
  {
    name: 'expected on a vocabulary the import makes',
    make: () =>
      withLexicon((plan) => {
        plan.project.vocabs[0].expected = { timeModified: null };
      }),
    at: 'project.vocabs[0]',
  },
  {
    name: 'a document’s comment about a row of another document',
    make: () => {
      const ids = idsOf();
      const a = igtDocument(ids, 'A');
      const b = igtDocument(ids, 'B');
      b.comments = [
        { id: id(), entityType: 'token', entityId: tokenLayer(a, 1).tokens[0].id, body: 'astray' },
      ];
      return { plan: { project: igtProject(ids), documents: [b, a] } };
    },
    at: `${DOC}.comments[0]`,
  },
  {
    name: 'a vocabulary’s comment about something other than an entry',
    make: () =>
      withLexicon((plan) => {
        plan.project.vocabs[0].comments[0].entityType = 'document';
        plan.project.vocabs[0].comments[0].entityId = plan.documents[0].id;
      }),
    at: 'project.vocabs[0].comments[0]',
  },
  {
    name: 'a vocabulary’s comment about another vocabulary’s entry',
    make: () =>
      withLexicon((plan, lex) => {
        const other = lexicon(id(), 'Other');
        other.comments[0].entityId = lex.items[0].id;
        plan.project.vocabs.push(other);
      }),
    at: 'project.vocabs[1].comments[0]',
  },
  {
    name: 'a token layer listed before the parent the plan makes for it',
    make: () =>
      projectOnly((p) => {
        const ls = p.textLayers[0].tokenLayers;
        p.textLayers[0].tokenLayers = [ls[1], ls[0], ...ls.slice(2)];
      }),
    at: 'project.text-layers[0].token-layers[0]',
  },
  {
    name: 'a document listing word tokens before its sentences',
    make: () =>
      withDoc((d) => {
        const ls = d.textLayers[0].tokenLayers;
        d.textLayers[0].tokenLayers = [ls[1], ls[0], ...ls.slice(2)];
      }),
    at: `${DOC}.text-layers[0].token-layers[0]`,
  },
  {
    name: 'a token layer order that is not of the layers listed',
    make: () =>
      projectOnly((p) => {
        p.textLayers[0].tokenLayerOrder = [p.textLayers[0].tokenLayers[0].id];
      }),
    at: 'project.text-layers[0].token-layer-order',
    coreAt: 'project.text-layers[0]',
  },
  {
    name: 'an unknown key',
    make: () =>
      projectOnly((p) => {
        p.colour = 'red';
      }),
    at: 'project',
    coreAt: null,
  },
  {
    name: 'an import that writes nothing',
    make: () => ({ plan: { project: { id: id() } } }),
    at: '',
    coreAt: null,
  },

  // A plan that adds to a project, checked against what was read of it.
  {
    name: 'config on a project that exists',
    make: () => addition((ids) => ({ project: { id: ids.project, config: { igt: { k: 2 } } } })),
    at: 'project',
  },
  {
    name: 'a cell that no longer holds what was read',
    make: () =>
      addition((ids) => ({
        project: {
          id: ids.project,
          setConfig: [{ namespace: 'igt', key: 'initialized', value: false, expected: null }],
        },
      })),
    at: 'project.set-config[0]',
    coreAt: 'project',
  },
  {
    name: 'a cell that holds what was read',
    make: () =>
      addition((ids) => ({
        project: {
          id: ids.project,
          setConfig: [{ namespace: 'igt', key: 'initialized', value: false, expected: true }],
        },
      })),
  },
  {
    name: 'a document to replace that is not there',
    make: () =>
      addition((ids) => ({
        project: { id: ids.project },
        deletedDocuments: [id()],
        documents: [igtDocument(ids, 'Fresh')],
      })),
    at: 'deleted-documents[0]',
  },
  // Found by the review of 2026-12-10 (REV-PKGAPI), each a plan validate
  // took or threw on where core refuses, or refused where core takes.
  {
    name: 'tokens given as a string',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 1).tokens = 'abc';
      }),
    at: `${WORDS}.tokens`,
    coreAt: null,
  },
  {
    name: 'tokens given as a number',
    make: () =>
      withDoc((d) => {
        tokenLayer(d, 3).tokens = 5;
      }),
    at: `${DOC}.text-layers[0].token-layers[3].tokens`,
    coreAt: null,
  },
  {
    name: 'a text layer listed twice in a document, each with a text',
    make: () =>
      withDoc((d) => {
        d.textLayers.push({ id: d.textLayers[0].id, text: { id: id(), body: 'zz' } });
      }),
    at: `${DOC}.text-layers[1].text`,
  },
  {
    name: 'a token layer listed twice in a document',
    make: () =>
      withDoc((d) => {
        const words = tokenLayer(d, 1);
        const last = words.tokens.pop();
        d.textLayers[0].tokenLayers.splice(2, 0, { id: words.id, tokens: [last] });
        words.spanLayers.forEach((sl) => {
          sl.spans = sl.spans.filter((sp) => sp.tokens[0] !== last.id);
        });
      }),
  },
  {
    name: 'a span layer listed twice under a token layer',
    make: () =>
      withDoc((d) => {
        const words = tokenLayer(d, 1);
        const glosses = words.spanLayers[0];
        words.spanLayers.push({ id: glosses.id, spans: [glosses.spans.pop()] });
      }),
  },
  {
    name: 'a relation layer listed twice under a span layer',
    make: () => {
      const made = withRelations(null, (a, b) => [[a, b]]);
      const glosses = tokenLayer(made.plan.documents[0], 1).spanLayers[0];
      const [deps] = glosses.relationLayers;
      glosses.relationLayers.push({
        id: deps.id,
        relations: [
          { id: id(), source: deps.relations[0].target, target: deps.relations[0].source },
        ],
      });
      return made;
    },
  },
  {
    name: 'an empty config on a project that exists',
    make: () =>
      addition((ids) => ({
        project: { id: ids.project, config: {} },
        documents: [igtDocument(ids, 'Two')],
      })),
  },
  {
    name: 'documents to delete in a new project',
    make: () => {
      const { plan } = withDoc();
      plan.deletedDocuments = [id()];
      return { plan };
    },
    at: 'deleted-documents[0]',
  },
  {
    name: 'a new project naming a token layer it does not make',
    make: () =>
      projectOnly((p) => {
        delete p.textLayers[0].tokenLayers[3].name;
      }),
    at: 'project.text-layers[0].token-layers[3]',
  },
  {
    name: 'a new project naming a vocabulary it neither makes nor borrows',
    make: () =>
      projectOnly((p) => {
        p.vocabs = [{ id: id() }];
      }),
    unchecked: true,
  },
  {
    name: 'a new project that borrows a vocabulary',
    make: () => borrowing(),
    unchecked: true,
  },
  {
    name: 'a new project that borrows a vocabulary, with two words overlapping',
    make: () =>
      borrowing((plan) => {
        tokenLayer(plan.documents[0], 1).tokens[1].begin = 1;
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'a new project that borrows a vocabulary, with a document name of spaces',
    make: () =>
      borrowing((plan) => {
        plan.documents[0].name = '   ';
      }),
    at: DOC,
  },
  {
    name: 'a new project linking words to a borrowed vocabulary’s entries',
    make: () =>
      borrowing((plan, lex) => {
        const d = plan.documents[0];
        const [w1, w2] = tokenLayer(d, 1).tokens.map((t) => t.id);
        d.vocabLinks = [
          { id: id(), vocabItem: lex.items[1].id, tokens: [w1] },
          { id: id(), vocabItem: lex.items[2].id, tokens: [w2] },
        ];
      }),
    unchecked: true,
  },
  {
    name: 'a new project putting two links to borrowed entries on one word',
    make: () =>
      borrowing((plan, lex) => {
        const d = plan.documents[0];
        const [w1] = tokenLayer(d, 1).tokens.map((t) => t.id);
        d.vocabLinks = [
          { id: id(), vocabItem: lex.items[1].id, tokens: [w1] },
          { id: id(), vocabItem: lex.items[2].id, tokens: [w1] },
        ];
      }),
    at: DOC,
    coreAt: null,
  },
  {
    name: 'a new project with a set-config cell and a token past the end',
    make: () => {
      const made = withDoc((d) => {
        tokenLayer(d, 1).tokens[2].end = 99;
      });
      made.plan.project.setConfig = [{ namespace: 'igt', key: 'x', value: 1 }];
      return made;
    },
    at: `${WORDS}.tokens`,
  },
  {
    name: 'a new project with a set-config cell',
    make: () => {
      const { plan } = withDoc();
      plan.project.setConfig = [{ namespace: 'igt', key: 'x', value: 1 }];
      return { plan };
    },
    unchecked: true,
  },
  {
    name: 'an addition of a document',
    make: () =>
      addition((ids) => ({ project: { id: ids.project }, documents: [igtDocument(ids, 'Two')] })),
  },
  {
    name: 'an addition of a document named with spaces',
    make: () =>
      addition((ids) => ({ project: { id: ids.project }, documents: [igtDocument(ids, '   ')] })),
    at: DOC,
  },
  {
    name: 'an addition of a document with two words overlapping',
    make: () =>
      addition((ids) => {
        const d = igtDocument(ids, 'Two');
        tokenLayer(d, 1).tokens[1].begin = 1;
        return { project: { id: ids.project }, documents: [d] };
      }),
    at: `${WORDS}.tokens`,
  },
  {
    name: 'an addition of a document named as one the project holds',
    make: () =>
      addition((ids) => ({ project: { id: ids.project }, documents: [igtDocument(ids, 'STORY')] })),
    at: DOC,
  },
  {
    name: 'an addition of a document with two glosses on one word',
    make: () =>
      addition((ids) => {
        const d = igtDocument(ids, 'Two');
        const words = tokenLayer(d, 1);
        words.spanLayers[0].spans.push({ id: id(), tokens: [words.tokens[0].id], value: 'w' });
        return { project: { id: ids.project }, documents: [d] };
      }),
    at: DOC,
    coreAt: null,
  },
  {
    name: 'an addition of a layer and a document writing to it',
    make: () =>
      addition((ids) => {
        const notes = id();
        const d = igtDocument(ids, 'Two');
        tokenLayer(d, 0).spanLayers.push({
          id: notes,
          spans: [{ id: id(), tokens: [tokenLayer(d, 0).tokens[0].id], value: 'n' }],
        });
        return {
          project: {
            id: ids.project,
            textLayers: [
              {
                id: ids.textLayer,
                tokenLayers: [{ id: ids.sentences, spanLayers: [{ id: notes, name: 'Notes' }] }],
              },
            ],
          },
          documents: [d],
        };
      }),
  },
  {
    name: 'a document between nine tenths of the size cap and the cap',
    make: () => {
      const ids = idsOf();
      const body = 'a'.repeat(Math.floor(15.5 * 1024 * 1024));
      const d = {
        id: id(),
        name: 'Big',
        textLayers: [{ id: ids.textLayer, text: { id: id(), body } }],
      };
      return { plan: { project: igtProject(ids), documents: [d] } };
    },
  },
  {
    name: 'an id made in upper case and named in lower case',
    make: () =>
      withDoc((d) => {
        const word = tokenLayer(d, 1).tokens[0];
        word.id = word.id.toUpperCase();
      }),
  },
  {
    name: 'a cycle written by an import, which core exempts',
    make: () =>
      withRelations(
        () => ({ type: 'acyclic' }),
        (a, b) => [
          [a, b],
          [b, a],
        ],
      ),
  },
  {
    name: 'two heads written by an import, which core exempts',
    make: () =>
      withRelations(
        () => ({ type: 'max-in-degree', max: 1 }),
        (a, b, c) => [
          [a, c],
          [b, c],
        ],
      ),
  },
  {
    name: 'a relation across sentences where they must share one',
    make: () =>
      withRelations(
        (ids) => ({ type: 'same-ancestor', 'token-layer': ids.sentences }),
        (a, b, c) => [[a, c]],
      ),
    at: DOC,
    coreAt: null,
  },
  // The second review's cases.
  {
    name: 'a new project naming a bare token layer it does not make, which core writes nothing for',
    make: () =>
      projectOnly((p) => {
        p.textLayers[0].tokenLayers.push({ id: id() });
      }),
  },
  {
    name: 'an addition declaring rules on a layer that exists',
    make: () =>
      addition((ids) => ({
        project: {
          id: ids.project,
          textLayers: [
            {
              id: ids.textLayer,
              tokenLayers: [{ id: ids.words, constraints: { igt: [{ type: 'single-link' }] } }],
            },
          ],
        },
        documents: [igtDocument(ids, 'Two')],
      })),
    unchecked: true,
    coreRefuses: true,
  },
  {
    name: 'an addition deleting one document twice',
    make: () =>
      addition((ids, before) => ({
        project: { id: ids.project },
        deletedDocuments: [before.documents[0].id, before.documents[0].id],
      })),
    at: 'deleted-documents[1]',
  },
  {
    name: 'an addition deleting one document in upper case and in lower case',
    make: () =>
      addition((ids, before) => ({
        project: { id: ids.project },
        deletedDocuments: [before.documents[0].id.toUpperCase(), before.documents[0].id],
      })),
    at: 'deleted-documents[1]',
  },
  {
    name: 'an addition making a text layer and naming it again with a token layer under it',
    make: () =>
      addition((ids) => {
        const x = id();
        return {
          project: {
            id: ids.project,
            textLayers: [
              { id: x, name: 'Second' },
              { id: x, tokenLayers: [{ id: id(), name: 'T2' }] },
            ],
          },
        };
      }),
  },
  {
    name: 'an addition making a token layer and naming it again with a span layer under it',
    make: () =>
      addition((ids) => {
        const t = id();
        return {
          project: {
            id: ids.project,
            textLayers: [
              { id: ids.textLayer, tokenLayers: [{ id: t, name: 'T2' }] },
              {
                id: ids.textLayer,
                tokenLayers: [{ id: t, spanLayers: [{ id: id(), name: 'S2' }] }],
              },
            ],
          },
        };
      }),
  },
  {
    name: 'an addition read against a snapshot with no documents, naming one the project holds',
    make: () =>
      addition((ids, before) => ({
        project: { id: ids.project },
        documents: [igtDocument(ids, before.documents[0].name)],
      })),
    snapshotEdit: (snapshot) => {
      delete snapshot.documents;
    },
    unchecked: true,
    coreRefuses: true,
  },
];
