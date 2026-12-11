// Pure derivation functions. Take a raw plaid-client document + its layer
// info + project + vocabularies; return the render-friendly view used by the
// editor. Cached in IgtDocument by `_version`.
//
// This is the documentParser.js logic relocated and trimmed to be a pure fn
// over arguments instead of constructing its own state. Note the lookup maps
// (tokenLookup, sentenceLookup, tokenPositionMaps, sentenceIndexLookup,
// findSentenceForToken) are produced together so they stay in sync with
// `sentences`.

import { provState, provOrigin } from '../../client/provenance.js';
import { entryMorphTypesOf, itemsById, linkedItem } from './vocabLookup.js';
import {
  readDocumentMetadata,
  readOrthographies,
  readIgnoredTokens,
  isTokenIgnored,
  orthographyKey,
} from './igtConfig.js';
import { virtualMorphemeId } from './virtualMorpheme.js';
import { morphemeMorphType } from '../../ui/domain/morphemes.js';
import { bracketPieces, assignLanes, isMweLink } from './mwe.js';

// Local copy of plaid-client-js's cpSlicer (spread the body into code points
// ONCE; each slice is then O(slice length) — cpSlice re-spreads the whole
// string per call, which is quadratic across thousands of tokens). Inlined
// rather than imported so a stale vite prebundle of the linked client package
// can't break the editor (the export exists there too for other consumers).
const cpSlicer = (s) => {
  const chars = [...(s ?? '')];
  return (begin, end) => chars.slice(begin, end).join('');
};

export function deriveDocumentData(raw, layerInfo, project) {
  const configuredMetadata = {};
  const fields = readDocumentMetadata(project?.config);
  if (Array.isArray(fields) && raw?.metadata) {
    fields.forEach((field) => {
      if (field?.name && Object.prototype.hasOwnProperty.call(raw.metadata, field.name)) {
        configuredMetadata[field.name] = raw.metadata[field.name];
      }
    });
  }
  return {
    id: raw?.id,
    name: raw?.name,
    project: raw?.project,
    version: raw?.version,
    mediaUrl: raw?.mediaUrl,
    // The recording's length in seconds, when the server read it at upload.
    mediaDuration: raw?.mediaDuration,
    text: layerInfo.primaryTextLayer?.text,
    metadata: configuredMetadata,
  };
}

export function deriveAlignmentTokens(layerInfo) {
  const layer = layerInfo.alignmentTokenLayer;
  if (!layer || !Array.isArray(layer.tokens)) return [];
  return [...layer.tokens]
    .map((t) => ({ ...t, annotations: {} }))
    .sort((a, b) => a.begin - b.begin);
}

