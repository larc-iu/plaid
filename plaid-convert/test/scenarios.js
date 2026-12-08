// What core enforces where imports and exports depend on it, as scenarios a
// client runs. Each answers an outcome (plain JSON: what was stored, or the
// status a write was refused with) and says the outcome core gives. The
// stand-in's unit tests (src/core/memCore.test.js) check the stand-in gives
// it, and the parity run (e2e/parity.mjs) checks a private core still does,
// so each expectation is core's, checked every night.

/** The outcome of a write that may be refused: what it answered, or how it was refused. */
const attempt = async (fn) => {
  try {
    return { ok: await fn() };
  } catch (e) {
    if (!e.status) throw e;
    const out = { status: e.status };
    const data = e.responseData || {};
    if (Array.isArray(data.violations)) {
      out.violations = [...new Set(data.violations.map((v) => v.constraint))].sort();
    }
    if (data.error === 'id-taken') out.idTaken = { deleted: data.deleted };
    if (data['name-taken']) out.nameTaken = data['name-taken'];
    return out;
  }
};

let n = 0;
const unique = (s) => `${s} ${Date.now() % 1e6}-${(n += 1)}`;

/**
 * A project shaped as igt's setup shapes one, with no rules declared: a text
 * layer, sentences partitioning it, words in the sentences, morphemes under
 * the words, a field on the words and one on the morphemes, a relation layer.
 */
async function project(client, name = 'Scenario') {
  const { id } = await client.projects.create(unique(name));
  const text = (await client.textLayers.create(id, 'Text')).id;
  const sentences = (await client.tokenLayers.create(text, 'Sentences', 'partitioning')).id;
  const words = (await client.tokenLayers.create(text, 'Words', 'non-overlapping', sentences)).id;
  const morphemes = (await client.tokenLayers.create(text, 'Morphemes', 'any', words)).id;
  const gloss = (await client.spanLayers.create(words, 'Gloss')).id;
  const mgloss = (await client.spanLayers.create(morphemes, 'Morpheme gloss')).id;
  const deps = (await client.relationLayers.create(gloss, 'Links')).id;
  return { id, text, sentences, words, morphemes, gloss, mgloss, deps };
}

/** A document of `p` with `body` as its text, its sentences and words. */
async function document(client, p, body, { words = null, sentences = null } = {}) {
  const doc = (await client.documents.create(p.id, unique('Doc'))).id;
  const text = (await client.texts.create(p.text, doc, body)).id;
  const length = [...body].length;
  const sentenceIds = (
    await client.tokens.bulkCreate(
      (sentences ?? [[0, length]]).map(([begin, end]) => ({
        tokenLayerId: p.sentences,
        text,
        begin,
        end,
      })),
    )
  ).ids;
  const spans = words ?? [];
  const wordIds = spans.length
    ? (
        await client.tokens.bulkCreate(
          spans.map(([begin, end]) => ({ tokenLayerId: p.words, text, begin, end })),
        )
      ).ids
    : [];
  return { doc, text, sentenceIds, wordIds };
}

const deep = (client, doc) => client.documents.get(doc, true);
const layerOf = (d, id) => {
  for (const xl of d.textLayers) {
    if (xl.id === id) return xl;
    for (const tl of xl.tokenLayers) {
      if (tl.id === id) return tl;
      for (const sl of tl.spanLayers) {
        if (sl.id === id) return sl;
        for (const rl of sl.relationLayers) if (rl.id === id) return rl;
      }
    }
  }
  return null;
};

