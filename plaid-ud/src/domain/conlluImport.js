import { cpSlicer, uuidv7 } from '@larc-iu/plaid-client';
// By its real path rather than through `@ui`, for the same reason
// ConlluDocument.js gives: the `node --test` suite has no alias.
import { normalizeFeature } from '../utils/feats.js';
import { isProvKey } from '../utils/provenanceUi.js';
import { getUdLayerInfo, missingUdLayerLabels } from '../utils/udLayerUtils.js';
import { makeValidators } from '../utils/udVocabMode.js';
import { parseCoNLLU, buildConlluHierarchy } from '../utils/conlluParser.js';
import { tokenFormMetadata } from './conlluSerialize.js';
import { SUPPRESS_KEY, planEnhancedRow } from './enhancedGraph.js';
import { humanizeError, statusOf } from '../../../plaid-ui/src/lib/errors.js';
import { msg, t } from '../../../plaid-ui/src/lib/i18n.js';
import { createOnce } from '../../../plaid-ui/src/lib/createOnce.js';
import { CHUNK, chunk } from '../../../plaid-ui/src/domain/bulkChunks.js';

// The parsed file with every string in it composed (NFC), as the server
// stores text, so the text built of the forms and the tokens measured on it
// are the text that is stored. Composed after parsing, value by value, so a
// value that begins with a mark never composes with the `=` or tab before it.
const composed = (v) => {
  if (typeof v === 'string') return v.normalize('NFC');
  if (Array.isArray(v)) return v.map(composed);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.normalize('NFC'), composed(x)]));
};
// Over the server's cap on a request's body. The person imported a file, so
// it is said in those words rather than the general wording for a 413.
const TOO_LARGE_TO_IMPORT = msg(
  'This file is too large to import. Split it into shorter documents.',
);

// What an import that failed says, in place of humanizeError's general words.
export const importErrorText = (err) =>
  statusOf(err) === 413 ? t(TOO_LARGE_TO_IMPORT) : humanizeError(err, t('Failed to import.'));

const OFF_LIST_FIELDS = [
  ['upos', 'UPOS', (row) => [row.upos]],
  ['xpos', 'XPOS', (row) => [row.xpos]],
  ['feats', 'FEATS', (row) => row.feats || []],
  ['deprel', 'DEPREL', (row) => [row.deprel]],
  // The enhanced graph's labels, held to the same list (H17-2). An edge that
  // repeats the row's own HEAD and DEPREL is the tree's, counted above and not
  // stored again, so it is not counted twice (REV-HFU-7).
  [
    'deprel',
    'DEPS',
    (row) =>
      (row.deps?.edges || [])
        .filter((e) => !(String(e.head) === String(row.head) && e.deprel === row.deprel))
        .map((e) => e.deprel),
  ],
];

// One line per closed list the file writes values outside of. An import is
// not held to a closed list (the server exempts it, as it does parser output),
// so this is where the person importing hears about them.
export function offListWarnings(parsedData, layerInfo) {
  const validators = makeValidators(layerInfo);
  const out = [];
  for (const [field, label, valuesOf] of OFF_LIST_FIELDS) {
    const seen = new Map();
    for (const s of parsedData.sentences) {
      for (const row of s.tokens) {
        for (const v of valuesOf(row)) {
          if (v && validators[field](v)) seen.set(v, (seen.get(v) || 0) + 1);
        }
      }
    }
    if (!seen.size) continue;
    const n = [...seen.values()].reduce((a, b) => a + b, 0);
    // `label` is the column's name in the file (UPOS, DEPS), the same in
    // every language.
    const values = [...seen.keys()].slice(0, 5).join(', ');
    out.push(
      seen.size > 5
        ? t(
            '{n, plural, one {# {label} value} other {# {label} values}} not on the list: {values}, and {more} more.',
            { n, label, values, more: seen.size - 5 },
          )
        : t(
            '{n, plural, one {# {label} value} other {# {label} values}} not on the list: {values}.',
            { n, label, values },
          ),
    );
  }
  return out;
}