// Build the sentence > token > morpheme view, plus lookup maps and the
// binary-search findSentenceForToken function. Returns one bundle so all
// derivations share one traversal.
//
// Sentence by sentence. `kept` is the bundle this returned for the
// document's last version (or null), and a sentence whose inputs are all the
// very values its derivation read then is that derivation, the same object.
// An edit copies only what it changes and leaves every other row the object
// it was (plaid-ui rawCopy.js), so an edit works out again the sentences it
// touched, where it used to work out the whole document. What a sentence's
// derivation reads is listed in `sentenceInputs`, beside the reading itself
// in `deriveSentence`, and what every sentence reads is in `worldOf`: a
// change there works out every sentence. `rederived` says how many sentences
// were worked out afresh.
export function deriveSentences(raw, layerInfo, vocabularies, kept = null) {
  const primaryTokenLayer = layerInfo.primaryTokenLayer;
  const sentenceTokenLayer = layerInfo.sentenceTokenLayer;
  const morphemeTokenLayer = layerInfo.morphemeTokenLayer;
  const spanLayers = layerInfo.spanLayers;
  const body = layerInfo.primaryTextLayer?.text?.body ?? '';
  const world = worldOf(body, layerInfo, vocabularies);
  const was = kept?.kept && sameList(kept.kept.world, world) ? kept.kept : null;
  const memo = { world };

  // One prebuilt code-point slicer for the whole pass: cpSlice spreads the
  // entire body per call, which is quadratic across thousands of tokens.
  // The body is in the world, so a kept one slices the same.
  memo.sliceBody = was?.sliceBody ?? cpSlicer(body);
  const sliceBody = memo.sliceBody;

  // Vocab links live on the project's vocab table (loaded separately by
  // IgtDocument.load as `_vocabularies` and patched by the vocab mutations),
  // NOT embedded on the document's token layers. One combined map keyed by
  // token id serves both word tokens and morphemes (a link may target either).
  memo.lexicons = lexiconsOf(vocabularies, was?.lexicons);
  const linkOf = singleTokenLinks(memo.lexicons);
  const entryTypes = collectEntryMorphTypes(memo.lexicons);

  // A token the ignored-tokens rule excludes (punctuation, by default) is read
  // as the text it covers, exactly as if no token were there: ud's Tokenize
  // makes a token for each run of punctuation, and igt must look the same
  // whether ud made one or not (Luke, 2026-10-16). Its text falls in the gap
  // between words, so it is no word anywhere the sentences reach.
  memo.words = wordsOf(primaryTokenLayer, sliceBody, was?.words);
  const words = memo.words.sorted;

  // Per-layer tokenId -> span maps, built in ONE pass over each layer's spans
  // (first span per token wins, matching the old `.find` order), and kept
  // while the layer's span list is the same list. Annotation collection is
  // then O(layers) per item; the previous scan-all-spans-per-item approach
  // was quadratic and took seconds on real (FLEx-imported) documents.
  memo.spanMaps = new Map();
  const buildSpanMaps = (layers) =>
    (layers || []).map((sl) => {
      const before = was?.spanMaps.get(sl.id);
      const map = before && before.spans === sl.spans ? before.map : spanMapOf(sl.spans);
      memo.spanMaps.set(sl.id, { spans: sl.spans, map });
      return { name: sl.name, map };
    });
  const ctx = {
    sliceBody,
    linkOf,
    entryTypes,
    wordSpanMaps: buildSpanMaps(spanLayers.word),
    morphSpanMaps: buildSpanMaps(spanLayers.morpheme),
    sentSpanMaps: buildSpanMaps(spanLayers.sentence),
    orthographies: readOrthographies(primaryTokenLayer?.config) || [],
    hasMorphemes: !!morphemeTokenLayer,
  };

  // Morphemes grouped by parent word via same-extent (begin/end) match.
  memo.morphemes = morphemesOf(morphemeTokenLayer, memo.words, was?.morphemes);
  ctx.morphemesByWord = memo.morphemes.byWord;

  // Sentence bucketing. Single sweep over the begin-sorted words (sentences
  // are a begin-sorted partition), instead of filtering the whole word list
  // per sentence.
  const sentenceTokens = sortedByBegin(sentenceTokenLayer?.tokens);
  const wordsBySentence = [];
  let ti = 0;
  for (const s of sentenceTokens) {
    while (ti < words.length && words[ti].token.begin < s.begin) ti++;
    const inSentence = [];
    while (ti < words.length && words[ti].token.begin < s.end) {
      const w = words[ti];
      if (w.token.begin >= s.begin && w.token.end <= s.end) inSentence.push(w);
      ti++;
    }
    wordsBySentence.push(inSentence);
  }

  // Multi-word expressions are drawn in one sentence each (`placeMwes`).
  const mwes = placeMwes(sentenceTokens, wordsBySentence, memo.lexicons);

  memo.sentences = new Map();
  let rederived = 0;
  const enrichedSentences = sentenceTokens.map((s, i) => {
    const inputs = sentenceInputs(s, wordsBySentence[i], mwes.get(i) || [], ctx);
    const before = was?.sentences.get(s.id);
    if (before && sameList(before.inputs, inputs)) {
      memo.sentences.set(s.id, before);
      return before.sentence;
    }
    rederived++;
    const sentence = deriveSentence(s, wordsBySentence[i], mwes.get(i) || [], ctx);
    memo.sentences.set(s.id, { inputs, sentence });
    return sentence;
  });

  const sortedSentences = [...enrichedSentences].sort((a, b) => a.begin - b.begin);

  const tokenLookup = new Map();
  const sentenceLookup = new Map();
  const tokenPositionMaps = new Map();
  const sentenceIndexLookup = new Map();
  enrichedSentences.forEach((sentence, sIdx) => {
    sentenceLookup.set(sentence.id, sentence);
    sentenceIndexLookup.set(sentence.id, sIdx);
    const entry = memo.sentences.get(sentence.id);
    if (!entry.positions) {
      entry.positions = new Map();
      (sentence.tokens || []).forEach((tok, tIdx) => entry.positions.set(tok.id, tIdx));
    }
    tokenPositionMaps.set(sentence.id, entry.positions);
    for (const tok of sentence.tokens || []) tokenLookup.set(tok.id, tok);
  });

  const findSentenceForToken = makeBinarySearchSentenceLookup(sortedSentences);

  return {
    sentences: enrichedSentences,
    sortedSentences,
    tokenLookup,
    sentenceLookup,
    tokenPositionMaps,
    sentenceIndexLookup,
    findSentenceForToken,
    rederived,
    kept: memo,
  };
}