export const SCENARIOS = [
  {
    name: 'a client-minted id must be a UUIDv7',
    expect: { status: 400 },
    run: async (client) =>
      attempt(() =>
        client.projects.create(unique('P'), undefined, {
          id: '00000000-0000-4000-8000-000000000001',
        }),
      ),
  },
  {
    name: 'an id used before is refused, live or deleted',
    expect: [
      { status: 409, idTaken: { deleted: false } },
      { status: 409, idTaken: { deleted: true } },
    ],
    run: async (client) => {
      const p = await project(client);
      const { doc } = await document(client, p, 'ab cd');
      const live = await attempt(() =>
        client.documents.create(p.id, unique('D'), undefined, undefined, { id: doc }),
      );
      const gone = (await client.documents.create(p.id, unique('D'))).id;
      await client.documents.delete(gone);
      const deleted = await attempt(() =>
        client.documents.create(p.id, unique('D'), undefined, undefined, { id: gone }),
      );
      return [live, deleted];
    },
  },
  {
    name: 'a vocabulary belongs to the project it was made in, and another links it to use it',
    expect: { home: [true, false], refused: { status: 400 }, linked: true },
    run: async (client) => {
      const a = await project(client, 'Home');
      const b = await project(client, 'Borrower');
      const v = (await client.vocabLayers.create(a.id, unique('Lexicon'))).id;
      const [item] = (await client.vocabItems.bulkCreate([{ vocabLayerId: v, form: 'tami' }])).ids;
      const inA = (await client.projects.get(a.id)).vocabs.some((x) => x.id === v);
      const inB = (await client.projects.get(b.id)).vocabs.some((x) => x.id === v);
      const { wordIds } = await document(client, b, 'tami', { words: [[0, 4]] });
      const refused = await attempt(() =>
        client.vocabLinks.bulkCreate([{ vocabItem: item, tokens: [wordIds[0]] }]),
      );
      await client.projects.linkVocab(b.id, v);
      await client.vocabLinks.bulkCreate([{ vocabItem: item, tokens: [wordIds[0]] }]);
      const linked = (
        await deep(client, (await client.projects.listDocuments(b.id))[0].id)
      ).textLayers[0].tokenLayers
        .flatMap((tl) => tl.vocabs)
        .some((x) => x.id === v);
      return { home: [inA, inB], refused, linked };
    },
  },
  {
    name: 'text is stored composed, map keys and names too',
    expect: {
      name: 'caf\u00e9',
      key: ['caf\u00e9'],
      value: 'caf\u00e9',
      body: 'caf\u00e9 x',
      config: ['caf\u00e9'],
    },
    run: async (client) => {
      const p = await project(client);
      const doc = (
        await client.documents.create(p.id, 'cafe\u0301', { 'cafe\u0301': 'cafe\u0301' })
      ).id;
      await client.texts.create(p.text, doc, 'cafe\u0301 x');
      await client.projects.setConfig(p.id, 'scenario', 'k', { 'cafe\u0301': 1 });
      const d = await deep(client, doc);
      return {
        name: d.name,
        key: Object.keys(d.metadata),
        value: d.metadata['caf\u00e9'],
        body: d.textLayers[0].text.body,
        config: Object.keys((await client.projects.get(p.id)).config.scenario.k),
      };
    },
  },
  {
    name: 'a character a token edge falls inside stays decomposed',
    expect: { body: 'e\u0301 x', length: 4 },
    run: async (client) => {
      const p = await project(client);
      const doc = (await client.documents.create(p.id, unique('D'))).id;
      await client.texts.create(p.text, doc, 'e\u0301 x', undefined, undefined, {
        tokenEdges: [0, 1, 2, 4],
      });
      const body = (await deep(client, doc)).textLayers[0].text.body;
      return { body, length: [...body].length };
    },
  },
  {
    name: 'offsets count code points',
    expect: { inside: { ok: true }, beyond: { status: 400 } },
    run: async (client) => {
      const p = await project(client);
      const doc = (await client.documents.create(p.id, unique('D'))).id;
      const text = (await client.texts.create(p.text, doc, '\u{1D538}bc')).id;
      const inside = await attempt(async () => {
        await client.tokens.bulkCreate([{ tokenLayerId: p.sentences, text, begin: 0, end: 3 }]);
        return true;
      });
      const beyond = await attempt(() =>
        client.tokens.bulkCreate([{ tokenLayerId: p.words, text, begin: 0, end: 4 }]),
      );
      return { inside, beyond };
    },
  },
  {
    name: 'a non-overlapping layer refuses overlaps, in one write and against what is stored',
    expect: { together: { status: 400 }, later: { status: 409 } },
    run: async (client) => {
      const p = await project(client);
      const { text } = await document(client, p, 'abcdef', { words: [[0, 3]] });
      const together = await attempt(() =>
        client.tokens.bulkCreate([
          { tokenLayerId: p.words, text, begin: 3, end: 5 },
          { tokenLayerId: p.words, text, begin: 4, end: 6 },
        ]),
      );
      const later = await attempt(() =>
        client.tokens.bulkCreate([{ tokenLayerId: p.words, text, begin: 2, end: 4 }]),
      );
      return { together, later };
    },
  },
  {
    name: 'a partitioning layer is tiled whole in one write',
    expect: { gap: { status: 400 }, again: { status: 409 } },
    run: async (client) => {
      const p = await project(client);
      const doc = (await client.documents.create(p.id, unique('D'))).id;
      const text = (await client.texts.create(p.text, doc, 'abcdef')).id;
      const gap = await attempt(() =>
        client.tokens.bulkCreate([
          { tokenLayerId: p.sentences, text, begin: 0, end: 2 },
          { tokenLayerId: p.sentences, text, begin: 3, end: 6 },
        ]),
      );
      await client.tokens.bulkCreate([{ tokenLayerId: p.sentences, text, begin: 0, end: 6 }]);
      const again = await attempt(() =>
        client.tokens.bulkCreate([{ tokenLayerId: p.sentences, text, begin: 0, end: 6 }]),
      );
      return { gap, again };
    },
  },
  {
    name: 'a nested token lies inside a token of its parent layer',
    expect: { outside: { status: 400 }, zeroWidth: { status: 400 } },
    run: async (client) => {
      const p = await project(client);
      const { text } = await document(client, p, 'ab cd', { words: [[0, 2]] });
      const outside = await attempt(() =>
        client.tokens.bulkCreate([{ tokenLayerId: p.morphemes, text, begin: 1, end: 4 }]),
      );
      const zeroWidth = await attempt(() =>
        client.tokens.bulkCreate([{ tokenLayerId: p.morphemes, text, begin: 1, end: 1 }]),
      );
      return { outside, zeroWidth };
    },
  },
  {
    name: 'a declared single-span refuses a second span on a token, and a refused batch writes nothing',
    expect: {
      second: { status: 422, violations: ['single-span'] },
      batch: { status: 422, violations: ['single-span'] },
      spans: 1,
      words: 1,
    },
    run: async (client) => {
      const p = await project(client);
      await client.spanLayers.setConstraints(p.gloss, 'igt', [{ type: 'single-span' }], undefined, {
        expected: null,
      });
      const { doc, text, wordIds } = await document(client, p, 'ab cd', { words: [[0, 2]] });
      await client.spans.bulkCreate([{ spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'x' }]);
      const second = await attempt(() =>
        client.spans.bulkCreate([{ spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'y' }]),
      );
      const batch = await attempt(() =>
        client.batched((b) => {
          b.tokens.bulkCreate([{ tokenLayerId: p.words, text, begin: 3, end: 5 }]);
          b.spans.bulkCreate([{ spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'z' }]);
        }),
      );
      const d = await deep(client, doc);
      return {
        second,
        batch,
        spans: layerOf(d, p.gloss).spans.length,
        words: layerOf(d, p.words).tokens.length,
      };
    },
  },
  {
    name: 'a declaration the stored data breaks is refused',
    expect: { status: 422, violations: ['single-span'] },
    run: async (client) => {
      const p = await project(client);
      const { wordIds } = await document(client, p, 'ab', { words: [[0, 2]] });
      await client.spans.bulkCreate([
        { spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'x' },
        { spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'y' },
      ]);
      return attempt(() =>
        client.spanLayers.setConstraints(p.gloss, 'igt', [{ type: 'single-span' }], undefined, {
          expected: null,
        }),
      );
    },
  },
  {
    name: 'coextensive and single-link hold on the morphemes',
    expect: {
      narrow: { status: 422, violations: ['coextensive'] },
      twoLinks: { status: 422, violations: ['single-link'] },
    },
    run: async (client) => {
      const p = await project(client);
      await client.tokenLayers.setConstraints(
        p.morphemes,
        'igt',
        [{ type: 'coextensive' }, { type: 'single-link' }],
        undefined,
        { expected: null },
      );
      const { text } = await document(client, p, 'abcd', { words: [[0, 4]] });
      const narrow = await attempt(() =>
        client.tokens.bulkCreate([
          { tokenLayerId: p.morphemes, text, begin: 0, end: 2, precedence: 1 },
        ]),
      );
      const [m] = (
        await client.tokens.bulkCreate([
          { tokenLayerId: p.morphemes, text, begin: 0, end: 4, precedence: 1 },
        ])
      ).ids;
      const v = (await client.vocabLayers.create(p.id, unique('Lexicon'))).id;
      const items = (
        await client.vocabItems.bulkCreate([
          { vocabLayerId: v, form: 'ab' },
          { vocabLayerId: v, form: 'cd' },
        ])
      ).ids;
      const twoLinks = await attempt(() =>
        client.vocabLinks.bulkCreate([
          { vocabItem: items[0], tokens: [m] },
          { vocabItem: items[1], tokens: [m] },
        ]),
      );
      return { narrow, twoLinks };
    },
  },
  {
    name: 'a closed list refuses a value a person writes, not one an import writes',
    expect: {
      person: { status: 422, violations: ['value-set'] },
      imported: { ok: true },
      declared: { ok: true },
    },
    run: async (client) => {
      const p = await project(client);
      const rule = [
        { type: 'single-span' },
        { type: 'value-set', values: ['N', 'V'], delimiters: '.', parts: 'all' },
      ];
      const { wordIds } = await document(client, p, 'ab cd', {
        words: [
          [0, 2],
          [3, 5],
        ],
      });
      const imported = await attempt(() =>
        client.withOperation(
          'Import scenario',
          async () => {
            await client.spans.bulkCreate([
              { spanLayerId: p.gloss, tokens: [wordIds[1]], value: 'ADJ' },
            ]);
            return true;
          },
          { kind: 'import' },
        ),
      );
      const declared = await attempt(async () => {
        await client.spanLayers.setConstraints(p.gloss, 'igt', rule, undefined, { expected: null });
        return true;
      });
      const person = await attempt(() =>
        client.spans.bulkCreate([{ spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'N.ADJ' }]),
      );
      return { person, imported, declared };
    },
  },
  {
    name: 'each write to a document bumps its version, and a stale claim is refused',
    expect: { versions: [1, 2, 3, 4], stale: { status: 409 } },
    run: async (client) => {
      const p = await project(client);
      const doc = (await client.documents.create(p.id, unique('D'))).id;
      const v = async () => (await client.documents.get(doc)).version;
      const versions = [await v()];
      const text = (await client.texts.create(p.text, doc, 'ab')).id;
      versions.push(await v());
      const [s] = (
        await client.tokens.bulkCreate([{ tokenLayerId: p.sentences, text, begin: 0, end: 2 }])
      ).ids;
      versions.push(await v());
      await client.tokens.bulkUpdate([{ id: s, metadata: [{ op: 'set', path: ['k'], value: 1 }] }]);
      versions.push(await v());
      // Strict mode, claiming a version the document has moved past.
      client.enterStrictMode(doc);
      client.documentVersions[doc] = 1;
      try {
        const stale = await attempt(() =>
          client.tokens.bulkUpdate([{ id: s, metadata: [{ op: 'set', path: ['k'], value: 2 }] }]),
        );
        return { versions, stale };
      } finally {
        client.exitStrictMode();
      }
    },
  },
  {
    name: 'a document name another document holds is refused, or the next free one is taken',
    expect: { refused: { status: 422, nameTaken: 'Story' }, free: 'story (2)' },
    run: async (client) => {
      const p = await project(client);
      await client.documents.create(p.id, 'Story');
      const refused = await attempt(() => client.documents.create(p.id, 'STORY'));
      const { name } = await client.documents.create(p.id, 'story', undefined, undefined, {
        freeName: true,
      });
      return { refused, free: name };
    },
  },
  {
    name: 'config and metadata keys come back in the order core serves them',
    expect: {
      config: [
        '2',
        '10',
        'gamma',
        'Mike',
        'delta',
        'yankee',
        'eps',
        'zeta',
        'Ångström',
        'b',
        'x-ray',
        'alpha',
        'beta',
        '\u00e9p\u00e9e',
      ],
      small: ['aa', 'mm', 'zz'],
      metadata: [
        '2',
        '10',
        'gamma',
        'Mike',
        'delta',
        'yankee',
        'eps',
        'zeta',
        'Ångström',
        'b',
        'x-ray',
        'alpha',
        'beta',
        '\u00e9p\u00e9e',
      ],
      nested: ['mm', 'aa', 'zz'],
      topSmall: ['aa', 'mm', 'zz'],
    },
    run: async (client) => {
      const keys = [
        'zeta',
        'alpha',
        'Mike',
        'beta',
        '10',
        '2',
        '\u00e9p\u00e9e',
        'Ångström',
        'gamma',
        'delta',
        'eps',
        'yankee',
        'x-ray',
        'b',
      ];
      const big = Object.fromEntries(keys.map((k, i) => [k, i]));
      const small = { zz: 1, aa: 2, mm: 3 };
      const p = await project(client);
      await client.projects.setConfig(p.id, 'scenario', 'big', big);
      await client.projects.setConfig(p.id, 'scenario', 'small', small);
      const doc = (await client.documents.create(p.id, unique('D'), { ...big })).id;
      const other = (await client.documents.create(p.id, unique('D'), { nested: small, ...small }))
        .id;
      const config = (await client.projects.get(p.id)).config.scenario;
      return {
        config: Object.keys(config.big),
        small: Object.keys(config.small),
        metadata: Object.keys((await client.documents.get(doc)).metadata),
        nested: Object.keys((await client.documents.get(other)).metadata.nested),
        topSmall: Object.keys((await client.documents.get(other)).metadata).filter(
          (k) => k !== 'nested',
        ),
      };
    },
  },
  {
    name: 'a body read can be narrowed to some layers',
    expect: {
      layers: [
        ['Text', false],
        ['Words', 1],
        ['Gloss', 1],
      ],
      refused: { status: 400 },
    },
    run: async (client) => {
      const p = await project(client);
      const { doc, wordIds } = await document(client, p, 'ab', { words: [[0, 2]] });
      await client.spans.bulkCreate([{ spanLayerId: p.gloss, tokens: [wordIds[0]], value: 'x' }]);
      const d = await client.documents.get(doc, true, undefined, [p.words, p.gloss]);
      const xl = d.textLayers[0];
      const tl = xl.tokenLayers.find((x) => x.id === p.words);
      return {
        layers: [
          [xl.name, xl.text !== null],
          [tl.name, tl.tokens.length],
          [tl.spanLayers[0].name, tl.spanLayers[0].spans.length],
        ],
        refused: await attempt(() => client.documents.get(doc, false, undefined, [p.words])),
      };
    },
  },
];
