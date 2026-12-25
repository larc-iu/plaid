import { describe, it, expect, vi } from 'vitest';
import { buildRawDoc, makeFakeClient, makeIgtDoc } from './test-helpers.js';
import {
  openAnalysisSources,
  analysisSourcesStatus,
  analysisTable,
  changedAnalysisForms,
} from './analysisSuggest.js';
import {
  anyCaseKeys,
  resolveAnalysisForForm,
  tallyAnalyses,
  tallyProfiles,
  mergeTallies,
  matchSpellings,
  profilesRequest,
} from './analysisMemory.js';
import { IgtDocument, rebaseVocabLinks } from './IgtDocument.js';
import { readIgnoredTokens } from './igtConfig.js';

vi.spyOn(console, 'warn').mockImplementation(() => {});

// What core's token profiles answers for `request` over the documents
// `raws` (plaid-core token_profiles.clj, whose tests hold it to this): per
// word of the layer spelled as one of the values, its spans on the layers
// asked (by layer, then id), its single-token links (by id, with their
// vocabulary), the morphemes inside it (by begin, precedence with none last,
// end, id) with theirs and their place in the word, every entity with only
// the metadata keys asked. Identical profiles of one spelling are counted.
function profilesOf(raws, { tokenLayerId, values, options }) {
  const keys = (meta) =>
    Object.fromEntries(
      options.metadataKeys.filter((k) => k in (meta || {})).map((k) => [k, meta[k]]),
    );
  const sortedJson = (v) =>
    Array.isArray(v)
      ? v.map(sortedJson)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sortedJson(v[k])]),
          )
        : v;
  const counts = new Map();
  const wanted = new Set(values);
  for (const raw of raws) {
    if (options.excludeDocuments.includes(raw.id)) continue;
    const tl = raw.textLayers[0];
    const body = [...tl.text.body];
    const layer = (id) => tl.tokenLayers.find((l) => l.id === id);
    const spansOf = (id) => {
      const out = [];
      options.spanLayers.forEach((sl, i) => {
        for (const l of tl.tokenLayers) {
          const found = (l.spanLayers || []).find((s) => s.id === sl);
          for (const sp of found?.spans || []) {
            if (sp.tokens.includes(id))
              out.push([i, sp.id, { layer: sl, value: sp.value, metadata: keys(sp.metadata) }]);
          }
        }
      });
      return out.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).map((x) => x[2]);
    };
    const linksOf = (id) => {
      const out = [];
      for (const l of tl.tokenLayers) {
        for (const v of l.vocabs || []) {
          for (const lk of v.vocabLinks || []) {
            if (lk.tokens.length === 1 && lk.tokens[0] === id)
              out.push([
                lk.id,
                { item: lk.vocabItem.id, vocab: v.id, metadata: keys(lk.metadata) },
              ]);
          }
        }
      }
      return out.sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x) => x[1]);
    };
    const entity = (t) => ({
      metadata: keys(t.metadata),
      spans: spansOf(t.id),
      links: linksOf(t.id),
    });
    for (const w of layer(tokenLayerId).tokens) {
      const value = body.slice(w.begin, w.end).join('');
      if (!wanted.has(value)) continue;
      const children = options.childLayers.flatMap((cl, i) =>
        layer(cl)
          .tokens.filter((m) => m.begin >= w.begin && m.end <= w.end)
          .map((m) => [i, m]),
      );
      children.sort(
        ([ia, a], [ib, b]) =>
          ia - ib ||
          a.begin - b.begin ||
          (a.precedence == null) - (b.precedence == null) ||
          (a.precedence ?? 0) - (b.precedence ?? 0) ||
          a.end - b.end ||
          (a.id < b.id ? -1 : 1),
      );
      const profile = sortedJson({
        ...entity(w),
        children: children.map(([i, m]) => ({
          layer: options.childLayers[i],
          begin: m.begin - w.begin,
          end: m.end - w.begin,
          ...entity(m),
        })),
      });
      const k = JSON.stringify([value, profile]);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  return {
    profiles: [...counts].sort().map(([k, count]) => {
      const [value, profile] = JSON.parse(k);
      return { value, count, profile };
    }),
    truncated: false,
  };
}