const sameList = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
};

// What every sentence's derivation reads: the text (each token's content and
// each gap is a slice of it), the word layer's config (the ignore rule and
// the orthographies), whether there is a morpheme layer (a word nobody
// analyzed gets its virtual morpheme only then), the fields' names in their
// order (every token's `annotations` is keyed by them), and each
// vocabulary's id and name (a linked token's summary carries both). A
// layer's rows are not here: they are read row by row, per sentence.
function worldOf(body, layerInfo, vocabularies) {
  const span = layerInfo.spanLayers || {};
  const names = (layers) => (layers || []).map((l) => l.name);
  const world = [
    body,
    layerInfo.primaryTokenLayer?.config,
    !!layerInfo.morphemeTokenLayer,
    JSON.stringify([names(span.word), names(span.morpheme), names(span.sentence)]),
  ];
  for (const vocab of Object.values(vocabularies || {})) world.push(vocab?.id, vocab?.name);
  return world;
}

// A list's rows sorted by `begin` (a stable sort, so rows that begin
// together keep their order).
const sortedByBegin = (rows) => [...(rows || [])].sort((a, b) => a.begin - b.begin);

// tokenId -> the first span over it.
function spanMapOf(spans) {
  const map = new Map();
  for (const s of spans || []) {
    if (!Array.isArray(s.tokens)) continue;
    for (const tid of s.tokens) if (!map.has(tid)) map.set(tid, s);
  }
  return map;
}

// The words: every token of the word layer the ignore rule keeps, each with
// the text it covers, sorted by where it begins. Kept while the token list
// and the world are the same.
function wordsOf(layer, sliceBody, was) {
  const tokens = layer?.tokens;
  if (was && was.tokens === tokens) return was;
  const ignoredCfg = readIgnoredTokens(layer?.config);
  const sorted = (tokens || [])
    .map((token) => ({ token, content: sliceBody(token.begin, token.end) }))
    .filter((w) => !isTokenIgnored(w.content, ignoredCfg))
    .sort((a, b) => a.token.begin - b.token.begin);
  return { tokens, sorted };
}

// word id -> the morpheme tokens of that word, in the layer's order. A
// morpheme's word is the word of the same extent. Kept while the morpheme
// list and the words are the same.
function morphemesOf(layer, words, was) {
  const tokens = layer?.tokens;
  if (was && was.tokens === tokens && was.words === words) return was;
  const byWord = new Map();
  if (layer) {
    const wordKey = new Map();
    words.sorted.forEach((w) => wordKey.set(`${w.token.begin}-${w.token.end}`, w.token));
    (tokens || []).forEach((m) => {
      const parent = wordKey.get(`${m.begin}-${m.end}`);
      if (!parent) return;
      if (!byWord.has(parent.id)) byWord.set(parent.id, []);
      byWord.get(parent.id).push(m);
    });
  }
  return { tokens, words, byWord };
}

