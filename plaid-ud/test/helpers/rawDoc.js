// Build the raw document object that `client.documents.get(id, true)` would
// return for a CoNLL-U import — the same shape ConlluDocument wraps. This
// mirrors importFromConllu's writes step for step (sentence/word/morpheme
// tokens with their metadata, Form/Lemma/UPOS/XPOS/Features spans, dependency
// relations on Lemma spans), so tests can exercise the domain layer offline.
// It doubles as documentation of the UD project layout: substrate layers are
// bound by config.plaid.role, annotation layers by config.ud.* flags.
import { cpSlice } from '@larc-iu/plaid-client';
import { parseCoNLLU, buildConlluHierarchy } from '../../src/utils/conlluParser.js';
import { tokenFormMetadata } from '../../src/domain/conlluSerialize.js';
import { planEnhancedRow } from '../../src/domain/enhancedGraph.js';

// Every UD project has the enhanced relation layer. `enhanced: true` gives it
// the rows the importer would write into it from DEPS, else it is empty.
export function rawDocFromConllu(conlluText, name = 'doc', { enhanced = false } = {}) {
  const parsed = parseCoNLLU(conlluText);
  const hierarchy = buildConlluHierarchy(parsed);
  const enhancedPlans = parsed.sentences.map((s) =>
    s.tokens.map((t) =>
      planEnhancedRow(
        t,
        t.deps,
        s.tokens.some((x) => x.deps),
      ),
    ),
  );

  // Rows a relation touches need a Lemma span to hang off even where LEMMA is
  // `_`. Mirrors importFromConllu; `importMirror.test.js` holds the two
  // together.
  const needsLemma = parsed.sentences.map((s, sentIdx) => {
    const rows = new Set();
    s.tokens.forEach((t, tokIdx) => {
      if (t.deprel) {
        rows.add(t.id);
        if (t.head > 0) rows.add(t.head);
      }
      if (!enhanced) return;
      enhancedPlans[sentIdx][tokIdx].extras.forEach((e) => {
        rows.add(t.id);
        if (e.head > 0) rows.add(e.head);
      });
    });
    return rows;
  });

  const sentenceTokens = [];
  const wordTokens = [];
  const morphemeTokens = [];
  const formSpans = [];
  const lemmaSpans = [];
  const uposSpans = [];
  const xposSpans = [];
  const featSpans = [];
  const relations = [];
  const enhancedRelations = [];

  let nextId = 0;
  const id = (prefix) => `${prefix}-${nextId++}`;

  hierarchy.sentences.forEach((s, sentIdx) => {
    const sentenceToken = { id: id('sent'), begin: s.begin, end: s.end };
    if (s.metadata && Object.keys(s.metadata).length > 0) sentenceToken.metadata = s.metadata;
    sentenceTokens.push(sentenceToken);

    // Lemma span id per CoNLL-U row id, for wiring this sentence's relations.
    const lemmaSpanIdByRow = new Map();

    s.words.forEach((w) => {
      const wordToken = { id: id('word'), begin: w.begin, end: w.end };
      const meta = {};
      if (w.isMwt && w.hasExplicitForm && w.surfaceForm) {
        const text = cpSlice(hierarchy.text, w.begin, w.end);
        Object.assign(meta, tokenFormMetadata(w.surfaceForm, text));
      }
      if (Object.keys(meta).length > 0) wordToken.metadata = meta;
      wordTokens.push(wordToken);

      const wordSubstring = cpSlice(hierarchy.text, w.begin, w.end);
      w.morphemes.forEach((m) => {
        const morphemeId = id('morph');
        morphemeTokens.push({
          id: morphemeId,
          begin: m.begin,
          end: m.end,
          precedence: m.precedence,
        });
        const row = m.row;
        // Form spans only when the surface form differs from the substring
        // (the form-else-substring rule).
        if (row.form && row.form !== wordSubstring) {
          formSpans.push({ id: id('form'), tokens: [morphemeId], value: row.form });
        }
        if (row.lemma || needsLemma[sentIdx]?.has(row.id)) {
          const lemmaId = id('lemma');
          lemmaSpans.push({ id: lemmaId, tokens: [morphemeId], value: row.lemma || null });
          lemmaSpanIdByRow.set(row.id, lemmaId);
        }
        if (row.upos) uposSpans.push({ id: id('upos'), tokens: [morphemeId], value: row.upos });
        if (row.xpos) xposSpans.push({ id: id('xpos'), tokens: [morphemeId], value: row.xpos });
        (row.feats || []).forEach((f) =>
          featSpans.push({ id: id('feat'), tokens: [morphemeId], value: f }),
        );
      });
    });

    // Dependency relations live on Lemma spans; the root is a self-loop.
    s.words.forEach((w) =>
      w.morphemes.forEach((m) => {
        const row = m.row;
        const targetId = lemmaSpanIdByRow.get(row.id);
        if (!row.deprel || !targetId || row.head === row.id) return;
        if (row.head === 0) {
          relations.push({ id: id('rel'), source: targetId, target: targetId, value: row.deprel });
        } else if (row.head > 0) {
          const sourceId = lemmaSpanIdByRow.get(row.head);
          if (sourceId)
            relations.push({
              id: id('rel'),
              source: sourceId,
              target: targetId,
              value: row.deprel,
            });
        }
      }),
    );

    // The enhanced layer's rows: a suppressor over a basic relation DEPS
    // leaves out, and every edge DEPS has that the tree lacks.
    if (enhanced) {
      s.words.forEach((w) =>
        w.morphemes.forEach((m) => {
          const row = m.row;
          const targetId = lemmaSpanIdByRow.get(row.id);
          if (!targetId) return;
          const plan = enhancedPlans[sentIdx][row.id - 1];
          const spanOf = (head) =>
            head === row.id ? null : head === 0 ? targetId : lemmaSpanIdByRow.get(head);
          const basicSource = row.deprel ? spanOf(row.head) : null;
          if (plan.suppress && basicSource) {
            enhancedRelations.push({
              id: id('erel'),
              source: basicSource,
              target: targetId,
              value: null,
              metadata: { suppress: true },
            });
          }
          plan.extras.forEach((e) => {
            const sourceId = spanOf(e.head);
            if (!sourceId) return;
            enhancedRelations.push({
              id: id('erel'),
              source: sourceId,
              target: targetId,
              value: e.deprel,
            });
          });
        }),
      );
    }
  });

  return {
    id: `${name}-id`,
    name,
    textLayers: [
      {
        id: 'text-layer',
        config: { plaid: { role: 'baseline' } },
        text: { id: 'text-1', body: hierarchy.text },
        tokenLayers: [
          { id: 'sentence-layer', config: { plaid: { role: 'sentence' } }, tokens: sentenceTokens },
          // Nested as setup makes them (udProjectSetup.js), which is what
          // core's delete cascade follows.
          {
            id: 'word-layer',
            parentTokenLayer: 'sentence-layer',
            config: { plaid: { role: 'word' } },
            tokens: wordTokens,
          },
          {
            id: 'morpheme-layer',
            parentTokenLayer: 'word-layer',
            config: { plaid: { role: 'syntactic-word' } },
            tokens: morphemeTokens,
            spanLayers: [
              { id: 'form-layer', config: { ud: { form: true } }, spans: formSpans },
              {
                id: 'lemma-layer',
                config: { ud: { lemma: true } },
                spans: lemmaSpans,
                relationLayers: [
                  { id: 'relation-layer', config: { ud: { dependency: true } }, relations },
                  {
                    id: 'enhanced-relation-layer',
                    config: { ud: { enhancedDependency: true } },
                    relations: enhancedRelations,
                  },
                ],
              },
              { id: 'upos-layer', config: { ud: { upos: true } }, spans: uposSpans },
              { id: 'xpos-layer', config: { ud: { xpos: true } }, spans: xposSpans },
              { id: 'features-layer', config: { ud: { features: true } }, spans: featSpans },
            ],
          },
        ],
      },
    ],
  };
}