// The vocabularies: kai's stem in two, the second's entry typed by its
// headword.
const vocabularies = () => ({
  v1: {
    id: 'v1',
    name: 'Lexicon',
    items: [
      { id: 'ka', form: 'ka', metadata: { morphType: 'root' } },
      { id: 'i', form: 'i', metadata: {} },
    ],
  },
  v2: {
    id: 'v2',
    name: 'Affixes',
    items: [
      { id: 'head', form: 'ka', metadata: { morphType: 'stem' } },
      { id: 'sense', form: 'ka', metadata: { parent: 'head', senseOrder: 1 } },
    ],
  },
});

// A source document of `body`, a word between spaces, every word one bare
// morpheme unless `morphemes` gives a word's own, with `wordSpans` and
// `morphSpans` on the fields and `links` per vocabulary.
function source(id, body, { morphemes = {}, wordSpans = [], morphSpans = [], links = {} } = {}) {
  const words = [];
  let at = 0;
  for (const w of body.split(' ')) {
    const n = [...w].length;
    words.push({ id: `${id}-w${words.length + 1}`, begin: at, end: at + n });
    at += n + 1;
  }
  const ms = words.flatMap((w, i) =>
    (morphemes[i + 1] ?? [{}]).map((m, j) => ({
      id: m.id ?? `${w.id}-m${j + 1}`,
      text: 'text-1',
      begin: m.begin ?? w.begin,
      end: m.end ?? w.end,
      precedence: 'precedence' in m ? m.precedence : j + 1,
      metadata: m.metadata ?? {},
    })),
  );
  const raw = buildRawDoc({
    body,
    words,
    morphemes: ms,
    wordFields: ['POS'],
    morphFields: ['Gloss', 'Note'],
    morphVocabs: Object.entries(links).map(([v, ls]) => ({ id: v, name: v, vocabLinks: ls })),
  });
  raw.id = id;
  const layers = raw.textLayers[0].tokenLayers;
  layers.find((l) => l.id === 'wordL').spanLayers[0].spans.push(...wordSpans);
  const morph = layers.find((l) => l.id === 'morphL');
  for (const { layer = 0, ...sp } of morphSpans) morph.spanLayers[layer].spans.push(sp);
  // A document read lists spans and links by id.
  const byId = (a, b) => (a.id < b.id ? -1 : 1);
  for (const l of layers) {
    for (const sl of l.spanLayers) sl.spans.sort(byId);
    for (const v of l.vocabs) v.vocabLinks.sort(byId);
  }
  return raw;
}

const span = (id, token, value, metadata = {}, layer = 0) => ({
  id,
  tokens: [token],
  value,
  metadata,
  layer,
});
const link = (id, token, item, metadata = {}) => ({
  id,
  tokens: [token],
  vocabItem: { id: item },
  metadata,
});