// Each vocabulary as derive reads it: its links, the index of its entries
// and the type each entry goes by. The index and the types are kept while the
// entry list holds the same entries under the same ids (a patch puts a new
// object in place of an entry it changes, IgtDocument cloneVocabs, but
// settling an entry's pending id writes the id into the entry itself), the
// link map while the link list is the same list.
function lexiconsOf(vocabularies, was) {
  return Object.values(vocabularies || {}).map((vocab, i) => {
    const before = was?.[i];
    const items = Array.isArray(vocab.items) ? vocab.items : null;
    const ids = items ? items.map((it) => it?.id) : null;
    const sameItems =
      !!before &&
      !!items &&
      !!before.items &&
      sameList(before.items, items) &&
      sameList(before.ids, ids);
    const links = vocab.vocabLinks;
    return {
      vocab,
      items: items ? items.slice() : null,
      ids,
      byId: sameItems ? before.byId : itemsById(vocab),
      types: sameItems ? before.types : entryMorphTypesOf(vocab.items),
      links,
      linkMap: before && before.links === links ? before.linkMap : linksByToken(links),
    };
  });
}

// tokenId -> the single-token link over it, in one vocabulary. Multi-token
// links are ignored here (they're not surfaced on the token view); the parser
// used to warn about and randomly keep one of duplicate single-token links,
// but we drop that for now: the data shouldn't get into that state and the
// warning had no follow-through without a long-lived client to schedule the
// cleanup against. The last one wins.
function linksByToken(links) {
  const map = new Map();
  for (const link of links || []) {
    if (!Array.isArray(link.tokens) || link.tokens.length !== 1 || !link.vocabItem) continue;
    map.set(link.tokens[0], link);
  }
  return map;
}

// tokenId -> `{ link, lexicon }`, the link a token goes by over every
// vocabulary: the last vocabulary's, where two link one token.
function singleTokenLinks(lexicons) {
  if (lexicons.length === 1) {
    const [lexicon] = lexicons;
    return (id) => {
      const link = lexicon.linkMap.get(id);
      return link ? { link, lexicon } : null;
    };
  }
  return (id) => {
    for (let i = lexicons.length - 1; i >= 0; i -= 1) {
      const link = lexicons[i].linkMap.get(id);
      if (link) return { link, lexicon: lexicons[i] };
    }
    return null;
  };
}

// The token-view summary of a link (`token.vocabItem`).
function linkSummary({ link, lexicon }) {
  const linkMeta = link.metadata || {};
  return {
    ...linkedItem(lexicon.byId, link),
    vocabId: lexicon.vocab.id,
    vocabName: lexicon.vocab.name,
    linkId: link.id,
    // Provenance state ('human' | 'machine' | 'contributed' | 'verified')
    // of the LINK — the editor renders each distinctly; the auto-linker
    // and analysis memory treat 'machine' as replaceable/unvouched.
    // provOrigin (null | 'inferred' | 'contributed') is what a verified
    // link's tooltip needs, since the state folds both origins.
    prov: provState(linkMeta),
    provOrigin: provOrigin(linkMeta),
    // Who made the link: the built-in link rule replaces only its own.
    provSource: linkMeta.provSource ?? null,
    // The entry its producer chose (provDetail.vocabItem), recorded by a
    // producer that weighed which entry is meant, not just the form.
    provPick: linkMeta.provDetail?.vocabItem ?? null,
  };
}

