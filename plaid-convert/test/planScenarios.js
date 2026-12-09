// What core does with an import where the converter's reading of a plan
// (src/planReads.js) depends on it, as scenarios: each makes plans, imports
// them through `importPlan`, and answers an outcome (plain JSON: what was
// read back, or the status the import was refused with) with the outcome
// core gives. The unit test (src/planScenarios.test.js) checks the reader
// gives it, `importPlan` reading a plan as the converter does, and the
// parity run (e2e/parity.mjs) checks a private core still does, `importPlan`
// sending the plan as the app sends it and reading the project back. So each
// expectation is core's, checked every night.
//
// What no plan can show is left to core's own tests: a document's version
// moved by a write after the
// import, a stale claim, a body read narrowed to some layers, a vocabulary
// borrowed from another project (the reader refuses it, PlanGap), a value
// written again after the import, an entry form changed, a metadata patch,
// and a partitioning layer's tokens written twice (a plan writes a layer's
// tokens once).

import { uuidv7 } from '../../plaid-client-js/src/ids.js';

/** The outcome of an import that may be refused: what it read as, or how it was refused. */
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
    if (data['name-taken']) out.nameTaken = data['name-taken'];
    return out;
  }
};

let n = 0;
const unique = (s) => `${s} ${Date.now() % 1e6}-${(n += 1)}`;

/**
 * A new project's plan shaped as igt's setup shapes one, with the rules
 * `rules` names on its layers (`{words, morphemes, gloss}`, each a list): a
 * text layer, sentences partitioning it, words in the sentences, morphemes
 * under the words, a field on the words and one on the morphemes, a relation
 * layer. Answers `{plan, ids}`, `plan.documents` empty.
 */
function project({ rules = {}, name = 'Scenario', config = {} } = {}) {
  const ids = {
    project: uuidv7(),
    text: uuidv7(),
    sentences: uuidv7(),
    words: uuidv7(),
    morphemes: uuidv7(),
    gloss: uuidv7(),
    mgloss: uuidv7(),
    deps: uuidv7(),
  };
  const held = (list) => (list ? { scenario: list } : {});
  const plan = {
    project: {
      id: ids.project,
      name: unique(name),
      config,
      textLayers: [
        {
          id: ids.text,
          name: 'Text',
          config: {},
          tokenLayers: [
            {
              id: ids.sentences,
              name: 'Sentences',
              overlapMode: 'partitioning',
              parentTokenLayer: null,
              config: {},
              spanLayers: [],
            },
            {
              id: ids.words,
              name: 'Words',
              overlapMode: 'non-overlapping',
              parentTokenLayer: ids.sentences,
              config: {},
              constraints: held(rules.words),
              spanLayers: [
                {
                  id: ids.gloss,
                  name: 'Gloss',
                  config: {},
                  constraints: held(rules.gloss),
                  relationLayers: [{ id: ids.deps, name: 'Links', config: {} }],
                },
              ],
            },
            {
              id: ids.morphemes,
              name: 'Morphemes',
              overlapMode: 'any',
              parentTokenLayer: ids.words,
              config: {},
              constraints: held(rules.morphemes),
              spanLayers: [{ id: ids.mgloss, name: 'Morpheme gloss', config: {} }],
            },
          ],
        },
      ],
    },
    documents: [],
  };
  return { plan, ids };
}

/**
 * A document of `p` (project's answer) with `body` as its text, one sentence
 * over it unless `sentences` says, and the words, morphemes, glosses,
 * relations and links given: tokens as `[begin, end, precedence?]`, a span
 * as `[wordIndex, value, id?]`, a relation as `[sourceSpanId, targetSpanId,
 * value]`, a link as `[itemId, morphemeIndex]`. Answers the document, its
 * tokens' ids beside it (not enumerable) as `wordIds` and `morphemeIds`.
 */
