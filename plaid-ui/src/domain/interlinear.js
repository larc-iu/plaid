// The interlinear analysis of a sentence another app made, read for display:
// the morphemes of each word, how they join, and the values of the fields
// on the words and the morphemes, laid out word by word. plaid-umr's gloss
// lines (its domain/ilg.js) and plaid-ud's read-only gloss line both read it
// here, so the two apps put the same values under the same words.
//
// The substrate is found by role, never by name. A field is any span layer
// on the sentence, word or morpheme layer that the reading app does not own
// (`ownNamespace`). One that declares a scope in `config.igt.scope` (Word,
// Morpheme or Sentence) has that scope, any other the scope of the token
// layer it hangs off.
//
// A word's morphemes are the morpheme tokens inside its offsets. A morpheme
// token covers its whole word (the shared token hierarchy), so its form is
// `metadata.form`, and a word nobody has segmented is its own one morpheme.
//
// Plain functions with no bare imports: the node suites of plaid-umr and
// plaid-ud load this file by its real path.
import { entryMorphType, equalsBefore, morphemeJoiner, morphemeMorphType } from './morphemes.js';
import { layoutPieces, pieceGapsOf } from './pieces.js';

/**
 * The fields on the substrate's sentence, word and morpheme layers that are
 * not the reading app's own, each `{ layer, scope, lang, sentenceRole }`, in
 * the order sentence, word, morpheme, and layer order within each. With
 * `declaredOnly`, only the layers that declare their scope, as plaid-igt's
 * field settings do on every field it makes, so a layer a script or another
 * app hung on the substrate is not read as a field.
 */
export const igtGlossLayers = (
  sentenceLayer,
  wordLayer,
  morphemeLayer,
  ownNamespace,
  { declaredOnly = false } = {},
) => {
  const out = [];
  const take = (tokenLayer, scope) => {
    (tokenLayer?.spanLayers || []).forEach((layer) => {
      if (ownNamespace && layer.config?.[ownNamespace]) return;
      const igt = layer.config?.igt || {};
      const declared = String(igt.scope || '').toLowerCase();
      if (declaredOnly && !declared) return;
      out.push({
        layer,
        scope: declared || scope,
        lang: igt.lang || null,
        sentenceRole: igt.sentenceRole || null,
      });
    });
  };
  take(sentenceLayer, 'sentence');
  take(wordLayer, 'word');
  take(morphemeLayer, 'morpheme');
  return out;
};

/**
 * A morpheme token as the lines read it: its form (`metadata.form`, else the
 * text under it), the FLEx morph type it joins by (its lexicon entry's,
 * `entryMorphType`, when the entry goes by one, else its own), whether a "="
 * was typed before it, its place among the morphemes of its word, and its gap
 * list when it is in several pieces (pieces.js).
 *
 * An empty form is "emptied by hand" and stays empty, which a line shows as
 * `_`.
 */
export const readMorpheme = (token, slice, entryMorphType = null) => {
  const form = token.metadata?.form;
  return {
    id: token.id,
    begin: token.begin,
    end: token.end,
    text: typeof form === 'string' ? form : slice(token.begin, token.end),
    morphType: morphemeMorphType(token.metadata, entryMorphType),
    equalsBefore: equalsBefore(token.metadata),
    precedence: token.precedence ?? null,
    pieceGaps: pieceGapsOf(token.metadata),
  };
};

/**
 * The morphemes of each word, in their order within it: one storing no
 * precedence after those that store one, as core orders them, then by id.
 * One in several pieces (pieces.js) is there once for each, where it is said,
 * with that piece for its `text`, so a field's value stands under every piece.
 */
export const morphemesPerWord = (words, morphemes) =>
  (words || []).map((w) =>
    asSaid(
      (morphemes || [])
        .filter((m) => m.begin >= w.begin && m.end <= w.end)
        .sort(
          (a, b) =>
            a.begin - b.begin ||
            (a.precedence == null) - (b.precedence == null) ||
            (a.precedence ?? 0) - (b.precedence ?? 0) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        ),
    ),
  );