// Multi-word expressions (MWEs, links over two or more word tokens) are drawn
// in the sentence of their first live member: sentence index -> the MWEs
// drawn there, each `{ link, lexicon, memberIdx, partial }`, in the order of
// the vocabularies and their links. `memberIdx` is the members' sorted
// places among the sentence's words. A member in another sentence, or one
// whose token no longer exists, stays out of the drawing (`partial` marks the
// MWE so the validators can say so); an MWE with fewer than two live members
// here is not drawn at all.
function placeMwes(sentenceTokens, wordsBySentence, lexicons) {
  const out = new Map();
  let place = null;
  for (const lexicon of lexicons) {
    for (const link of lexicon.links || []) {
      if (!isMweLink(link)) continue;
      if (!place) {
        place = new Map();
        wordsBySentence.forEach((ws, si) =>
          ws.forEach((w, wi) => place.set(w.token.id, { si, wi })),
        );
      }
      const placed = link.tokens.map((id) => place.get(id)).filter(Boolean);
      if (!placed.length) continue;
      const home = placed.reduce(
        (a, p) => (sentenceTokens[p.si].begin < sentenceTokens[a].begin ? p.si : a),
        placed[0].si,
      );
      const here = placed.filter((p) => p.si === home);
      if (here.length < 2) continue;
      if (!out.has(home)) out.set(home, []);
      out.get(home).push({
        link,
        lexicon,
        memberIdx: here.map((p) => p.wi).sort((a, b) => a - b),
        partial: here.length !== link.tokens.length,
      });
    }
  }
  return out;
}

// Everything a sentence's derivation (`deriveSentence`) reads beside the
// world, in a fixed order, as one list: two derivations whose lists hold
// the same values, member by member, derive the same sentence. Rows are
// compared as the very objects they are.
function sentenceInputs(s, words, mwes, ctx) {
  const out = [s];
  for (const { map } of ctx.sentSpanMaps) out.push(map.get(s.id));
  out.push(words.length);
  for (const w of words) {
    const t = w.token;
    out.push(t);
    for (const { map } of ctx.wordSpanMaps) out.push(map.get(t.id));
    pushLink(out, ctx.linkOf(t.id), ctx);
    const own = ctx.morphemesByWord.get(t.id);
    out.push(own ? own.length : 0);
    for (const m of own || []) {
      out.push(m);
      for (const { map } of ctx.morphSpanMaps) out.push(map.get(m.id));
      pushLink(out, ctx.linkOf(m.id), ctx);
    }
  }
  out.push(mwes.length);
  for (const e of mwes) {
    out.push(e.link, e.lexicon.vocab.id, e.lexicon.byId.get(e.link.vocabItem?.id));
    out.push(e.partial, e.memberIdx.length, ...e.memberIdx);
  }
  return out;
}

// A link as a token's derivation reads it: the link, its vocabulary, the
// entry it names and the type that entry goes by.
function pushLink(out, found, ctx) {
  if (!found) {
    out.push(null);
    return;
  }
  const id = found.link.vocabItem?.id;
  out.push(found.link, found.lexicon.vocab.id, found.lexicon.byId.get(id), ctx.entryTypes.get(id));
}