function document(p, body, opts = {}) {
  const { ids } = p;
  const length = [...body].length;
  const tokens = (list) =>
    list.map(([begin, end, precedence]) => ({
      id: uuidv7(),
      begin,
      end,
      ...(precedence !== undefined ? { precedence } : {}),
    }));
  const sentences = tokens(opts.sentences ?? [[0, length]]);
  const words = tokens(opts.words ?? []);
  const morphemes = tokens(opts.morphemes ?? []);
  const spans = (opts.spans ?? []).map(([w, value, id]) => ({
    id: id ?? uuidv7(),
    tokens: [words[w].id],
    value,
  }));
  const relations = (opts.relations ?? []).map(([source, target, value]) => ({
    id: uuidv7(),
    source,
    target,
    value,
  }));
  const d = {
    id: uuidv7(),
    name: opts.name ?? unique('Doc'),
    ...(opts.freeName ? { freeName: true } : {}),
    ...(opts.metadata ? { metadata: opts.metadata } : {}),
    textLayers: [
      {
        id: ids.text,
        text: {
          id: uuidv7(),
          body,
          ...(opts.tokenEdges ? { tokenEdges: opts.tokenEdges } : {}),
        },
        tokenLayers: [
          { id: ids.sentences, tokens: sentences },
          {
            id: ids.words,
            tokens: words,
            spanLayers: [{ id: ids.gloss, spans, relationLayers: [{ id: ids.deps, relations }] }],
          },
          { id: ids.morphemes, tokens: morphemes },
        ],
      },
    ],
    ...(opts.links
      ? {
          vocabLinks: opts.links.map(([item, m]) => ({
            id: uuidv7(),
            vocabItem: item,
            tokens: [morphemes[m].id],
          })),
        }
      : {}),
    ...(opts.comments ? { comments: opts.comments } : {}),
  };
  // Beside the document, not in it: a plan carries no such key.
  return Object.defineProperties(d, {
    wordIds: { value: words.map((t) => t.id) },
    morphemeIds: { value: morphemes.map((t) => t.id) },
  });
}

/** The plan `p` with `docs`. */
const withDocuments = (p, ...docs) => ({ ...p.plan, documents: docs });

/** A vocabulary of the project with entries of `forms`, and their ids. */
const vocabulary = (forms, name = 'Lexicon') => {
  const items = forms.map((form) => ({ id: uuidv7(), form }));
  return { vocab: { id: uuidv7(), name: unique(name), config: {}, items }, items };
};

/** The layer `id` of a document read. */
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

/** The one document a project read holds. */
const only = (reads) => reads.documents[0];