// What an import says of the heads it could not write, by what was dropped.
const HEAD_WARNINGS = [
  [
    'basicNoHead',
    msg(
      '{n, plural, one {# dependency relation} other {# dependency relations}} dropped: no head is given.',
    ),
  ],
  [
    'basicNoDeprel',
    msg('{n, plural, one {# HEAD value} other {# HEAD values}} dropped: no DEPREL is given.'),
  ],
  [
    'basicHeadless',
    msg(
      '{n, plural, one {# dependency relation} other {# dependency relations}} dropped: the head is not a row of the sentence.',
    ),
  ],
  [
    'basicSelf',
    msg(
      '{n, plural, one {# dependency relation} other {# dependency relations}} dropped: the head is the word itself.',
    ),
  ],
  [
    'enhancedHeadless',
    msg(
      '{n, plural, one {# enhanced dependency} other {# enhanced dependencies}} dropped: the head is not a row of the sentence.',
    ),
  ],
  [
    'enhancedSelf',
    msg(
      '{n, plural, one {# enhanced dependency} other {# enhanced dependencies}} dropped: the head is the word itself.',
    ),
  ],
];

// CoNLL-U import: text in, a new document in the project out.
//
// Nothing here reads or writes a loaded document. It talks to the client and
// the parser and returns an id, which is why it lives beside ConlluDocument
// rather than inside it. `ConlluDocument.importFromConllu` is the name every
// caller uses and delegates here.
//
// Builds the sentence > word > morpheme hierarchy, creates the text + all
// tokens + annotation spans + dependency relations, and returns the newly
// created document id. On any failure, attempts to delete the partial
// document so the project isn't left polluted.
//
// The document is created under a minted id that `options.mint` (a
// `{ current }`) keeps across imports of the same file, so an import made
// again after a create whose answer was lost names the same id and goes on
// into the document the first made, never a second (createOnce.js).
//
// `options.onProgress`, when given, is called with the fraction of the
// document's rows written (0 to 1) after each write request.
//
// The whole import is one operation of kind import, labelled with the
// document's name, whoever calls it: the import page, the e2e helpers, a
// service or the assistant.
export const importConlluDocument = (
  client,
  projectId,
  name,
  conlluText,
  precomputedLayerInfo = null,
  options = {},
) =>
  client.withOperation(
    `Import CoNLL-U document "${name}"`, // i18n-ignore: an audit label, sent to the server
    () => importDocument(client, projectId, name, conlluText, precomputedLayerInfo, options),
    { kind: 'import', ref: 'format:conllu' },
  );