// Every shape the rule reads, over three documents and the open one.
const sources = () => [
  // kai as ka-i twice, the morphemes stored in the other order the second
  // time, the stem linked and glossed, a POS on the word; tolu glossed by a
  // machine alone, which never counts.
  source('d-a', 'kai tolu kai', {
    morphemes: {
      1: [
        { id: 'a1', precedence: 1, metadata: { form: 'ka' } },
        { id: 'a2', precedence: 2, metadata: { form: 'i', morphType: 'suffix' } },
      ],
      3: [
        { id: 'a4', precedence: 2, metadata: { form: 'i', morphType: 'suffix' } },
        { id: 'a3', precedence: 1, metadata: { form: 'ka' } },
      ],
    },
    wordSpans: [span('p1', 'd-a-w1', 'V'), span('p2', 'd-a-w3', 'V')],
    morphSpans: [
      span('g1', 'a1', 'go', { prov: 'inferred', provConfirmed: true, provSource: 'x' }),
      span('g2', 'a2', 'PRS'),
      span('g3', 'a3', 'go', { prov: 'inferred', provConfirmed: true }),
      span('g4', 'a4', 'PRS'),
      span('g5', 'd-a-w2-m1', 'one', { prov: 'inferred' }),
    ],
    links: { v1: [link('l1', 'a1', 'ka'), link('l2', 'a3', 'ka')] },
  }),
  // Kai with a form stored null and no precedence, and two glosses on one
  // morpheme (the first by id counts, made second here); tolu a
  // contributor's.
  source('d-b', 'Kai tolu', {
    morphemes: {
      1: [{ id: 'b1', precedence: null, metadata: { form: null, morphType: 'root' } }],
    },
    morphSpans: [
      span('h2', 'b1', 'go.second'),
      span('h1', 'b1', 'go.first'),
      span('h3', 'd-b-w2-m1', 'one', { prov: 'contributed' }),
    ],
  }),
  // kai linked in both vocabularies (the last one's goes, its sense typed by
  // its headword), after a typed "=" a clitic; a token inside the word but not
  // of its whole extent, which is no morpheme of it.
  source('d-c', 'kai kai', {
    morphemes: {
      1: [
        {
          id: 'c1',
          metadata: { equalsBefore: true, morphType: 'enclitic', morphTypeFromEquals: 'enclitic' },
        },
        { id: 'c0', begin: 0, end: 2, metadata: { form: 'ka' } },
      ],
    },
    morphSpans: [span('k1', 'c1', 'go'), span('k2', 'c1', 'aside', {}, 1)],
    links: {
      v1: [link('m1', 'c1', 'ka', { prov: 'inferred' })],
      v2: [link('m2', 'c1', 'sense')],
    },
  }),
  // The open document, which never counts as a source.
  source('doc-1', 'kai Kai tolu', { morphSpans: [span('o1', 'doc-1-w1-m1', 'self')] }),
];

describe('the analysis suggestions from the profiles read', () => {
  it('tally what reading every other document whole tallies', () => {
    const raws = sources();
    const open = makeIgtDoc({ raw: raws[3], vocabularies: vocabularies() });
    const info = open.layerInfo;
    const ignored = readIgnoredTokens(info.primaryTokenLayer.config);
    const spellings = matchSpellings(new Set(['kai', 'Kai', 'tolu']));
    const request = profilesRequest(info, spellings, 'doc-1');
    const fromProfiles = tallyProfiles(new Map(), profilesOf(raws, request).profiles, {
      layerInfo: info,
      vocabularies: vocabularies(),
      ignoredCfg: ignored,
    });
    // The whole-document source as it was: each other document read whole
    // with the project's vocabularies, and tallied as the grid derives it.
    const whole = mergeTallies(
      ...raws
        .filter((r) => r.id !== 'doc-1')
        .map((raw) => {
          const vocabs = rebaseVocabLinks(vocabularies());
          const source = new IgtDocument({ raw, vocabularies: vocabs, client: open.client });
          return tallyAnalyses(new Map(), source.sentences, ignored);
        }),
    );
    for (const form of whole.keys()) if (!spellings.includes(form)) whole.delete(form);
    expect(fromProfiles).toEqual(whole);
    // and the shapes are there: kai twice as ka-i (the bare one in d-c is no
    // analysis), Kai with its first gloss,
    // the clitic with the second vocabulary's entry and its headword's type
    const kai = [...fromProfiles.get('kai').values()];
    expect(kai.map((e) => e.count).sort()).toEqual([1, 2]);
    const twice = kai.find((e) => e.count === 2).analysis.morphemes;
    expect(twice.map((m) => m.form)).toEqual(['ka', 'i']);
    const clitic = kai.find((e) => e.count === 1).analysis.morphemes[0];
    expect(clitic).toMatchObject({ vocabItemId: 'sense', goesBy: 'stem', morphType: 'enclitic' });
    const capital = [...fromProfiles.get('Kai').values()][0].analysis.morphemes[0];
    expect(capital.fields.Gloss).toBe('go.first');
    expect([...fromProfiles.get('tolu').values()].map((e) => e.count)).toEqual([1]);
  });
});