// One sentence's derived view, from its sentence token, its words and the
// MWEs drawn in it (`placeMwes`). Reads only what `sentenceInputs` lists.
function deriveSentence(s, words, mwes, ctx) {
  const { sliceBody, linkOf, entryTypes } = ctx;
  const annotationsFor = (id, layerMaps) => {
    const out = {};
    for (const { name, map } of layerMaps) out[name] = map.get(id) ?? null;
    return out;
  };
  const summaryOf = (id) => {
    const found = linkOf(id);
    return found ? linkSummary(found) : null;
  };
  const tokens = words.map(({ token: t, content }) => {
    const token = {
      id: t.id,
      text: t.text,
      begin: t.begin,
      end: t.end,
      content,
      metadata: t.metadata || {},
      annotations: annotationsFor(t.id, ctx.wordSpanMaps),
      orthographies: collectOrthographies(t, ctx.orthographies),
      vocabItem: summaryOf(t.id),
      morphemes: [],
    };
    token.morphemes = morphemesOfWord(token, ctx.morphemesByWord.get(t.id), ctx);
    return token;
  });
  const sentence = {
    id: s.id,
    text: s.text || '',
    begin: s.begin,
    end: s.end,
    sentenceToken: s,
    annotations: annotationsFor(s.id, ctx.sentSpanMaps),
    tokens,
    pieces: [],
  };
  attachMwes(sentence, mwes);
  // Pieces (tokens interleaved with the text no token covers) are COPIES of
  // the token objects, so they are made only now, once the tokens carry their
  // multi-word expression bracket pieces.
  sentence.pieces = computePieces(sentence, tokens, sliceBody);
  return sentence;

  function morphemesOfWord(word, own, { morphSpanMaps, hasMorphemes }) {
    if (own && own.length) {
      const arr = own.map((m) => {
        const vocabItem = summaryOf(m.id);
        return {
          id: m.id,
          text: m.text,
          begin: m.begin,
          end: m.end,
          precedence: m.precedence ?? null,
          content: sliceBody(m.begin, m.end),
          metadata: m.metadata || {},
          annotations: annotationsFor(m.id, morphSpanMaps),
          vocabItem,
          // Effective morph type: a linked lexicon entry's type (its own, else
          // its headword's), else the token's own metadata.morphType. A linked
          // morpheme stores no copy of its entry's type, so this is the one
          // place the two meet. Read THIS everywhere in the app: joiners,
          // exports, the popover's Type row, the stem chip.
          morphType: effectiveMorphType(m.metadata, vocabItem, entryTypes),
        };
      });
      // A morpheme storing no precedence comes after every one that stores
      // one, as the server orders a chain (begin, precedence nulls last, end,
      // id; R4-1-2), and reads as the next places after them, so the chain
      // numbers on and a write that renumbers it stores the order shown.
      const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const stored = arr.filter((m) => m.precedence != null);
      const none = arr.filter((m) => m.precedence == null).sort(byId);
      stored.sort((a, b) => a.precedence - b.precedence || byId(a, b));
      let next = stored.reduce((hi, m) => Math.max(hi, m.precedence), 0);
      for (const m of none) m.precedence = ++next;
      return [...stored, ...none];
    }
    if (!hasMorphemes) return [];
    // A word nobody has analyzed yet gets a morpheme anyway, synthesized here
    // rather than stored (see virtualMorpheme.js). It is the word: same
    // extent, same text, no annotation. Consumers of `token.morphemes`
    // therefore see one morpheme per word whether or not anyone has segmented
    // it, and the first write on it stores it. An ignored token is no word
    // here (above), so it gets none.
    return [
      {
        id: virtualMorphemeId(word.id),
        virtual: true,
        text: word.text,
        begin: word.begin,
        end: word.end,
        precedence: 1,
        content: word.content,
        metadata: {},
        annotations: annotationsFor(null, morphSpanMaps),
        // Nothing is linked to it and it has no metadata, so its morph type
        // is null by construction rather than by lookup: there is no entry
        // to ask.
        vocabItem: null,
        morphType: null,
      },
    ];
  }
}