async function importDocument(client, projectId, name, conlluText, precomputedLayerInfo, options) {
  if (!name || !name.trim()) throw new Error(t('Document name is required'));
  if (!conlluText || !conlluText.trim()) throw new Error(t('No content to import'));

  // Every string the parser returns is a piece of the file, and a piece of a
  // composed text is composed, so a file already composed is not walked.
  const parsedData =
    conlluText === conlluText.normalize('NFC')
      ? parseCoNLLU(conlluText)
      : composed(parseCoNLLU(conlluText));
  if (parsedData.sentences.length === 0) {
    throw new Error(t('No valid sentences found in CoNLL-U data'));
  }

  // Deliberately-unsupported data the parser dropped. Returned to the caller
  // (the import UI toasts these) — non-support must be loud, never silent.
  const importWarnings = [];
  const {
    emptyNodes = 0,
    miscTokens = 0,
    rangeValues = 0,
    emptyNodeDeps = 0,
    unreadableDeps = 0,
    repeatedComments = 0,
    longComments = 0,
    wordlessBlocks = 0,
  } = parsedData.dropped || {};
  if (emptyNodes > 0 || emptyNodeDeps > 0) {
    // One line for both: an enhanced dependency that hangs from an empty node
    // is lost to the same decision as the node.
    importWarnings.push(
      emptyNodes > 0 && emptyNodeDeps > 0
        ? t(
            '{nodes, plural, one {# empty node} other {# empty nodes}} (decimal-ID rows) and {deps, plural, one {# enhanced dependency} other {# enhanced dependencies}} from an empty node dropped: Plaid UD does not store empty nodes.',
            { nodes: emptyNodes, deps: emptyNodeDeps },
          )
        : emptyNodes > 0
          ? t(
              '{n, plural, one {# empty node} other {# empty nodes}} (decimal-ID rows) dropped: Plaid UD does not store empty nodes.',
              { n: emptyNodes },
            )
          : t(
              '{n, plural, one {# enhanced dependency} other {# enhanced dependencies}} from an empty node dropped: Plaid UD does not store empty nodes.',
              { n: emptyNodeDeps },
            ),
    );
  }
  if (unreadableDeps > 0) {
    importWarnings.push(
      t(
        'DEPS values on {n, plural, one {# token row} other {# token rows}} could not be read and were dropped.',
        { n: unreadableDeps },
      ),
    );
  }
  if (repeatedComments > 0) {
    importWarnings.push(
      t(
        '{n, plural, one {# repeated comment line} other {# repeated comment lines}} dropped: Plaid UD stores one comment line of each name per sentence.',
        { n: repeatedComments },
      ),
    );
  }
  if (longComments > 0) {
    importWarnings.push(
      t(
        '{n, plural, one {# comment line} other {# comment lines}} dropped: a comment with no value, or a comment’s name, holds at most 200 characters.',
        { n: longComments },
      ),
    );
  }
  if (wordlessBlocks > 0) {
    importWarnings.push(
      t(
        '{n, plural, one {# sentence with no word rows} other {# sentences with no word rows}} dropped.',
        { n: wordlessBlocks },
      ),
    );
  }
  if (miscTokens > 0) {
    importWarnings.push(
      t(
        'MISC values on {n, plural, one {# token row} other {# token rows}} dropped: Plaid UD does not store the MISC column.',
        { n: miscTokens },
      ),
    );
  }
  if (rangeValues > 0) {
    importWarnings.push(
      t(
        'Values in the LEMMA to DEPS columns of {n, plural, one {# multi-word token row} other {# multi-word token rows}} dropped: Plaid UD stores them on words only.',
        { n: rangeValues },
      ),
    );
  }

  let createdDocumentId = null;
  let storedName;
  try {
    // Names are unique in a project: a name another document holds becomes
    // the first free "Name (2)", which the server picks.
    const documentResponse = await createOnce(options.mint ?? { current: null }, (id) =>
      client.documents.create(projectId, name, undefined, undefined, { id, freeName: true }),
    );
    createdDocumentId = documentResponse.id;
    // The name stored, which the result names. An earlier press that made it
    // (createOnce's `{ id }`) answers none, and that press asked for this one.
    storedName = documentResponse.name ?? name;
    // Layer config is project-level and identical for every document, so a
    // bulk-import caller can pass it in to skip a per-document round trip.
    const layerInfo =
      precomputedLayerInfo || getUdLayerInfo(await client.documents.get(createdDocumentId, true));

    if (!layerInfo.isConfigured) {
      console.error('UD layers missing:', missingUdLayerLabels(layerInfo.missingLayers).join(', '));
      throw new Error(t('This project is not set up for UD.'));
    }
    importWarnings.push(...offListWarnings(parsedData, layerInfo));

    const {
      textLayer,
      sentenceTokenLayer,
      wordTokenLayer,
      morphemeTokenLayer,
      formLayer,
      lemmaLayer,
      uposLayer,
      xposLayer,
      featuresLayer,
      relationLayer,
      enhancedRelationLayer,
    } = layerInfo;

    // What each row's DEPS adds to the enhanced layer: nothing at all for the
    // usual file, whose DEPS is `_` or restates the tree.
    const enhancedPlans = parsedData.sentences.map((s) => {
      // Whether this sentence is annotated for the enhanced graph at all,
      // which is what a bare `_` on one of its words means (enhancedGraph.js).
      const hasDeps = s.tokens.some((row) => row.deps);
      // A DEPS value that could not be read is dropped with a warning, and
      // says nothing: the word keeps the relation its tree gives it.
      return s.tokens.map((row) => planEnhancedRow(row, row.deps, hasDeps && !row.depsUnreadable));
    });

    const hierarchy = buildConlluHierarchy(parsedData);

    // Rows a dependency relation will touch: its target (the row carrying
    // the DEPREL) and its source (the row that one names as HEAD). Each
    // needs a LEMMA span for the relation to hang off, even where the file's
    // LEMMA column is `_`: that is the same null-valued span the editor
    // leaves behind when a lemma is cleared, for the same reason, and it
    // exports as `_` again. Without it an unlemmatized treebank imported
    // with every tree in it dropped, in silence.
    const needsLemma = parsedData.sentences.map((s, sentIdx) => {
      const rows = new Set();
      s.tokens.forEach((row, tokIdx) => {
        if (row.deprel) {
          rows.add(row.id);
          if (row.head > 0) rows.add(row.head);
        }
        // An extra enhanced edge hangs off the same two kinds of row.
        enhancedPlans[sentIdx][tokIdx].extras.forEach((e) => {
          rows.add(row.id);
          if (e.head > 0) rows.add(e.head);
        });
      });
      return rows;
    });

    // Synthetic-offset fallback (no-space/CJK scripts, or a missing `# text`):
    // when a token's surface form can't be located in the sentence text, the
    // hierarchy builder places it gap-free, so its offsets won't match the
    // original. Surface that fidelity loss like the other dropped categories
    // instead of leaving it a silent console.warn.
    const { syntheticOffsetSentences = 0, skippedTextSentences = 0 } = hierarchy.dropped || {};
    if (skippedTextSentences > 0) {
      importWarnings.push(
        t(
          '{n, plural, one {# sentence has} other {# sentences have}} text its rows do not spell, left in no token.',
          { n: skippedTextSentences },
        ),
      );
    }
    if (syntheticOffsetSentences > 0) {
      importWarnings.push(
        t(
          "{n, plural, one {# sentence} other {# sentences}} used synthetic offsets (their tokens couldn't be located in the sentence text, so positions won't match the original).",
          { n: syntheticOffsetSentences },
        ),
      );
    }

    // The text and every token, span and relation are made under an id minted
    // here, so a span names its morpheme and a relation its lemma spans by
    // those ids without waiting for the server's answer.
    const textId = uuidv7();

    // Sentences carry arbitrary `# k = v` metadata; words carry the MWT
    // surface form on `metadata.form` ONLY when the FORM column was
    // explicitly non-underscore. (MISC is not stored — see scope decisions.)
    const sentenceOps = hierarchy.sentences.map((s) => {
      const op = {
        tokenLayerId: sentenceTokenLayer.id,
        text: textId,
        begin: s.begin,
        end: s.end,
      };
      // Drop reserved provenance keys: a `# prov = inferred` comment is not
      // something a CoNLL-U file can assert (only a producer stamps it, and
      // the exporter never emits it — see _buildConllu).
      const meta = Object.fromEntries(
        Object.entries(s.metadata || {}).filter(([k]) => !isProvKey(k)),
      );
      if (Object.keys(meta).length > 0) op.metadata = meta;
      return op;
    });
    // One code-point spread of the text for every word. `cpSlice` spreads the
    // whole text per call, which on a 20,000-word file was 30 s.
    const sliceText = cpSlicer(hierarchy.text);
    const wordOps = [];
    hierarchy.sentences.forEach((s) =>
      s.words.forEach((w) => {
        const op = { tokenLayerId: wordTokenLayer.id, text: textId, begin: w.begin, end: w.end };
        const meta = {};
        if (w.isMwt && w.hasExplicitForm && w.surfaceForm) {
          Object.assign(meta, tokenFormMetadata(w.surfaceForm, sliceText(w.begin, w.end)));
        }
        if (Object.keys(meta).length > 0) op.metadata = meta;
        wordOps.push(op);
      }),
    );
    const morphemeOps = [];
    const morphemeMeta = []; // parallel to morphemeOps
    hierarchy.sentences.forEach((s, sentIdx) => {
      s.words.forEach((w) => {
        const wordSubstring = sliceText(w.begin, w.end);
        w.morphemes.forEach((m) => {
          morphemeOps.push({
            id: uuidv7(),
            tokenLayerId: morphemeTokenLayer.id,
            text: textId,
            begin: m.begin,
            end: m.end,
            precedence: m.precedence,
          });
          morphemeMeta.push({ sentIdx, row: m.row, wordSubstring });
        });
      });
    });

    const morphemeIds = morphemeOps.map((op) => op.id);

    // Annotation spans on morphemes.
    const lemmaSpanIds = parsedData.sentences.map((s) => s.tokens.map(() => null));
    const formOps = [];
    const lemmaOps = [];
    const lemmaMeta = [];
    const uposOps = [];
    const xposOps = [];
    const featOps = [];
    let unreadableFeats = 0;

    morphemeMeta.forEach((meta, i) => {
      const morphemeId = morphemeIds[i];
      if (!morphemeId) return;
      const row = meta.row;
      const rowIndex = row.id - 1;

      if (formLayer && row.form && row.form !== meta.wordSubstring) {
        formOps.push({ spanLayerId: formLayer.id, tokens: [morphemeId], value: row.form });
      }
      if (lemmaLayer && (row.lemma || needsLemma[meta.sentIdx]?.has(row.id))) {
        lemmaOps.push({
          id: uuidv7(),
          spanLayerId: lemmaLayer.id,
          tokens: [morphemeId],
          value: row.lemma || null,
        });
        lemmaMeta.push({ sentIdx: meta.sentIdx, rowIndex });
      }
      if (uposLayer && row.upos) {
        uposOps.push({ spanLayerId: uposLayer.id, tokens: [morphemeId], value: row.upos });
      }
      if (xposLayer && row.xpos) {
        xposOps.push({ spanLayerId: xposLayer.id, tokens: [morphemeId], value: row.xpos });
      }
      if (featuresLayer && Array.isArray(row.feats)) {
        // Through the one reader, so an off-spec `Gender = Fem` in the file
        // lands under the same name a typed one does. A pair the reader cannot
        // complete (`Gender=`, `Polite`) is nothing to store, and is counted.
        // An empty column or the empty entry of `A=1||B=2` held nothing, so it
        // is skipped and not counted. What the file says otherwise stands: an
        // import records a corpus, and the Validation tab is where what it
        // recorded is judged.
        row.feats.forEach((f) => {
          const feature = normalizeFeature(f);
          if (!feature) {
            if (String(f).trim()) unreadableFeats += 1;
            return;
          }
          featOps.push({
            spanLayerId: featuresLayer.id,
            tokens: [morphemeId],
            value: feature.pair,
          });
        });
      }
    });

    if (unreadableFeats > 0) {
      importWarnings.push(
        t(
          '{n, plural, one {# FEATS entry could not be read and was dropped.} other {# FEATS entries could not be read and were dropped.}}',
          { n: unreadableFeats },
        ),
      );
    }

    lemmaMeta.forEach((lm, k) => {
      lemmaSpanIds[lm.sentIdx][lm.rowIndex] = lemmaOps[k].id;
    });

    // Dependency relations, hung on the lemma spans by their minted ids.
    const relationOps = [];
    const enhancedOps = [];
    // Heads that cannot be written, dropped with a warning: a HEAD of `_`
    // beside a DEPREL, a HEAD beside a DEPREL of `_` (a relation is stored
    // with its label), one that is no row of the sentence, and one that is
    // the row itself (which would read as a root, the way a root is stored).
    const dropped = {
      basicNoHead: 0,
      basicNoDeprel: 0,
      basicHeadless: 0,
      basicSelf: 0,
      enhancedHeadless: 0,
      enhancedSelf: 0,
    };
    if (relationLayer) {
      parsedData.sentences.forEach((sentence, sentIdx) => {
        const ids = lemmaSpanIds[sentIdx];
        sentence.tokens.forEach((token, tokIdx) => {
          const targetId = ids[tokIdx];
          if (!token.deprel) {
            if (token.head !== null) dropped.basicNoDeprel += 1;
            return;
          }
          if (!targetId) return;
          if (token.head === null) {
            dropped.basicNoHead += 1;
            return;
          }
          if (token.head === token.id) {
            dropped.basicSelf += 1;
            return;
          }
          const sourceId = token.head === 0 ? targetId : ids[token.head - 1];
          if (!sourceId) {
            dropped.basicHeadless += 1;
            return;
          }
          relationOps.push({
            relationLayerId: relationLayer.id,
            source: sourceId,
            target: targetId,
            value: token.deprel,
          });
        });
      });
      // The enhanced layer's rows, in the same batch as the tree they differ
      // from but in a bulk create of their own: the server takes one layer's
      // relations to a call. A suppressor lies over its row's own basic
      // relation, so it is written only where that relation was.
      const basicPairs = new Set(relationOps.map((op) => `${op.source} ${op.target}`));
      parsedData.sentences.forEach((sentence, sentIdx) => {
        const ids = lemmaSpanIds[sentIdx];
        sentence.tokens.forEach((token, tokIdx) => {
          const targetId = ids[tokIdx];
          if (!targetId) return;
          const plan = enhancedPlans[sentIdx][tokIdx];
          const spanOf = (head) => (head === 0 ? targetId : ids[head - 1]);
          const basicSource = token.deprel ? spanOf(token.head) : null;
          if (plan.suppress && basicSource && basicPairs.has(`${basicSource} ${targetId}`)) {
            enhancedOps.push({
              relationLayerId: enhancedRelationLayer.id,
              source: basicSource,
              target: targetId,
              value: null,
              metadata: { [SUPPRESS_KEY]: true },
            });
          }
          plan.extras.forEach((e) => {
            if (e.head === token.id) {
              dropped.enhancedSelf += 1;
              return;
            }
            const sourceId = spanOf(e.head);
            if (!sourceId) {
              dropped.enhancedHeadless += 1;
              return;
            }
            enhancedOps.push({
              relationLayerId: enhancedRelationLayer.id,
              source: sourceId,
              target: targetId,
              value: e.deprel,
            });
          });
        });
      });
    }
    for (const [kind, message] of HEAD_WARNINGS) {
      const n = dropped[kind];
      if (n > 0) importWarnings.push(t(message, { n }));
    }

    // The text with its sentences first (a sentence layer partitions its
    // text, so they arrive together), then the words, the morphemes, the
    // annotation spans and the relations, each layer's rows cut into bulk
    // creates of CHUNK rows (plaid-ui bulkChunks.js). Bulk creates that
    // follow one another share a request while together they hold at most
    // CHUNK rows, so no request holds the write lock for more rows than one
    // chunk or passes the server's cap on a request's body, and a short
    // document is a few requests rather than one per layer. Every row is made
    // under an id minted here, so the later requests name the earlier rows
    // without waiting. A refusal of any of them is taken back by the catch,
    // which deletes the document.
    const requests = [
      {
        rows: sentenceOps.length,
        writes: [
          (b) => {
            b.texts.create(textLayer.id, createdDocumentId, hierarchy.text, undefined, undefined, {
              id: textId,
              // Where the words begin and end, which the server composes the
              // body by, only when a character is left decomposed for them.
              ...(hierarchy.text !== hierarchy.text.normalize('NFC') && {
                tokenEdges: [...new Set(wordOps.flatMap((op) => [op.begin, op.end]))],
              }),
            });
            b.tokens.bulkCreate(sentenceOps);
          },
        ],
      },
    ];
    const queue = (kind, ops) =>
      chunk(ops).forEach((slice) => {
        const last = requests[requests.length - 1];
        const write = (b) => b[kind].bulkCreate(slice);
        if (last.rows + slice.length <= CHUNK) {
          last.rows += slice.length;
          last.writes.push(write);
        } else {
          requests.push({ rows: slice.length, writes: [write] });
        }
      });
    [wordOps, morphemeOps].forEach((ops) => queue('tokens', ops));
    [formOps, lemmaOps, uposOps, xposOps, featOps].forEach((ops) => queue('spans', ops));
    [relationOps, enhancedOps].forEach((ops) => queue('relations', ops));
    // `options.onProgress(fraction)` hears how much of the document is
    // written, by rows, once after each request, so a long document moves the
    // import's progress line while the server writes it.
    const totalRows = requests.reduce((sum, r) => sum + r.rows, 0);
    let written = 0;
    for (const { rows, writes } of requests) {
      await client.batched(async (b) => writes.forEach((write) => write(b)));
      written += rows;
      options.onProgress?.(totalRows ? written / totalRows : 1);
    }

    return { documentId: createdDocumentId, name: storedName, importWarnings };
  } catch (err) {
    if (createdDocumentId) {
      try {
        await client.documents.delete(createdDocumentId);
      } catch (delErr) {
        console.error('Failed to clean up document after import failure:', delErr);
        // Name the partial document so the user can delete it by hand. The
        // original error message stays at the front.
        const wrapped = new Error(
          t('{error} The partial document “{name}” was not deleted. Delete it by hand.', {
            error: importErrorText(err),
            name: (storedName ?? name).trim(),
          }),
        );
        wrapped.cause = err;
        throw wrapped;
      }
    }
    throw err;
  }
}