// A word glossed `gloss` on its morpheme, `count` times, as a profiles row.
const glossed = (value, count = 1, gloss = 'go') => ({
  value,
  count,
  profile: {
    metadata: {},
    spans: [],
    links: [],
    children: [
      {
        layer: 'morphL',
        begin: 0,
        end: value.length,
        metadata: {},
        links: [],
        spans: [{ layer: 'msl-0', value: gloss, metadata: {} }],
      },
    ],
  },
});
const glossedKai = (count, gloss) => glossed('kai', count, gloss);
const answerFor = (rows, extra = {}) => ({ profiles: rows, truncated: false, ...extra });

// The open document, nothing analyzed, on a server that answers the profiles
// read with `answer`, or what it returns (or throws it).
function open(answer, body = 'kai kai tolu') {
  const client = makeFakeClient();
  const asked = [];
  client.tokenLayers.profiles = async (...args) => {
    asked.push(args);
    const given = typeof answer === 'function' ? answer() : answer;
    if (given instanceof Error) throw given;
    return given;
  };
  const doc = makeIgtDoc({
    raw: buildRawDoc({
      body,
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: body.lastIndexOf(' ') },
        { id: 'w-3', begin: body.lastIndexOf(' ') + 1, end: body.length },
      ],
    }),
    client,
  });
  return { doc, asked };
}

const respell = (doc, body) =>
  doc._applyRawPatch((raw) => {
    raw.textLayers[0].text.body = body;
  });