// `sentence.mwes` lists the MWEs drawn in it (`placeMwes`) with their lane
// and member columns, `sentence.mweLanes` says how many bracket lines the
// sentence's word band needs, and every word token carries `mwePieces[lane]`:
// the piece of bracket its column draws on that lane, or null. Mutates the
// sentence being derived.
function attachMwes(sentence, placed) {
  sentence.mwes = [];
  sentence.mweLanes = 0;
  sentence.tokens.forEach((t) => {
    t.mwePieces = [];
  });
  if (!placed.length) return;
  const mwes = placed.map(({ link, lexicon, memberIdx, partial }) => ({
    linkId: link.id,
    vocabId: lexicon.vocab.id,
    vocabName: lexicon.vocab.name,
    item: linkedItem(lexicon.byId, link),
    tokenIds: [...link.tokens],
    metadata: link.metadata || {},
    prov: provState(link.metadata || {}),
    provOrigin: provOrigin(link.metadata || {}),
    memberIdx,
    memberTokenIds: memberIdx.map((i) => sentence.tokens[i].id),
    first: memberIdx[0],
    last: memberIdx[memberIdx.length - 1],
    partial,
  }));
  const lanes = assignLanes(mwes.map((e) => ({ first: e.first, last: e.last })));
  mwes.forEach((e, i) => {
    e.lane = lanes[i];
  });
  mwes.sort((a, b) => a.lane - b.lane || a.first - b.first);
  const laneCount = Math.max(...lanes) + 1;
  sentence.mwes = mwes;
  sentence.mweLanes = laneCount;
  sentence.tokens.forEach((t) => {
    t.mwePieces = new Array(laneCount).fill(null);
  });
  for (const e of mwes) {
    const pieces = bracketPieces(sentence.tokens.length, e.memberIdx);
    pieces.forEach((piece, i) => {
      if (piece) sentence.tokens[i].mwePieces[e.lane] = { piece, mwe: e };
    });
  }
}

/**
 * The morph type a linked entry gives a token: the entry's own, else its
 * headword's (`morphTypeOf`), read through `entryTypes` (item id -> type)
 * when the caller has built that map over the lexicon. Null when the entry
 * and everything above it are untyped.
 */
const linkedEntryType = (vocabItem, entryTypes = null) => {
  const resolved = entryTypes?.get(vocabItem?.id);
  const fromItem = resolved ?? vocabItem?.metadata?.morphType;
  return typeof fromItem === 'string' && fromItem !== '' ? fromItem : null;
};

/** A morpheme's effective type: the linked entry's, else the token's own. */
const effectiveMorphType = (tokenMetadata, vocabItem, entryTypes = null) =>
  morphemeMorphType(tokenMetadata, linkedEntryType(vocabItem, entryTypes));

/**
 * item id -> the morph type it goes by, over every vocabulary: its own, else
 * its headword's. A sense made by hand carries none of its own.
 */
const collectEntryMorphTypes = (lexicons) => {
  const maps = lexicons.map((lexicon) => lexicon.types);
  if (maps.length === 1) return maps[0];
  // An entry is in one vocabulary, so the one that knows its id answers.
  return { get: (id) => maps.find((m) => m.has(id))?.get(id) };
};

function collectOrthographies(token, configs) {
  const out = {};
  configs.forEach((c) => {
    const key = orthographyKey(c.name);
    out[c.name] = token.metadata?.[key] || '';
  });
  return out;
}

function computePieces(sentence, tokens, sliceBody) {
  const pieces = [];
  const sorted = [...tokens].sort((a, b) => a.begin - b.begin);
  let lastEnd = sentence.begin;
  for (const t of sorted) {
    if (t.begin > lastEnd) {
      pieces.push({
        type: 'gap',
        content: sliceBody(lastEnd, t.begin),
        isToken: false,
        begin: lastEnd,
        end: t.begin,
      });
    }
    pieces.push({ type: 'token', ...t, isToken: true });
    lastEnd = t.end;
  }
  if (lastEnd < sentence.end) {
    pieces.push({
      type: 'gap',
      content: sliceBody(lastEnd, sentence.end),
      isToken: false,
      begin: lastEnd,
      end: sentence.end,
    });
  }
  return pieces;
}

function makeBinarySearchSentenceLookup(sortedSentences) {
  return function findSentenceForToken(token) {
    if (!token || typeof token.begin !== 'number' || typeof token.end !== 'number') return null;
    let lo = 0,
      hi = sortedSentences.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = sortedSentences[mid];
      if (token.begin >= s.begin && token.end <= s.end) return s;
      if (token.begin < s.begin) hi = mid - 1;
      else lo = mid + 1;
    }
    return null;
  };
}