export const PLAN_SCENARIOS = [
  {
    name: 'text is stored composed, map keys and names too',
    expect: {
      name: 'caf\u00e9',
      key: ['caf\u00e9'],
      value: 'caf\u00e9',
      body: 'caf\u00e9 x',
      config: ['caf\u00e9'],
    },
    run: async (importPlan) => {
      const p = project({ config: { scenario: { k: { 'cafe\u0301': 1 } } } });
      // No sentence: the text is shorter once composed.
      const d = document(p, 'cafe\u0301 x', {
        sentences: [],
        name: 'cafe\u0301',
        metadata: { 'cafe\u0301': 'cafe\u0301' },
      });
      const reads = await importPlan(withDocuments(p, d));
      const read = only(reads);
      return {
        name: read.name,
        key: Object.keys(read.metadata),
        value: read.metadata['caf\u00e9'],
        body: read.textLayers[0].text.body,
        config: Object.keys(reads.project.config.scenario.k),
      };
    },
  },
  {
    name: 'an import keeps decomposed a character a token edge falls inside',
    expect: { body: 'e\u0301 x', length: 4 },
    run: async (importPlan) => {
      const p = project();
      const d = document(p, 'e\u0301 x', { sentences: [], tokenEdges: [0, 1, 2, 4] });
      const body = only(await importPlan(withDocuments(p, d))).textLayers[0].text.body;
      return { body, length: [...body].length };
    },
  },
  {
    name: 'offsets count code points',
    expect: { inside: { ok: true }, beyond: { status: 400 } },
    run: async (importPlan) => {
      const p = project();
      const inside = await attempt(async () => {
        await importPlan(withDocuments(p, document(p, '\u{1D538}bc', { words: [[0, 3]] })));
        return true;
      });
      const q = project();
      const beyond = await attempt(() =>
        importPlan(withDocuments(q, document(q, '\u{1D538}bc', { words: [[0, 4]] }))),
      );
      return { inside, beyond };
    },
  },
  {
    name: 'a non-overlapping layer refuses overlaps, in one write and against what an earlier write stored',
    expect: { together: { status: 400 }, later: { status: 409 } },
    run: async (importPlan) => {
      const p = project();
      const together = await attempt(() =>
        importPlan(
          withDocuments(
            p,
            document(p, 'abcdef', {
              words: [
                [3, 5],
                [4, 6],
              ],
            }),
          ),
        ),
      );
      // Core writes 500 tokens a request: the 501st overlaps the first.
      const q = project();
      const words = Array.from({ length: 500 }, (_, i) => [2 * i, 2 * i + 1]);
      const later = await attempt(() =>
        importPlan(withDocuments(q, document(q, 'a'.repeat(1000), { words: [...words, [0, 2]] }))),
      );
      return { together, later };
    },
  },
  {
    name: 'a partitioning layer is tiled whole',
    expect: { gap: { status: 400 }, short: { status: 400 } },
    run: async (importPlan) => {
      const p = project();
      const gap = await attempt(() =>
        importPlan(
          withDocuments(
            p,
            document(p, 'abcdef', {
              sentences: [
                [0, 2],
                [3, 6],
              ],
            }),
          ),
        ),
      );
      const q = project();
      const short = await attempt(() =>
        importPlan(withDocuments(q, document(q, 'abcdef', { sentences: [[0, 5]] }))),
      );
      return { gap, short };
    },
  },
  {
    name: 'a nested token lies inside a token of its parent layer',
    expect: { outside: { status: 400 }, zeroWidth: { status: 400 } },
    run: async (importPlan) => {
      const at = (morphemes) => {
        const p = project();
        return attempt(() =>
          importPlan(withDocuments(p, document(p, 'ab cd', { words: [[0, 2]], morphemes }))),
        );
      };
      return { outside: await at([[1, 4]]), zeroWidth: await at([[1, 1]]) };
    },
  },
  {
    name: 'a rule a layer holds from the start refuses a document that breaks it',
    expect: {
      second: { status: 422, violations: ['single-span'] },
      narrow: { status: 422, violations: ['coextensive'] },
      twoLinks: { status: 422, violations: ['single-link'] },
      kept: { ok: true },
    },
    run: async (importPlan) => {
      const p = project({ rules: { gloss: [{ type: 'single-span' }] } });
      const second = await attempt(() =>
        importPlan(
          withDocuments(
            p,
            document(p, 'ab cd', {
              words: [[0, 2]],
              spans: [
                [0, 'x'],
                [0, 'y'],
              ],
            }),
          ),
        ),
      );
      const morphemeRules = { morphemes: [{ type: 'coextensive' }, { type: 'single-link' }] };
      const q = project({ rules: morphemeRules });
      const narrow = await attempt(() =>
        importPlan(
          withDocuments(q, document(q, 'abcd', { words: [[0, 4]], morphemes: [[0, 2, 1]] })),
        ),
      );
      const r = project({ rules: morphemeRules });
      const { vocab, items } = vocabulary(['ab', 'cd']);
      r.plan.project.vocabs = [vocab];
      const linked = (links) =>
        withDocuments(r, document(r, 'abcd', { words: [[0, 4]], morphemes: [[0, 4, 1]], links }));
      const twoLinks = await attempt(() =>
        importPlan(
          linked([
            [items[0].id, 0],
            [items[1].id, 0],
          ]),
        ),
      );
      const s = project({ rules: morphemeRules });
      s.plan.project.vocabs = [vocabulary(['ab']).vocab];
      const [item] = s.plan.project.vocabs[0].items;
      const kept = await attempt(async () => {
        const reads = await importPlan(
          withDocuments(
            s,
            document(s, 'abcd', { words: [[0, 4]], morphemes: [[0, 4, 1]], links: [[item.id, 0]] }),
          ),
        );
        return layerOf(only(reads), s.ids.morphemes).constraints;
      });
      return { second, narrow, twoLinks, kept: kept.ok ? { ok: true } : kept };
    },
  },
  {
    name: 'a closed list does not refuse a value an import writes, held from the start or put in force after',
    expect: {
      held: { ok: ['ADJ', 'N'] },
      after: { ok: { values: ['ADJ'], rules: ['single-span', 'value-set'] } },
    },
    run: async (importPlan) => {
      const rule = [
        { type: 'single-span' },
        { type: 'value-set', values: ['N', 'V'], delimiters: '.', parts: 'all' },
      ];
      const spans = [
        [0, 'N'],
        [1, 'ADJ'],
      ];
      const words = [
        [0, 2],
        [3, 5],
      ];
      const p = project({ rules: { gloss: rule } });
      const held = await attempt(async () => {
        const reads = await importPlan(withDocuments(p, document(p, 'ab cd', { words, spans })));
        return layerOf(only(reads), p.ids.gloss)
          .spans.map((s) => s.value)
          .sort();
      });
      const q = project();
      const plan = withDocuments(q, document(q, 'ab cd', { words, spans: [[1, 'ADJ']] }));
      plan.rulesAfter = {
        other: [
          {
            kind: 'span',
            layerId: q.ids.gloss,
            name: 'Gloss',
            constraints: { scenario: rule },
            stored: null,
          },
        ],
      };
      const after = await attempt(async () => {
        const reads = await importPlan(plan);
        const gloss = layerOf(only(reads), q.ids.gloss);
        return {
          values: gloss.spans.map((s) => s.value),
          rules: (gloss.constraints.scenario || []).map((c) => c.type).sort(),
        };
      });
      return { held, after };
    },
  },
  {
    name: 'a document counts a write per request of its import, and one for a vocabulary its links reach once the import is recorded',
    expect: { plain: 4, linked: 6, recorded: 7 },
    run: async (importPlan) => {
      const version = async (plan) => only(await importPlan(plan)).version;
      const p = project();
      const plain = await version(withDocuments(p, document(p, 'ab', { words: [[0, 2]] })));
      const linkedPlan = () => {
        const q = project();
        const { vocab, items } = vocabulary(['ab']);
        q.plan.project.vocabs = [vocab];
        return withDocuments(
          q,
          document(q, 'ab', { words: [[0, 2]], morphemes: [[0, 2]], links: [[items[0].id, 0]] }),
        );
      };
      const linked = await version(linkedPlan());
      const plan = linkedPlan();
      const [, words] = plan.project.textLayers[0].tokenLayers;
      // Rules to put in force after the documents: the import is recorded.
      plan.rulesAfter = {
        other: [
          {
            kind: 'token',
            layerId: words.id,
            name: 'Words',
            constraints: { scenario: [{ type: 'single-link' }] },
            stored: null,
          },
        ],
      };
      return { plain, linked, recorded: await version(plan) };
    },
  },
  {
    name: 'a document name another document holds is refused, or the next free one is taken',
    expect: { refused: { status: 422, nameTaken: 'Story' }, free: 'story (2)' },
    run: async (importPlan) => {
      const p = project();
      const refused = await attempt(() =>
        importPlan(
          withDocuments(
            p,
            document(p, 'a', { name: 'Story' }),
            document(p, 'b', { name: 'STORY' }),
          ),
        ),
      );
      const q = project();
      const reads = await importPlan(
        withDocuments(
          q,
          document(q, 'a', { name: 'Story' }),
          document(q, 'b', { name: 'story', freeName: true }),
        ),
      );
      return { refused, free: reads.documents.map((d) => d.name).find((x) => x !== 'Story') };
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
    run: async (importPlan) => {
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
      const p = project({ config: { scenario: { big, small } } });
      const one = document(p, 'a', { name: 'one', metadata: { ...big } });
      const two = document(p, 'b', { name: 'two', metadata: { nested: small, ...small } });
      const reads = await importPlan(withDocuments(p, one, two));
      const named = (name) => reads.documents.find((d) => d.name === name);
      const config = reads.project.config.scenario;
      return {
        config: Object.keys(config.big),
        small: Object.keys(config.small),
        metadata: Object.keys(named('one').metadata),
        nested: Object.keys(named('two').metadata.nested),
        topSmall: Object.keys(named('two').metadata).filter((k) => k !== 'nested'),
      };
    },
  },
  {
    name: 'core refuses metadata, names, text and comments past its limits',
    expect: {
      blankKey: { status: 400 },
      comment10000: { ok: true },
      comment10001: { status: 400 },
      controlKey: { status: 400 },
      deep: { status: 400 },
      invisibleName: { status: 400 },
      key200: { ok: true },
      key201: { status: 400 },
      keys500: { ok: true },
      keys501: { status: 400 },
      layerName: { status: 400 },
      markOnlyName: { ok: true },
      name500: { ok: true },
      name501: { status: 400 },
      projectName: { status: 400 },
      string10240: { ok: true },
      string10241: { status: 400 },
      surrogateName: { status: 400 },
      surrogateText: { status: 400 },
      vocabName: { status: 400 },
    },
    run: async (importPlan) => {
      const cp = (...c) => String.fromCodePoint(...c);
      const ok = async (fn) => attempt(async () => (await fn(), true));
      const doc = (name, metadata, opts = {}) => {
        const p = project();
        return ok(() =>
          importPlan(
            withDocuments(
              p,
              document(p, opts.body ?? 'ab', {
                ...(name !== null ? { name } : {}),
                ...(metadata ? { metadata } : {}),
                ...(opts.comments ? { comments: opts.comments } : {}),
              }),
            ),
          ),
        );
      };
      const changed = (change) => {
        const p = project();
        change(p.plan.project);
        return ok(() => importPlan(withDocuments(p)));
      };
      let deepMap = { v: 1 };
      for (let i = 0; i < 12; i++) deepMap = { d: deepMap };
      const comment = (body) => [{ id: uuidv7(), entityType: 'document', entityId: null, body }];
      const commented = (length) => {
        const p = project();
        const d = document(p, 'ab');
        d.comments = comment('c'.repeat(length)).map((c) => ({ ...c, entityId: d.id }));
        return ok(() => importPlan(withDocuments(p, d)));
      };
      return {
        string10240: await doc(null, { note: 'x'.repeat(10240) }),
        string10241: await doc(null, { note: 'x'.repeat(10241) }),
        keys500: await doc(
          null,
          Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i])),
        ),
        keys501: await doc(
          null,
          Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`k${i}`, i])),
        ),
        deep: await doc(null, deepMap),
        blankKey: await doc(null, { ' ': 1 }),
        key200: await doc(null, { ['k'.repeat(200)]: 1 }),
        key201: await doc(null, { ['k'.repeat(201)]: 1 }),
        controlKey: await doc(null, { [`a${cp(1)}`]: 1 }),
        name500: await doc('m'.repeat(500)),
        name501: await doc('n'.repeat(501)),
        invisibleName: await doc(cp(0x200b, 0x2060)),
        markOnlyName: await doc(cp(0x0600)),
        surrogateName: await doc(`a${String.fromCharCode(0xd800)}b`),
        layerName: await changed((project) => {
          project.textLayers[0].tokenLayers[1].spanLayers[0].name = 'L'.repeat(501);
        }),
        vocabName: await changed((project) => {
          project.vocabs = [{ id: uuidv7(), name: 'V'.repeat(501), config: {}, items: [] }];
        }),
        projectName: await changed((project) => {
          project.name = 'P'.repeat(501);
        }),
        surrogateText: await doc(null, null, { body: `a${String.fromCharCode(0xdc00)}b` }),
        comment10000: await commented(10000),
        comment10001: await commented(10001),
      };
    },
  },
  {
    name: 'document names are compared folded by the full case-fold table',
    expect: [422, 422, 422, 422, 422, 422, 'free'],
    run: async (importPlan) => {
      const cp = (...c) => String.fromCodePoint(...c);
      const pairs = [
        [cp(0xfb01, 0x6c, 0x65), 'file'],
        [cp(0xb5), cp(0x3bc)],
        [cp(0x149), cp(0x2bc, 0x6e)],
        [cp(0xfb00), 'ff'],
        [cp(0x1f88), cp(0x1f00, 0x3b9)],
        ['Stra' + cp(0xdf) + 'e', 'STRASSE'],
        [cp(0x131), 'i'],
      ];
      const out = [];
      for (const [a, b] of pairs) {
        const p = project();
        const plan = withDocuments(p, document(p, 'a', { name: a }), document(p, 'b', { name: b }));
        out.push((await attempt(() => importPlan(plan))).status ?? 'free');
      }
      return out;
    },
  },
  {
    name: 'reads serve documents by name, spans and relations by id, tokens in the canonical order',
    expect: {
      names: ['Ab', 'B2', 'Zed', 'a', 'b'],
      spans: ['s0', 's1', 's2'],
      tokens: [1, 2, 0, 3, 4],
      relation: [true, true],
    },
    run: async (importPlan) => {
      const p = project();
      const ids = Array.from({ length: 3 }, () => uuidv7());
      const morphemes = [
        [0, 6, 2],
        [0, 3, 1],
        [0, 6, 1],
        [0, 2],
        [0, 4],
      ];
      const main = document(p, 'abcdef', {
        name: 'Zed',
        words: [[0, 6]],
        morphemes,
        spans: [2, 0, 1].map((i) => [0, `s${i}`, ids[i]]),
        relations: [[ids[2], ids[0], 'r']],
      });
      const others = ['b', 'B2', 'a', 'Ab'].map((name) => document(p, 'x', { name }));
      const reads = await importPlan(withDocuments(p, others[0], main, ...others.slice(1)));
      const d = reads.documents.find((x) => x.name === 'Zed');
      const extent = new Map(main.morphemeIds.map((id, i) => [id, i]));
      const rel = layerOf(d, p.ids.deps).relations[0];
      return {
        names: reads.documents.map((x) => x.name),
        spans: layerOf(d, p.ids.gloss).spans.map((sp) => sp.value),
        tokens: layerOf(d, p.ids.morphemes).tokens.map((t) => extent.get(t.id)),
        relation: [rel.source === ids[2], rel.target === ids[0]],
      };
    },
  },
  {
    name: 'a same-ancestor rule held from the start refuses a relation across its token layer, and one over a layer whose tokens may overlap',
    expect: {
      inside: { ok: 1 },
      across: { status: 422, violations: ['same-ancestor'] },
      overlapping: { status: 400 },
    },
    run: async (importPlan) => {
      const ruled = (tokenLayer) => {
        const p = project();
        p.plan.project.textLayers[0].tokenLayers[1].spanLayers[0].relationLayers[0].constraints = {
          scenario: [{ type: 'same-ancestor', 'token-layer': p.ids[tokenLayer] }],
        };
        return p;
      };
      const linked = (p, words) => {
        const a = uuidv7();
        const b = uuidv7();
        return withDocuments(
          p,
          document(p, 'ab cd', {
            sentences: [
              [0, 3],
              [3, 5],
            ],
            words,
            spans: [
              [0, 'x', a],
              [1, 'y', b],
            ],
            relations: [[a, b, 'r']],
          }),
        );
      };
      const p = ruled('sentences');
      const inside = await attempt(async () => {
        const read = only(
          await importPlan(
            linked(p, [
              [0, 1],
              [1, 2],
            ]),
          ),
        );
        return layerOf(read, p.ids.deps).relations.length;
      });
      const q = ruled('sentences');
      const across = await attempt(() =>
        importPlan(
          linked(q, [
            [0, 2],
            [3, 5],
          ]),
        ),
      );
      const r = ruled('morphemes');
      const overlapping = await attempt(() => importPlan(withDocuments(r)));
      return { inside, across, overlapping };
    },
  },
  {
    name: 'max-in-degree and acyclic do not refuse the relations an import writes, held from the start or put in force after',
    expect: {
      held: { ok: { relations: 3, rules: ['acyclic', 'max-in-degree'] } },
      after: { ok: { relations: 3, rules: ['acyclic', 'max-in-degree'] } },
    },
    run: async (importPlan) => {
      const rules = [{ type: 'max-in-degree', max: 1 }, { type: 'acyclic' }];
      // Two relations into one span, and a cycle.
      const cyclic = (p) => {
        const [a, b, c] = [uuidv7(), uuidv7(), uuidv7()];
        return withDocuments(
          p,
          document(p, 'ab cd ef', {
            words: [
              [0, 2],
              [3, 5],
              [6, 8],
            ],
            spans: [
              [0, 'x', a],
              [1, 'y', b],
              [2, 'z', c],
            ],
            relations: [
              [a, b, 'r'],
              [c, b, 'r'],
              [b, a, 'r'],
            ],
          }),
        );
      };
      const outcome = (p, plan) =>
        attempt(async () => {
          const deps = layerOf(only(await importPlan(plan)), p.ids.deps);
          return {
            relations: deps.relations.length,
            rules: (deps.constraints.scenario || []).map((c) => c.type).sort(),
          };
        });
      const p = project();
      p.plan.project.textLayers[0].tokenLayers[1].spanLayers[0].relationLayers[0].constraints = {
        scenario: rules,
      };
      const held = await outcome(p, cyclic(p));
      const q = project();
      const plan = cyclic(q);
      plan.rulesAfter = {
        other: [
          {
            kind: 'relation',
            layerId: q.ids.deps,
            name: 'Links',
            constraints: { scenario: rules },
            stored: null,
          },
        ],
      };
      const after = await outcome(q, plan);
      return { held, after };
    },
  },
  {
    name: "IGT's rules put in force after the import with no repair leave out a field's rule its data breaks",
    expect: {
      ok: { gloss: [], words: ['single-link'], morphemes: ['coextensive', 'single-link'] },
    },
    run: async (importPlan) => {
      const p = project();
      const [text] = p.plan.project.textLayers;
      const role = (layer, name) => {
        layer.config = { ...layer.config, plaid: { role: name } };
      };
      role(text, 'baseline');
      role(text.tokenLayers[0], 'sentence');
      role(text.tokenLayers[1], 'word');
      role(text.tokenLayers[2], 'morpheme');
      text.tokenLayers[1].spanLayers[0].config = { igt: { scope: 'Word' } };
      // Two glosses on the first word.
      const d = document(p, 'ab cd', {
        words: [
          [0, 2],
          [3, 5],
        ],
        spans: [
          [0, 'x'],
          [0, 'y'],
        ],
      });
      const plan = { ...withDocuments(p, d), rulesAfter: { igt: { repair: false } } };
      return attempt(async () => {
        const read = only(await importPlan(plan));
        const igt = (id) => (layerOf(read, id).constraints.igt || []).map((c) => c.type).sort();
        return {
          gloss: igt(p.ids.gloss),
          words: igt(p.ids.words),
          morphemes: igt(p.ids.morphemes),
        };
      });
    },
  },
];