const asSaid = (morphemes) =>
  morphemes.some((m) => m.pieceGaps)
    ? layoutPieces(morphemes.map((m) => ({ form: m.text, gaps: m.pieceGaps }))).map(
        ({ morpheme, text, gapBefore, gapAfter }) => ({
          ...morphemes[morpheme],
          text,
          gapBefore,
          gapAfter,
        }),
      )
    : morphemes;

/**
 * The joint between two morphemes, or two pieces, side by side. The side that
 * faces a gap of its own morpheme is inside it, where its type says nothing.
 */
export const jointOf = (prev, m) =>
  morphemeJoiner(
    prev?.gapAfter ? null : prev?.morphType,
    m?.gapBefore ? null : m?.morphType,
    m?.equalsBefore === true && !m.gapBefore,
  );

/**
 * The joint to draw BEFORE each morpheme of each word, '' for the first of a
 * word: `[['', '-'], ['', '=', '-']]`.
 */
export const morphemeJoiners = (morphemesByWord) =>
  morphemesByWord.map((ms) => ms.map((m, i) => (i === 0 ? '' : jointOf(ms[i - 1], m))));

/** A value as a line shows it: spaces kept as single spaces, `_` for none. */
export const shownValue = (value) => {
  const v = value == null ? '' : String(value).trim().replace(/\s+/g, ' ');
  return v || '_';
};

/** Whether any morpheme of the words has a form to show. */
export const hasMorphemeForm = (morphemesByWord) =>
  morphemesByWord.flat().some((m) => shownValue(m.text) !== '_');

/**
 * The forms of each word's morphemes. A word nobody has segmented is its own
 * one morpheme, its text.
 */
export const formsPerWord = (morphemesByWord, words) =>
  morphemesByWord.map((ms, i) =>
    ms.length ? ms.map((m) => shownValue(m.text)) : [shownValue(words[i]?.text)],
  );

/**
 * A morpheme-scoped field's values, morpheme by morpheme under each word. A
 * word with no morpheme token has one `_`.
 */
export const morphemeValuesPerWord = (morphemesByWord, layer) => {
  const valueOf = valueByToken(layer);
  return morphemesByWord.map((ms) =>
    ms.length ? ms.map((m) => shownValue(valueOf(m.id))) : ['_'],
  );
};

/** A word-scoped field's value under each word, one item each. */
export const wordValuesPerWord = (words, layer) => {
  const valueOf = valueByToken(layer);
  return words.map((w) => [shownValue(valueOf(w.id))]);
};

// ----- the morph types of linked morphemes -----
//
// A morpheme linked to a lexicon entry stores no copy of the entry's morph
// type, so a reader that draws its joint asks the vocabularies: the entry
// the morpheme's own link names (`linkedEntries`) and the type each entry
// goes by, its own or its headword's (`vocabEntryTypes`).

/**
 * The project's vocabularies with their items, as `vocabLayers.get(id, true)`
 * returns them, or null for a project with none listed. Reads only: a
 * vocabulary that cannot be read is left out.
 */
export async function readProjectVocabularies(client, project) {
  if (!client || !Array.isArray(project?.vocabs)) return null;
  const got = await Promise.all(
    project.vocabs.map((v) =>
      client.vocabLayers.get(v.id, true).catch((err) => {
        console.warn(`Could not read vocabulary ${v.id}:`, err);
        return null;
      }),
    ),
  );
  return got.filter(Boolean);
}

/**
 * The entry each item is a sense of, or null, as plaid-igt's vocabulary
 * reads it (vocabDictionary.js validateVocabRefs): its parent while that is
 * another item of the vocabulary and the chain above it reaches an entry. An
 * item whose parent is gone, or whose chain loops, is an entry of its own.
 */
export const liveParents = (items, byId) => {
  const parentIn = (item) => {
    const p = item?.metadata?.parent;
    return typeof p === 'string' && byId.has(p) ? p : null;
  };
  const out = new Map();
  items.forEach((item) => {
    const p = parentIn(item);
    const seen = new Set([item.id]);
    let cur = p;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      cur = parentIn(byId.get(cur));
    }
    out.set(item.id, p && !cur ? p : null);
  });
  return out;
};

/**
 * The morph type each item of the vocabularies goes by, its own or its
 * headword's, for the items that go by one.
 */
