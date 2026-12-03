import { cpLength, cpSlicer } from '@larc-iu/plaid-client';
// By its real path: the `node --test` suite has no `@ui` alias.
import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { formOf } from './newUdWord.js';
import { sameData } from '../utils/sameData.js';

// The annotation grid's row model: the sentence > word > morpheme hierarchy,
// with every annotation span already attached to its morpheme.
//
// A pure function of the document body and its layer info, which is why it is
// here and not on ConlluDocument: it reads no instance state and writes none.
// The document caches what it returns against `_dataVersion` (see `sentences`).

// Begin, end, then precedence with none last and id, so the words of one
// token read in the order plaid-core and the ud assistant give them (R4-1-2).
export const byPosition = (a, b) =>
  a.begin - b.begin ||
  a.end - b.end ||
  (a.precedence == null) - (b.precedence == null) ||
  (a.precedence ?? 0) - (b.precedence ?? 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const buildSpanIndex = (layer) => {
  const index = new Map();
  (layer?.spans || []).forEach((span) => {
    const spanTokens = Array.isArray(span.tokens) ? span.tokens : [];
    spanTokens
      .filter((tokenId) => tokenId != null)
      .forEach((tokenId) => {
        if (!index.has(tokenId)) index.set(tokenId, []);
        index.get(tokenId).push(span);
      });
  });
  return index;
};

// The members of `sorted` (sorted by begin) that `parent` contains, in their
// order. Containment (`containsToken`) asks parent.begin <= begin < parent.end,
// so those are one run of the sorted list, found by binary search, and only
// that run is tested for its end. A filter of the whole list for every parent
// was quadratic: a 21,000-word document spent a minute here.
export const tokensWithin = (sorted, parent) => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid].begin < parent.begin) lo = mid + 1;
    else hi = mid;
  }
  const out = [];
  for (let i = lo; i < sorted.length && sorted[i].begin < parent.end; i++) {
    if (sorted[i].end <= parent.end) out.push(sorted[i]);
  }
  return out;
};

// The words in `words` with no UD word under them, which every reader shows
// as a stand-in (below), in their order. Both lists sorted by position.
export const wordsWithNoUdWord = (sortedWords, sortedMorphemes) =>
  sortedWords.filter((word) => tokensWithin(sortedMorphemes, word).length === 0);

// Whether a sentence gets a row, and with it a number. A sentence holding no
// word (a punctuation-only line another app left untokenized) has none, so
// the rows after it number on without a gap. The grid, Ask, `@`, comment
// anchors, the export and the boundary toggle all go by this, and the ud
// assistant's reader (plaid-agent ud/project.py `parse_document`) leaves the
// same sentences out. Both lists sorted by position.
export const sentenceHoldsWords = (sentence, sortedWords, sortedMorphemes) =>
  tokensWithin(sortedWords, sentence).length > 0 ||
  tokensWithin(sortedMorphemes, sentence).length > 0;

// A word another app made (igt's Tokenize, an import into it) has no UD word
// under it. Nothing makes one on open (R3, 2026-10-24): every row stands in
// for it, the one 1:1 UD word over the token, under an id that is no token's
// (`virtual:<token id>`), with no annotation. The grid, the export and a
// reader's view show it, and the first write on it makes it, in the same batch
// as the write (ConlluDocument `_makeWords`). The ud assistant reads the same
// stand-in (plaid-agent ud/project.py `parse_document`).
const VIRTUAL = 'virtual:';

/** Whether a row's word id is a stand-in for a word that has no UD word yet. */
export const isVirtualWordId = (id) => typeof id === 'string' && id.startsWith(VIRTUAL);

/** The token a stand-in word stands over. */
export const standInTokenId = (id) => id.slice(VIRTUAL.length);

const virtualWord = (word) => ({
  id: `${VIRTUAL}${word.id}`,
  begin: word.begin,
  end: word.end,
  precedence: 0,
});