describe('the analysis suggestion sources', () => {
  it('asks once, about the open document’s unanalyzed forms in each letter case', async () => {
    const { doc, asked } = open(answerFor([glossedKai()]));
    expect(analysisTable(doc)).toBe(null);
    const p = openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('loading');
    expect(openAnalysisSources(doc)).toBe(p);
    await p;
    expect(analysisSourcesStatus(doc)).toBe('ready');
    expect(asked).toHaveLength(1);
    const [layer, values, options] = asked[0];
    expect(layer).toBe('wordL');
    expect(values).toEqual(['kai', 'Kai', 'KAI', 'KAİ', 'tolu', 'Tolu', 'TOLU']);
    expect(options).toMatchObject({
      spanLayers: ['wsl-0', 'msl-0'],
      childLayers: ['morphL'],
      vocabLinks: true,
      excludeDocuments: ['doc-1'],
    });
    const a = resolveAnalysisForForm('kai', analysisTable(doc));
    expect(a.morphemes[0].fields.Gloss).toBe('go');
    expect(resolveAnalysisForForm('tolu', analysisTable(doc))).toBe(null);
  });

  // H-SERVICES-3: words added on Baseline had no suggestion until a reload.
  it('asks about the spellings an edit brings, and only those', async () => {
    const kai = answerFor([glossedKai()]);
    const { doc, asked } = open(kai);
    await openAnalysisSources(doc);
    await doc.updateMorphemeSpan('virtual:w-1', 'Gloss', 'walk');
    await openAnalysisSources(doc);
    expect(asked).toHaveLength(1);
    doc._applyRawPatch((raw) => {
      raw.textLayers[0].text.body = 'kai kai Maka';
    });
    const p = openAnalysisSources(doc);
    // What was read stands meanwhile.
    expect(analysisSourcesStatus(doc)).toBe('ready');
    expect(openAnalysisSources(doc)).toBe(p);
    kai.profiles = [];
    await p;
    expect(asked.map((a) => a[1])).toEqual([
      ['kai', 'Kai', 'KAI', 'KAİ', 'tolu', 'Tolu', 'TOLU'],
      ['Maka', 'maka', 'MAKA'],
    ]);
    await openAnalysisSources(doc);
    expect(asked).toHaveLength(2);
  });

  it('counts every row: the plurality is over the whole project', async () => {
    const { doc } = open(answerFor([glossedKai(2, 'walk'), glossedKai(3, 'go')]));
    await openAnalysisSources(doc);
    expect(resolveAnalysisForForm('kai', analysisTable(doc)).morphemes[0].fields.Gloss).toBe('go');
  });

  it('suggests nothing when the answer is cut at the server’s cap', async () => {
    const { doc } = open(answerFor([glossedKai()], { truncated: true }));
    await openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('failed');
    expect(analysisTable(doc)).toBe(null);
  });

  it('suggests nothing when the read fails', async () => {
    const { doc } = open(new Error('busy'));
    await openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('failed');
    expect(analysisTable(doc)).toBe(null);
  });

  // RV-APP M1: one dropped read took every suggestion off the page until the
  // document was opened again.
  it('keeps what was read when a later read fails, and asks again after the next edit', async () => {
    const answers = [answerFor([glossedKai()]), new Error('offline'), answerFor([glossed('Maka')])];
    const { doc, asked } = open(() => answers.shift());
    await openAnalysisSources(doc);
    respell(doc, 'kai kai Maka');
    await openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('ready');
    expect(resolveAnalysisForForm('kai', analysisTable(doc)).morphemes[0].fields.Gloss).toBe('go');
    // The redraw after the failed read does not ask by itself.
    await openAnalysisSources(doc);
    expect(asked).toHaveLength(2);
    respell(doc, 'kai kai Maka');
    await openAnalysisSources(doc);
    expect(asked.map((a) => a[1]).slice(1)).toEqual([
      ['Maka', 'maka', 'MAKA'],
      ['Maka', 'maka', 'MAKA'],
    ]);
    expect(resolveAnalysisForForm('Maka', analysisTable(doc)).morphemes[0].fields.Gloss).toBe('go');
  });

  it('suggests nothing for the spellings a later read did not bring, not the open document’s count alone', async () => {
    for (const cut of [false, true]) {
      const later = cut ? answerFor([glossed('tolu')], { truncated: true }) : new Error('offline');
      const answers = [answerFor([glossedKai()]), later, later];
      const { doc, asked } = open(() => answers.shift(), 'kai tolu tolu');
      // Both words are analyzed on open, so tolu is not asked about.
      await doc.updateMorphemeSpan('virtual:w-2', 'Gloss', 'one');
      await doc.updateMorphemeSpan('virtual:w-3', 'Gloss', 'one');
      await openAnalysisSources(doc);
      expect(asked[0][1]).toEqual(['kai', 'Kai', 'KAI', 'KAİ']);
      const span = doc.sentences[0].tokens[2].morphemes[0];
      await doc.updateMorphemeSpan(span.id, 'Gloss', '');
      await openAnalysisSources(doc);
      expect(asked[1][1]).toEqual(['tolu', 'Tolu', 'TOLU']);
      expect(resolveAnalysisForForm('tolu', analysisTable(doc))).toBe(null);
      expect(resolveAnalysisForForm('kai', analysisTable(doc))).not.toBe(null);
      // A cut answer would be cut again: it is not asked for twice.
      respell(doc, 'kai tolu tolu');
      await openAnalysisSources(doc);
      expect(asked).toHaveLength(cut ? 2 : 3);
    }
  });

  it('counts the open document live, and says which forms changed', async () => {
    const { doc } = open(answerFor([]));
    await openAnalysisSources(doc);
    const before = analysisTable(doc);
    expect(resolveAnalysisForForm('kai', before)).toBe(null);
    await doc.updateMorphemeSpan('virtual:w-1', 'Gloss', 'walk');
    const after = analysisTable(doc);
    expect(after).not.toBe(before);
    expect(resolveAnalysisForForm('kai', after).morphemes[0].fields.Gloss).toBe('walk');
    expect([...changedAnalysisForms(before, after)]).toEqual(['kai', ...anyCaseKeys('kai')]);
    expect(analysisTable(doc)).toBe(after);
  });

  it('gives a past state nothing to read', () => {
    const { doc } = open(answerFor([]));
    expect(openAnalysisSources(Object.create(doc, { asOf: { value: '2026-01-01' } }))).toBe(null);
  });
});