export const vocabEntryTypes = (vocabularies) => {
  const types = new Map();
  (vocabularies || []).forEach((vocab) => {
    const items = vocab?.items || [];
    const byId = new Map(items.map((it) => [it.id, it]));
    const parents = liveParents(items, byId);
    items.forEach((it) => {
      const type = entryMorphType(
        it.id,
        (id) => byId.get(id)?.metadata?.morphType,
        (id) => parents.get(id) ?? null,
      );
      if (type) types.set(it.id, type);
    });
  });
  return types;
};

/**
 * The entry each token's own link names, by token id, from a token layer's
 * `vocabs` as a document body carries them. Only a link over one token
 * names a morpheme's entry.
 */
export const linkedEntries = (vocabs) => {
  const entryOf = new Map();
  (vocabs || []).forEach((vocab) => {
    (vocab.vocabLinks || []).forEach((link) => {
      if (link?.tokens?.length === 1 && link.vocabItem?.id) {
        entryOf.set(link.tokens[0], link.vocabItem.id);
      }
    });
  });
  return entryOf;
};

/** Whether a line laid out word by word shows nothing but `_`. */
const emptyLine = (perWord) => perWord.every((items) => items.every((x) => x === '_'));

/**
 * Every line that can be laid word by word, for a reader with no mapping of
 * its own: the fields on the words, then the morphemes' forms, then the
 * fields on the morphemes, each in layer order. Each line is
 * `{ kind: 'word' | 'forms' | 'morpheme', key, layer, lang, perWord, empty }`
 * (`layer` null and `key` 'forms' for the forms, `key` the layer's id
 * otherwise). `empty` is a line with nothing on it, or the forms when no
 * morpheme has one, which plaid-umr leaves out. They are left out here too
 * unless `keepEmpty`, for a reader that decides over more than one sentence.
 * `joiners` is `morphemeJoiners` of the same words.
 *
 * @param {Array} words `{ id, begin, end, text }`, in order
 * @param {Array} morphemes `readMorpheme` of the morpheme tokens among them
 * @param {Array} glossLayers `igtGlossLayers`
 */
export const igtLines = (words, morphemes, glossLayers, { keepEmpty = false } = {}) => {
  const byWord = morphemesPerWord(words, morphemes);
  const lines = [];
  const push = (line, empty = emptyLine(line.perWord)) => {
    if (!words.length || (empty && !keepEmpty)) return;
    lines.push({ ...line, key: line.layer ? line.layer.id : 'forms', empty });
  };
  const of = (scope) => (glossLayers || []).filter((g) => g.scope === scope);
  of('word').forEach((g) =>
    push({
      kind: 'word',
      layer: g.layer,
      lang: g.lang,
      perWord: wordValuesPerWord(words, g.layer),
    }),
  );
  push(
    { kind: 'forms', layer: null, lang: null, perWord: formsPerWord(byWord, words) },
    !hasMorphemeForm(byWord),
  );
  of('morpheme').forEach((g) =>
    push({
      kind: 'morpheme',
      layer: g.layer,
      lang: g.lang,
      perWord: morphemeValuesPerWord(byWord, g.layer),
    }),
  );
  return { lines, joiners: morphemeJoiners(byWord) };
};

// A span layer's value by the first token of each span. Two spans on one
// token (another app's merge moved a sentence's translation onto the one
// before) are joined with ` | `, their distinct values in span order, which is
// what IGT heals them into when it next opens the document
// (igtReconcile.js planLayerSpanDedup). Keeping the last hid the others, and
// the apps showed different glosses until IGT had run.
//
// Made once per list of spans, which is asked for every sentence, and stays
// the same object across versions of the document while it reads the same.
const VALUES = new WeakMap();

/** A span layer's value on a token, by the first token of each span, or null. */
export function valueByToken(layer) {
  const spans = layer?.spans || [];
  let read = VALUES.get(spans);
  if (!read) {
    read = valuesOf(spans);
    VALUES.set(spans, read);
  }
  return read;
}

function valuesOf(spans) {
  const map = new Map();
  spans.forEach((span) => {
    const first = span.tokens?.[0];
    if (first == null || span.value == null || span.value === '') return;
    const values = map.get(first) ?? [];
    const value = String(span.value);
    if (!values.includes(value)) values.push(value);
    map.set(first, values);
  });
  return (tokenId) => map.get(tokenId)?.join(' | ') ?? null;
}