/** The sentence rows for a document body under the given layer info. */
export function buildSentenceRows(body, layerInfo) {
  if (!body) return [];

  const {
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

  const sentenceTokens = [...(sentenceTokenLayer?.tokens || [])].sort(byPosition);
  const wordTokens = [...(wordTokenLayer?.tokens || [])].sort(byPosition);
  const morphemeTokens = [...(morphemeTokenLayer?.tokens || [])].sort(byPosition);

  if (!morphemeTokenLayer) return [];

  // One code-point spread of the body for every slice below. `cpSlice`
  // spreads the whole body per call.
  const slice = cpSlicer(body);

  const formIndex = buildSpanIndex(formLayer);
  const lemmaIndex = buildSpanIndex(lemmaLayer);
  const uposIndex = buildSpanIndex(uposLayer);
  const xposIndex = buildSpanIndex(xposLayer);
  const featuresIndex = buildSpanIndex(featuresLayer);

  const relationList = relationLayer?.relations || [];
  // The enhanced layer's rows, extras and suppressors alike, kept apart from
  // the tree: everything that reads `relations` reads a tree, one head a word.
  const enhancedList = enhancedRelationLayer?.relations || [];

  const buildMorphemeEntry = (morphemeToken, tokenIndex, word) => {
    const id = morphemeToken.id;
    const substring = slice(morphemeToken.begin, morphemeToken.end);
    const formSpan = (formIndex.get(id) || [])[0] || null;
    const lemma = (lemmaIndex.get(id) || [])[0] || null;
    const upos = (uposIndex.get(id) || [])[0] || null;
    const xpos = (xposIndex.get(id) || [])[0] || null;
    const feats = (featuresIndex.get(id) || []).filter((span) => span.value);

    const tokenForm = formOf({ form: formSpan?.value, text: substring });

    return {
      token: morphemeToken,
      tokenForm,
      form: formSpan,
      lemma,
      upos,
      xpos,
      feats,
      word: word || null,
      wordForm: word ? slice(word.begin, word.end) : tokenForm,
      spanIds: {
        form: formSpan?.id || null,
        lemma: lemma?.id || null,
        upos: upos?.id || null,
        xpos: xpos?.id || null,
        features: feats.map((span) => ({ value: span.value, spanId: span.id })),
      },
      tokenIndex,
    };
  };

  const effectiveSentences =
    sentenceTokens.length > 0 ? sentenceTokens : [{ id: '__all__', begin: 0, end: cpLength(body) }];

  const rows = [];
  const rowsByMorpheme = new Map();

  effectiveSentences.forEach((sentence, sentenceIdx) => {
    if (!sentenceHoldsWords(sentence, wordTokens, morphemeTokens)) return;
    const wordsInSentence = tokensWithin(wordTokens, sentence);

    const morphemeEntries = [];
    let tokenIndex = 0;

    if (wordsInSentence.length > 0) {
      wordsInSentence.forEach((word) => {
        const stored = tokensWithin(morphemeTokens, word);
        const wordMorphemes = stored.length > 0 ? stored : [virtualWord(word)];
        wordMorphemes.forEach((morpheme, i) => {
          const entry = buildMorphemeEntry(morpheme, tokenIndex + 1, word);
          if (stored.length === 0) entry.virtual = true;
          entry.isFirstMorphemeOfWord = i === 0;
          entry.wordHasMultipleMorphemes = wordMorphemes.length > 1;
          morphemeEntries.push(entry);
          tokenIndex += 1;
        });
      });
    } else {
      tokensWithin(morphemeTokens, sentence).forEach((morpheme) => {
        const entry = buildMorphemeEntry(morpheme, tokenIndex + 1, null);
        entry.isFirstMorphemeOfWord = true;
        entry.wordHasMultipleMorphemes = false;
        morphemeEntries.push(entry);
        tokenIndex += 1;
      });
    }

    const rowIndex = rows.length;
    morphemeEntries.forEach((entry) => {
      const id = entry.token.id;
      if (!rowsByMorpheme.has(id)) rowsByMorpheme.set(id, []);
      rowsByMorpheme.get(id).push(rowIndex);
    });

    rows.push({
      id: sentence.id ?? sentenceIdx,
      text: slice(sentence.begin, sentence.end),
      sentenceToken: sentenceTokens.length > 0 ? sentence : null,
      tokens: morphemeEntries,
      relations: [],
      enhancedRelations: [],
      lemmaSpans: [],
    });
  });

  // A row's lemma spans are those on any of its morphemes, and its relations
  // those whose source is one of its lemma spans, each in layer order. One
  // pass over each layer rather than one per sentence.
  const rowsByLemmaSpan = new Map();
  (lemmaLayer?.spans || []).forEach((span) => {
    const spanTokens = Array.isArray(span.tokens) ? span.tokens : [];
    const into = new Set();
    spanTokens.forEach((tokenId) => {
      (rowsByMorpheme.get(tokenId) || []).forEach((i) => into.add(i));
    });
    if (into.size === 0) return;
    into.forEach((i) => rows[i].lemmaSpans.push(span));
    const known = rowsByLemmaSpan.get(span.id);
    rowsByLemmaSpan.set(span.id, known ? [...new Set([...known, ...into])] : [...into]);
  });
  const placeRelations = (list, key) =>
    list.forEach((rel) => {
      (rowsByLemmaSpan.get(rel.source) || []).forEach((i) => rows[i][key].push(rel));
    });
  placeRelations(relationList, 'relations');
  placeRelations(enhancedList, 'enhancedRelations');

  return rows;
}

// ----- rows kept from one build to the next -----

/**
 * What `keptSentenceRows` keeps from one build for the next, so an edit
 * works out again only what it changed. Each value is keyed on the objects
 * it was worked out from, which a patch leaves the very objects they were
 * when it did not change them (plaid-ui rawCopy.js): a sorted list on the
 * list it sorts, an index on the spans it indexes, the sentences' words on
 * the three sorted token lists, a word's entry on its spans.
 */
export const sentenceRowMemo = () => ({
  body: null,
  slice: null,
  sorted: new Map(),
  indexes: new Map(),
  layout: null,
  entries: null,
  lemmas: null,
  relations: new Map(),
  rows: null,
});

const sameList = (a, b) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

// `list` sorted by position, kept per list.
const sortedOnce = (memo, key, list) => {
  const kept = memo.sorted.get(key);
  if (kept && kept.list === list) return kept.sorted;
  const sorted = [...(list || [])].sort(byPosition);
  memo.sorted.set(key, { list, sorted });
  return sorted;
};

// The ids of the tokens whose spans in `layer` may read otherwise than in
// the list it was last indexed from: those of every span at a place where
// the two lists do not hold the same object. A span at a place both hold
// is the same span, so a token none of those name has the same spans in the
// same order. Null when the index was not kept (every token may differ).
const spansMoved = (before, after) => {
  const moved = new Set();
  const n = Math.max(before.length, after.length);
  for (let i = 0; i < n; i++) {
    if (before[i] === after[i]) continue;
    for (const span of [before[i], after[i]]) {
      for (const id of Array.isArray(span?.tokens) ? span.tokens : []) moved.add(id);
    }
  }
  return moved;
};

// `buildSpanIndex(layer)` kept per span list, and the tokens whose spans
// may have changed since the last build (`spansMoved`), null for all.
const indexKept = (memo, key, layer) => {
  const list = layer?.spans;
  const kept = memo.indexes.get(key);
  if (kept && kept.list === list) return { index: kept.index, moved: new Set() };
  const index = buildSpanIndex(layer);
  memo.indexes.set(key, { list, index });
  const moved = kept ? spansMoved(kept.list || [], list || []) : null;
  return { index, moved };
};

// Which word, morpheme or stand-in sits at each place of each sentence that
// holds words, as `buildSentenceRows` lays them out, and the rows each
// morpheme is in.
const layOut = (body, slice, sentenceTokens, wordTokens, morphemeTokens) => {
  const effectiveSentences =
    sentenceTokens.length > 0 ? sentenceTokens : [{ id: '__all__', begin: 0, end: cpLength(body) }];
  const rows = [];
  const rowsByMorpheme = new Map();
  effectiveSentences.forEach((sentence, sentenceIdx) => {
    if (!sentenceHoldsWords(sentence, wordTokens, morphemeTokens)) return;
    const wordsInSentence = tokensWithin(wordTokens, sentence);
    const slots = [];
    if (wordsInSentence.length > 0) {
      wordsInSentence.forEach((word) => {
        const stored = tokensWithin(morphemeTokens, word);
        const wordMorphemes = stored.length > 0 ? stored : [virtualWord(word)];
        wordMorphemes.forEach((morpheme, i) =>
          slots.push({
            morpheme,
            word,
            virtual: stored.length === 0,
            first: i === 0,
            several: wordMorphemes.length > 1,
          }),
        );
      });
    } else {
      tokensWithin(morphemeTokens, sentence).forEach((morpheme) =>
        slots.push({ morpheme, word: null, virtual: false, first: true, several: false }),
      );
    }
    const rowIndex = rows.length;
    slots.forEach(({ morpheme }) => {
      if (!rowsByMorpheme.has(morpheme.id)) rowsByMorpheme.set(morpheme.id, []);
      rowsByMorpheme.get(morpheme.id).push(rowIndex);
    });
    rows.push({
      sentence,
      id: sentence.id ?? sentenceIdx,
      text: slice(sentence.begin, sentence.end),
      sentenceToken: sentenceTokens.length > 0 ? sentence : null,
      slots,
    });
  });
  return { sentenceTokens, wordTokens, morphemeTokens, rows, rowsByMorpheme };
};

/**
 * The rows `buildSentenceRows(body, layerInfo)` gives, read exactly as it
 * gives them, worked out again only where what they read changed since the
 * last build with `memo` (`sentenceRowMemo`): an edit to one word's lemma
 * works out that word's entry and its sentence's row, and every other row
 * is the object it was. What changed is told by which objects are new, so
 * nothing is compared deeper than by identity.
 */
export function keptSentenceRows(body, layerInfo, memo) {
  if (!body) return [];
  if (memo.body !== body) {
    Object.assign(memo, sentenceRowMemo(), { body, slice: cpSlicer(body) });
  }
  const { slice } = memo;
  const {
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

  const sentenceTokens = sortedOnce(memo, 'sentence', sentenceTokenLayer?.tokens);
  const wordTokens = sortedOnce(memo, 'word', wordTokenLayer?.tokens);
  const morphemeTokens = sortedOnce(memo, 'morpheme', morphemeTokenLayer?.tokens);
  if (!morphemeTokenLayer) return [];

  // Where every word sits, kept while the three token lists are. Laid out
  // again, each row is matched to the one its sentence had (`was`), and
  // keeps what it had wherever its words are the same.
  const before = memo.layout;
  const sameLayout =
    before?.sentenceTokens === sentenceTokens &&
    before.wordTokens === wordTokens &&
    before.morphemeTokens === morphemeTokens;
  const layout = sameLayout
    ? before
    : layOut(body, slice, sentenceTokens, wordTokens, morphemeTokens);
  memo.layout = layout;
  let was = (i) => (before ? i : -1);
  if (!sameLayout && before) {
    const at = new Map(before.rows.map((row, i) => [row.sentence, i]));
    const sameSlots = (a, b) =>
      a.length === b.length &&
      a.every(
        (x, i) =>
          x.morpheme === b[i].morpheme &&
          x.word === b[i].word &&
          x.virtual === b[i].virtual &&
          x.first === b[i].first &&
          x.several === b[i].several,
      );
    const map = layout.rows.map((row) => {
      const i = at.get(row.sentence);
      return i !== undefined && sameSlots(before.rows[i].slots, row.slots) ? i : -1;
    });
    was = (i) => map[i];
  }

  // Each word's entry, worked out again where one of its spans moved.
  const indexes = {
    form: indexKept(memo, 'form', formLayer),
    lemma: indexKept(memo, 'lemma', lemmaLayer),
    upos: indexKept(memo, 'upos', uposLayer),
    xpos: indexKept(memo, 'xpos', xposLayer),
    features: indexKept(memo, 'features', featuresLayer),
  };
  const moved = (id) => Object.values(indexes).some(({ moved: m }) => m === null || m.has(id));
  const entry = ({ morpheme, word, virtual, first, several }, tokenIndex) => {
    const id = morpheme.id;
    const substring = slice(morpheme.begin, morpheme.end);
    const formSpan = (indexes.form.index.get(id) || [])[0] || null;
    const lemma = (indexes.lemma.index.get(id) || [])[0] || null;
    const upos = (indexes.upos.index.get(id) || [])[0] || null;
    const xpos = (indexes.xpos.index.get(id) || [])[0] || null;
    const feats = (indexes.features.index.get(id) || []).filter((span) => span.value);
    const tokenForm = formOf({ form: formSpan?.value, text: substring });
    const made = {
      token: morpheme,
      tokenForm,
      form: formSpan,
      lemma,
      upos,
      xpos,
      feats,
      word: word || null,
      wordForm: word ? slice(word.begin, word.end) : tokenForm,
      spanIds: {
        form: formSpan?.id || null,
        lemma: lemma?.id || null,
        upos: upos?.id || null,
        xpos: xpos?.id || null,
        features: feats.map((span) => ({ value: span.value, spanId: span.id })),
      },
      tokenIndex,
    };
    if (virtual) made.virtual = true;
    made.isFirstMorphemeOfWord = first;
    made.wordHasMultipleMorphemes = several;
    return made;
  };
  const keptEntries = memo.entries;
  const entries = layout.rows.map((row, r) => {
    const kept = keptEntries?.[was(r)];
    if (kept && !row.slots.some((slot) => moved(slot.morpheme.id))) return kept;
    const made = row.slots.map((slot, i) => {
      const old = kept?.[i];
      return old && !moved(slot.morpheme.id) ? old : entry(slot, i + 1);
    });
    return kept && sameList(kept, made) ? kept : made;
  });
  memo.entries = entries;

  // Each row's lemma spans, in layer order, and the rows each lemma span is
  // in, kept while the layout and the lemma spans are.
  const lemmaList = lemmaLayer?.spans || [];
  let lemmas = memo.lemmas;
  if (!(sameLayout && lemmas?.list === lemmaList)) {
    const keptLists = lemmas?.lists;
    const lists = layout.rows.map(() => []);
    const rowsByLemmaSpan = new Map();
    lemmaList.forEach((span) => {
      const spanTokens = Array.isArray(span.tokens) ? span.tokens : [];
      const into = new Set();
      spanTokens.forEach((tokenId) => {
        (layout.rowsByMorpheme.get(tokenId) || []).forEach((i) => into.add(i));
      });
      if (into.size === 0) return;
      into.forEach((i) => lists[i].push(span));
      const known = rowsByLemmaSpan.get(span.id);
      rowsByLemmaSpan.set(span.id, known ? [...new Set([...known, ...into])] : [...into]);
    });
    lemmas = {
      list: lemmaList,
      lists: lists.map((l, i) => {
        const old = keptLists?.[was(i)];
        return old && sameList(old, l) ? old : l;
      }),
      rowsByLemmaSpan,
    };
    memo.lemmas = lemmas;
  }

  // Each row's relations, in layer order, kept while what they are placed by is.
  const placed = (key, list) => {
    const kept = memo.relations.get(key);
    if (kept && kept.lemmas === lemmas && kept.list === list) return kept.lists;
    const lists = layout.rows.map(() => []);
    list.forEach((rel) => {
      (lemmas.rowsByLemmaSpan.get(rel.source) || []).forEach((i) => lists[i].push(rel));
    });
    const out = lists.map((l, i) => {
      const old = kept?.lists[was(i)];
      return old && sameList(old, l) ? old : l;
    });
    memo.relations.set(key, { lemmas, list, lists: out });
    return out;
  };
  const relations = placed('relations', relationLayer?.relations || []);
  const enhanced = placed('enhanced', enhancedRelationLayer?.relations || []);

  const keptRows = memo.rows;
  const rows = layout.rows.map((row, i) => {
    const kept = keptRows?.[was(i)];
    if (
      kept &&
      kept.id === row.id &&
      kept.text === row.text &&
      kept.sentenceToken === row.sentenceToken &&
      kept.tokens === entries[i] &&
      kept.relations === relations[i] &&
      kept.enhancedRelations === enhanced[i] &&
      kept.lemmaSpans === lemmas.lists[i]
    ) {
      return kept;
    }
    return {
      id: row.id,
      text: row.text,
      sentenceToken: row.sentenceToken,
      tokens: entries[i],
      relations: relations[i],
      enhancedRelations: enhanced[i],
      lemmaSpans: lemmas.lists[i],
    };
  });
  memo.rows = rows;
  return rows;
}

/**
 * `next`, the rows of a new reading of the document, with every row equal to
 * the one of the same sentence in `prev` replaced by `prev`'s. In a row that
 * changed, each of its lists (its words, its relations, its lemma spans) equal
 * to `prev`'s is `prev`'s, and so is every word equal to the one at its place
 * in `prev`'s row. The rows are built anew on each change to the document's
 * data, and the grid is memoized on their identity: kept, a sentence an edit
 * did not touch is not drawn again, and in the sentence it did, only what the
 * edit changed is. `prev` itself when nothing changed.
 */
export function shareRows(prev, next) {
  const before = new Map(prev.map((row) => [row.id, row]));
  let same = prev.length === next.length;
  const rows = next.map((row, i) => {
    const old = before.get(row.id);
    const kept = old ? shareRow(old, row) : row;
    if (kept !== prev[i]) same = false;
    return kept;
  });
  return same ? prev : rows;
}

const shareRow = (old, row) => {
  if (sameData(old, row)) return old;
  const out = {};
  for (const key of Object.keys(row)) {
    out[key] = sameData(old[key], row[key]) ? old[key] : row[key];
  }
  if (out.tokens !== old.tokens) {
    out.tokens = row.tokens.map((entry, i) =>
      sameData(old.tokens[i], entry) ? old.tokens[i] : entry,
    );
  }
  return out;
};

// What the Annotate tab says over a past state with no rows: a state from
// before the UD set-up has tokens but no UD words layer to show them on.
export const historicalEmptyNotice = (layerInfo) =>
  layerInfo?.morphemeTokenLayer
    ? t('This state has no tokens.')
    : t('This state is from before the project was set up for UD.');
