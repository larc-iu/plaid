// The one reading of a UMR document's layers: from the raw document's tokens,
// spans and relations to per-sentence graphs, and from those graphs to the
// sentence objects the .umr serializer takes. What the canvas draws and what
// the exporter writes come from here, so they cannot disagree.
//
// Storage (see docs/umr/DESIGN.md):
//   node   = a span in the concept layer, value = concept, tokens = the anchor
//            pieces in the UMR node layer (the whole sentence when the node is
//            aligned to no word), metadata.umr = { var, attrs: [{ rel, value,
//            order }], constant?, root?, sentence? } where `root` marks the
//            sentence's root and `sentence` is its sentence token's id. A node
//            RECORDS a sentence exactly when it is aligned to no word: the
//            record is what says so, and the anchor is only where the node
//            stands (see umrReconcile.js)
//   edge   = a relation in the relation layer, value = role,
//            metadata.umr = { order }
//   triple = a relation in the document-graph layer, value = the relation,
//            metadata.umr = { group } where `group` is temporal, modal or
//            coref. A triple between two constants belongs to no sentence by
//            itself: the records of the sentences whose blocks write it list
//            it (`triples` below), and every writer puts it there as it makes
//            it
//   hold   = a token in the UMR node layer under an aligned node beside its
//            word pieces, metadata.umr = { hold: true }, from where the node's
//            first piece begins to the end of its sentence (`holdFor`). It is
//            what keeps the node when another app deletes its words' text:
//            core deletes a token whose whole text goes and a span left with
//            no token, so the node, its edges and its document-level
//            relations went with the word (H17-UMR-1). Kept by its hold, the
//            node is read as standing over it, aligned to no word, and
//            reconcile makes it an ordinary unaligned node (ruling
//            umr-igt-deleted-word). Every reader leaves holds out of
//            `pieces` while the node has a piece of its own, and every
//            delete of a node takes them (`tokenIds`). It begins where the
//            node's words do, not at the sentence's start, because core
//            places a span at its first token for the same-sentence rule
//            (a relation across two sentences of a split is deleted)
//   record = a token in the UMR node layer that carries metadata.umr (an
//            anchor carries none, a hold only `hold`) = { snt?, text?,
//            textWords?, ilg?, meta?, rawGraph?, rawAlignment?, held?, triples? }: what a
//            sentence's file block said beyond its graph. `text` is read
//            while the sentence's words are still `textWords`, the ones it
//            was imported with, and the body after that. The raw pair holds
//            a graph the parser could not read, kept as text so nothing is
//            lost, `held` the document-level relations this sentence's block
//            wrote that name
//            a node of such a graph, by name: [{ source, rel, target, group
//            }], made real when the graph is mended, and `triples` the ids of
//            the triples between two constants the block writes. A record
//            belongs to the sentence its token begins in. Its token stands
//            over the text of its sentence and is no sentence token, so
//            another app joining two sentences (which deletes the second
//            sentence token) leaves both records standing over their own
//            halves, and a split back where they were gives each its own
//            sentence again
//
// By its real path rather than through `@ui`: the node suite has no alias.
import { cpSlicer } from '@larc-iu/plaid-client';
import { UMR_NAMESPACE } from '../utils/umrLayerUtils.js';
import { nfc, treeEdges, serializePenman } from './format/penman.js';
import { perWordStored } from './ilg.js';
import { CYCLE_ROLES, DOC_CONSTANTS } from './format/inventory.js';
import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { linkedEntries, readMorpheme } from '../../../plaid-ui/src/domain/interlinear.js';

const umrMeta = (entity) => entity?.metadata?.[UMR_NAMESPACE] || {};

// Half-open containment of a zero-width or positive-width piece in a range.
const beginsIn = (piece, range) => piece.begin >= range.begin && piece.begin < range.end;

// Positive overlap between two ranges.
const overlaps = (a, b) => a.begin < b.end && b.begin < a.end;

const byBegin = (a, b) => a.begin - b.begin || a.end - b.end;

/**
 * The words a node's anchor `pieces` stand on: the ids of the `words` that
 * overlap a piece, in text order, each once. What an aligned node reads as
 * its words, and what every writer records on it as `words` (umrReconcile.js
 * planWordSplits). `words_under` in plaid_client.workflows.umr is its twin,
 * for the Python writers, held to it by plaid-agent's
 * test_umr_words_mirror.py.
 */
export function wordsUnder(pieces, words) {
  const own = pieces.filter((p) => !isHoldToken(p));
  return [...words]
    .sort(byBegin)
    .filter((w) => own.some((p) => overlaps(p, w)))
    .map((w) => w.id);
}

/** Whether a token of the UMR node layer is an aligned node's hold (see the top). */
export const isHoldToken = (token) => token?.metadata?.[UMR_NAMESPACE]?.hold === true;

/**
 * The hold of a node standing on `pieces` of `sentence`, the words it is
 * aligned to or the text a node made unaligned keeps: from where the first
 * piece begins to the sentence's end. Null when no piece covers any text. A
 * node that stands over its whole sentence needs none and is given none.
 */
export function holdFor(pieces, sentence) {
  const text = pieces.filter((p) => p.end > p.begin && !isHoldToken(p));
  if (!text.length) return null;
  return {
    begin: Math.min(...text.map((p) => p.begin)),
    end: sentence.end,
    metadata: { [UMR_NAMESPACE]: { hold: true } },
  };
}

/** Whether a token of the UMR node layer is a sentence's record, not an anchor. */
export const isRecordToken = (token) => {
  const meta = token?.metadata?.[UMR_NAMESPACE];
  return !!meta && typeof meta === 'object' && meta.hold !== true;
};

/**
 * A sentence's words as the import records them beside the file's own text
 * of it (`textWords`). In NFC, as core stores a text.
 */
export const wordsLine = (words) => nfc(words.join(' '));

// What a record says of the sentence it describes (the file's number, its
// text where that is not the words, its gloss lines, its other metadata
// lines, a graph kept as text and the relations held on it), as the sentence
// object's fields. `recordToken` is the record's token, null for a sentence
// that records nothing (one made in Plaid). `text` stands only while the
// sentence's words are the ones it was imported with (`textWords`), and is
// read from the body otherwise, once they are known (buildDocumentGraph).
function recordFields(holder) {
  const meta = umrMeta(holder);
  return {
    recordToken: holder ? holder.id : null,
    text: meta.text || null,
    textWords: meta.textWords ?? null,
    // What an import stored, and (once the words are known) the lines the
    // mapping resolves them and the layers into (`ilg`).
    storedIlg: meta.ilg || [],
    meta: meta.meta || [],
    snt: meta.snt ?? null,
    // Written by an import whose file numbers its sentences otherwise than
    // 1, 2, 3 (`fileNumbersItsSentences`), on every record it makes.
    fileNumbered: meta.numbering === 'file',
    rawGraph: meta.rawGraph || null,
    rawAlignment: meta.rawAlignment || null,
    held: Array.isArray(meta.held) ? meta.held : [],
  };
}

// `s<number><rest>`: a variable's sentence number, then a letter and
// whatever follows.
export const NUMBERED_VARIABLE = /^s([0-9]+)(\p{L}.*)$/u;

/**
 * The one sentence number the variables of a sentence's nodes carry, or null
 * when they carry none or disagree. A variable names the sentence it was made
 * in, so after another app adds or removes a sentence before it, this is the
 * number the sentence had, until reconcile renumbers it.
 */
function variableNumber(sentence) {
  let number = null;
  for (const node of sentence.nodes) {
    const m = NUMBERED_VARIABLE.exec(node.var || '');
    if (!m) continue;
    if (number !== null && Number(m[1]) !== number) return null;
    number = Number(m[1]);
  }
  return number;
}

/**
 * Whether a parsed .umr file numbers its sentences otherwise than 1, 2, 3 in
 * order: an excerpt starting at snt5, a released file with a gap, this app's
 * export of a document numbered by its file that holds a sentence typed in
 * before its first (snt1, snt5, snt6), or a file whose variables name another
 * number than their sentence's place (s24u in the 23rd sentence). The import
 * marks every record of such a file, so the document goes by those numbers
 * whatever stands first, and opening it renames none of its variables.
 */
export function fileNumbersItsSentences(parsedSentences) {
  return (parsedSentences || []).some(
    (ps, i) =>
      (ps.snt != null && String(ps.snt) !== String(i + 1)) ||
      [...(ps.graph?.nodes?.keys() ?? [])].some((v) => {
        const m = NUMBERED_VARIABLE.exec(v);
        return m && Number(m[1]) !== i + 1;
      }),
  );
}

/**
 * Whether the document goes by the sentence numbers its file stored rather
 * than by position: its import marked its records so
 * (`fileNumbersItsSentences`), as it marks a released excerpt starting at
 * snt5. Its variables are left as the file named them (umrReconcile.js
 * `planRenumber`) and its export writes the stored numbers. Every other
 * document is numbered by position, a stored number included, once IGT has
 * added or removed a sentence, its first included (H3-9-1: a first stored
 * number other than 1 no longer counts, since an in-order file whose first
 * sentence IGT deleted has one).
 */
export function numberedByFile(sentences) {
  return (sentences || []).some((s) => s.fileNumbered);
}

// A record can stand over new text typed in before its sentence, when an
// edit grew it over that text with the sentence and a split then left the
// record on the left half, the new text, while its words and its graph are
// in the right half, which records nothing. (Core moves a record along with
// text typed in before it, so this is rare.) The record goes with the graph it
// describes: a sentence that records something and has no nodes, followed
// (past any sentences that record nothing and have no nodes either, several
// typed in at once) by one that records nothing and whose nodes' variables
// carry the first one's number. Reconcile then moves the record there for
// good.
//
// The number must say so without doubt, since a sentence the file left with
// no graph (or one whose graph was deleted) followed by one added in IGT and
// annotated has the same shape. So the variables must not carry the added
// sentence's own position, which is how a new node is named, and the number
// must be the one the record's own sentence went by: its stored `snt` in a
// document numbered by its file, and in any other both its position and its
// stored `snt`, which an insertion before it since the import would part.
function recordsFollowTheirGraphs(sentences, tokensById) {
  const byFile = numberedByFile(sentences);
  sentences.forEach((s, i) => {
    if (!s.recordToken || s.nodes.length) return;
    let j = i + 1;
    while (j < sentences.length && !sentences[j].recordToken && !sentences[j].nodes.length) j++;
    const to = sentences[j];
    if (!to || to.recordToken || !to.nodes.length) return;
    const number = variableNumber(to);
    if (number === null || number === to.index) return;
    const stored = String(number) === String(s.snt);
    if (!(byFile ? stored : stored && number === s.index)) return;
    Object.assign(to, recordFields(tokensById.get(s.recordToken)));
    const [next = null, ...rest] = s.otherRecords;
    Object.assign(s, recordFields(next && tokensById.get(next)));
    s.otherRecords = rest;
  });
}

// The helpers below keep what they read in the keeper they are handed
// (`graphKeeper`), per object of the raw document: a raw document's rows and
// lists are the same objects across versions while they read the same
// (plaid-ui rawCopy.js), so an edit that leaves the words alone, say, sorts
// no word again. The objects must not change once read.
const once = (map, key, make) => {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
};

// A token list sorted in text order.
const sortedTokens = (kept, list) =>
  list ? once(kept.sorted, list, () => [...list].sort(byBegin)) : [];

// A list's rows by id.
const rowsById = (kept, list) =>
  once(kept.byId, list, () => new Map(list.map((row) => [row.id, row])));

// The record tokens of the node layer, in text order and then by id, so
// every reader takes the same one as a joined sentence's own however the
// tokens are listed (graph.py does the same).
const recordTokensOf = (kept, list) =>
  once(kept.records, list, () =>
    list
      .filter(isRecordToken)
      .sort((a, b) => byBegin(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );

// The entry each morpheme's own link names, for the type it goes by.
const entriesOf = (kept, vocabs) =>
  vocabs ? once(kept.entries, vocabs, () => linkedEntries(vocabs)) : new Map();

// The body as code points, sliced: `cpSlicer` spreads the whole body, so the
// last body's slicer is kept while the body is the same.
function slicerOf(kept, body) {
  if (kept.slicer?.body !== body) kept.slicer = { body, slice: cpSlicer(body) };
  return kept.slicer.slice;
}

// Where in `sentences` (sorted in text order) a piece begins: the index of
// the first sentence whose range holds its begin, as `find` over the list
// answers it, or -1. A binary search over the running largest end finds the
// first sentence that can hold it, and the ranges from there are tried in
// turn (one, unless sentences overlap).
function sentenceFinder(sentences) {
  const reach = [];
  sentences.forEach((s, i) => reach.push(Math.max(i ? reach[i - 1] : -Infinity, s.end)));
  return (piece) => {
    let lo = 0;
    let hi = sentences.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (reach[mid] > piece.begin) hi = mid;
      else lo = mid + 1;
    }
    for (let i = lo; i < sentences.length && sentences[i].begin <= piece.begin; i++) {
      if (beginsIn(piece, sentences[i])) return i;
    }
    return -1;
  };
}

// What a span says of its node apart from where it stands and what it is
// joined to: its metadata, name and kind, and its tokens, as token objects in
// text order: its anchor pieces (`pieces`), its holds apart (`holdIds`), and
// the ids of all of them, which is what deleting the node deletes
// (`tokenIds`). A node its holds alone keep, its words' text deleted, stands
// over them. One object per span while it names the same token objects (as
// it does while the layer's list of tokens is the one it was read from),
// which is how buildDocumentGraph tells a node an edit left alone.
function spanReading(kept, span, tokens, tokensById) {
  const hit = kept.readings.get(span);
  if (hit?.tokens === tokens) return hit.read;
  const named = (span.tokens || []).map((id) => tokensById.get(id));
  if (hit && sameList(hit.named, named)) {
    hit.tokens = tokens;
    return hit.read;
  }
  const meta = umrMeta(span);
  const all = named.filter(Boolean).sort(byBegin);
  const own = all.filter((t) => !isHoldToken(t));
  const read = {
    span,
    meta,
    var: meta.var || null,
    constant: meta.constant === true,
    pieces: own.length ? own : all,
    holdIds: own.length ? all.filter(isHoldToken).map((t) => t.id) : [],
    tokenIds: all.map((t) => t.id),
  };
  kept.readings.set(span, { tokens, named, read });
  return read;
}

// Where a span's node stands, read from its pieces, the words and the
// sentences: whether a word is under it (`aligned`, see buildDocumentGraph)
// and the sentence its first piece begins in. Kept per reading of the span
// while the lists of words and of sentences are the ones it was read in.
function placeOf(kept, read, words, sentences, find, overWord) {
  const hit = kept.places.get(read);
  if (hit?.words === words && hit.sentences === sentences) return hit;
  const place = {
    words,
    sentences,
    aligned:
      !read.meta.sentence &&
      read.pieces.some((p) => !isHoldToken(p) && p.end > p.begin && overWord(p)),
    standing: read.pieces.length ? find(read.pieces[0]) : -1,
  };
  kept.places.set(read, place);
  return place;
}

// The tokens of a sorted list by the sentence (of a sorted list) each begins
// in, made once per pair of lists.
function tokensBySentence(kept, tokens, sentences, find) {
  const hit = kept.buckets.get(tokens);
  if (hit?.sentences === sentences) return hit.lists;
  const lists = sentences.map(() => []);
  tokens.forEach((token) => {
    const i = find(token);
    if (i >= 0) lists[i].push(token);
  });
  kept.buckets.set(tokens, { sentences, lists });
  return lists;
}

// An edge and a triple are read from their relation alone, so each is made
// once per relation object, and the two ends of an edge, whichever sentences
// they are in, hold the same edge.
const edgeOf = (kept, rel) =>
  once(kept.edges, rel, () => ({
    id: rel.id,
    source: rel.source,
    target: rel.target,
    role: rel.value ?? '',
    order: umrMeta(rel).order ?? 0,
    metadata: rel.metadata || null,
  }));
const tripleOf = (kept, rel) =>
  once(kept.triples, rel, () => {
    const meta = umrMeta(rel);
    return {
      id: rel.id,
      source: rel.source,
      target: rel.target,
      rel: rel.value ?? '',
      group: meta.group || groupOf(rel.value ?? ''),
      metadata: rel.metadata || null,
    };
  });

/** Whether two lists hold the same values, each `Object.is` the other's. */
const sameList = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

// What `buildDocumentGraph` keeps between two calls, and what the readers of
// the graphs it builds keep per sentence object (see `graphKeeper`).
const KEEPER = Symbol('graphKeeper');

/**
 * A keeper for `buildDocumentGraph`'s `keep`: what it read each sentence
 * from last time, what it read of the raw document's lists and rows (sorted,
 * by id, by sentence, each span's reading and place, each relation's edge or
 * triple), and per sentence object what the export's readers made of it
 * (`toUmrSentences`, `writtenIds`). One per document that is read again after
 * every edit.
 */
export const graphKeeper = () => ({
  last: null,
  slicer: null,
  sorted: new WeakMap(),
  byId: new WeakMap(),
  records: new WeakMap(),
  entries: new WeakMap(),
  readings: new WeakMap(),
  places: new WeakMap(),
  buckets: new WeakMap(),
  edges: new WeakMap(),
  triples: new WeakMap(),
  written: new WeakMap(),
  umr: new WeakMap(),
});

/**
 * Every sentence of the document with its words, gloss lines, nodes, edges
 * and document-level triples. Pure: takes the layer info of a raw document.
 *
 * `entryTypes` is the morph type each lexicon entry goes by (the lexicon's
 * `entryTypes`, vocabLexicon.js): a morpheme linked to an entry that goes by
 * one is drawn with it, and stores no copy of it. Without it a morpheme is
 * drawn with its own type.
 *
 * `keep`, a `graphKeeper()`, makes it work out again only what an edit
 * changed. A sentence whose inputs are, one by one, the very values they were
 * when the keeper last saw it (`sentenceInputs`: its tokens, records, spans,
 * relations, the numbers it goes by, and what it shows of the nodes its
 * relations reach in other sentences) is the object it was then, nodes and
 * all, so a screen that memoizes per sentence skips it. A raw document's rows
 * stay the same objects across versions while they read the same (plaid-ui
 * rawCopy.js), so after an edit only the sentences it touched are read again.
 * What every sentence reads alike (the text, the lexicon's types, and what
 * `ilg` reads, which `ilgKey` lists, see `ilgInputs`) changing reads them all
 * again. With `ilg` and no `ilgKey`, nothing is kept.
 *
 * @param {object} layerInfo from getUmrLayerInfo(raw)
 * @returns {{ sentences: Array, constants: Array, nodesById: Map }}
 */
export function buildDocumentGraph(
  layerInfo,
  { ilg = null, ilgKey = null, entryTypes = null, keep = null } = {},
) {
  // Without a keeper of its own, one for this build alone.
  const cache = keep ?? graphKeeper();
  const body = layerInfo.textLayer?.text?.body ?? '';
  // One code-point view of the body for every slice below: `cpSlice` spread
  // the whole body once per word, which on a 320-sentence document was about
  // 120 ms of every rebuild, and grew with words times body length.
  const slice = slicerOf(cache, body);
  const sentenceTokens = sortedTokens(cache, layerInfo.sentenceTokenLayer?.tokens);
  const wordTokens = sortedTokens(cache, layerInfo.wordTokenLayer?.tokens);
  const morphemeTokens = sortedTokens(cache, layerInfo.morphemeTokenLayer?.tokens);
  const nodeTokens = layerInfo.nodeTokenLayer?.tokens || [];
  const nodeTokensById = rowsById(cache, nodeTokens);
  const spans = layerInfo.conceptLayer?.spans || [];
  const relations = layerInfo.relationLayer?.relations || [];
  const docRelations = layerInfo.documentGraphLayer?.relations || [];
  const vocabs = layerInfo.morphemeTokenLayer?.vocabs || null;

  // Sentences, each as far as it can be read before its words and nodes are
  // made: what its record says, and the raw tokens and relations that are its
  // own. A token belongs to the sentence its begin falls in.
  const sentences = sentenceTokens.map((token, i) => ({
    index: i + 1,
    tokenId: token.id,
    begin: token.begin,
    end: token.end,
    ...recordFields(null),
    // The records after the first that stand in this sentence: a sentence
    // joined to the one before it in another app holds both records until
    // it is split again. The first is the sentence's own (`recordToken`).
    otherRecords: [],
    words: [],
    morphemes: [],
    ilg: [],
    nodes: [],
    edges: [],
    triples: [],
  }));
  const find = sentenceFinder(sentenceTokens);
  const sentenceOf = (piece) => sentences[find(piece)];
  const byTokenId = new Map(sentences.map((s) => [s.tokenId, s]));
  const recordTokens = recordTokensOf(cache, nodeTokens);
  const recordsById = rowsById(cache, recordTokens);
  recordTokens.forEach((token) => {
    const s = sentenceOf(token);
    if (!s) return;
    if (s.recordToken) s.otherRecords.push(token.id);
    else Object.assign(s, recordFields(token));
  });
  const wordsIn = tokensBySentence(cache, wordTokens, sentenceTokens, find);
  const morphemesIn = tokensBySentence(cache, morphemeTokens, sentenceTokens, find);
  // Whether a word of the text overlaps the piece.
  const overWord = (piece) => {
    const i = find(piece);
    return i >= 0 && wordsIn[i].some((w) => overlaps(piece, w));
  };

  // Nodes, as far as they can be read before the sentences are made: what
  // the span says and where it stands. A constant belongs to no sentence.
  const parts = new Map();
  spans.forEach((span) => {
    const read = spanReading(cache, span, nodeTokens, nodeTokensById);
    const place = placeOf(cache, read, wordTokens, sentenceTokens, find, overWord);
    const part = {
      id: span.id,
      read,
      var: read.var,
      constant: read.constant,
      pieces: read.pieces,
      // Aligned to words: no sentence record, and a word under the anchor.
      // Reading the anchor's width alone was only true while an unaligned
      // node stood on a point of text, which a deletion across that point
      // took away with the node on it. And a word deleted in another app
      // leaves the anchor over its text with no word there: such a node was
      // drawn aligned while the export wrote `0-0`. Reconcile makes it an
      // ordinary unaligned node (umrReconcile.js), and a view that does not
      // reconcile (a past state, a reader) reads it as one already.
      // A node only its hold keeps is aligned to nothing.
      aligned: place.aligned,
      sentence: null,
      chain: null,
      // The node made from it, once its sentence is made.
      node: null,
    };
    parts.set(span.id, part);
    if (part.constant) return;
    // An unaligned node belongs to the sentence it records, while that
    // sentence is alive: another app's edit at a sentence's start moves its
    // anchor into the sentence before, and reading position alone drew it,
    // and wrote it to the file, under that one. Reconcile brings the anchor
    // back; the canvas, the export and the Export tab agree before it runs.
    //
    // Unless the anchor begins in a LATER sentence. IGT splits a sentence
    // keeping its token on the left, so a sentence typed in before the first
    // one and split off takes the first one's token, and with it the record
    // of every unaligned node there, while their anchors and their trees are
    // in the right half. Nothing else puts a recorded sentence before where
    // the anchor begins.
    const recorded = part.aligned ? null : byTokenId.get(read.meta.sentence);
    const standing = place.standing >= 0 ? sentences[place.standing] : null;
    const s = recorded && !(standing && standing.index > recorded.index) ? recorded : standing;
    if (s) {
      part.sentence = s.index;
      s.nodes.push(part);
    }
  });

  readApart(parts);
  recordsFollowTheirGraphs(sentences, recordsById);
  // Every record with the sentence it is read with, for reconcile.
  const records = sentences.flatMap((s) =>
    [s.recordToken, ...s.otherRecords].filter(Boolean).map((id, k) => {
      const token = recordsById.get(id);
      return {
        id,
        sentence: s.index,
        own: k === 0,
        begin: token.begin,
        end: token.end,
        record: umrMeta(token),
      };
    }),
  );
  // The triples between two constants each sentence's records list.
  const listedIn = new Map();
  records.forEach(({ sentence, record }) =>
    (Array.isArray(record.triples) ? record.triples : []).forEach((id) => {
      if (!listedIn.has(id)) listedIn.set(id, new Set());
      listedIn.get(id).add(sentence);
    }),
  );

  // Edges, attached to the head's sentence. Each sentence also lists, in the
  // relations' order, the edges into its nodes and the triples at them, and a
  // node in no sentence (a constant) its own: what each node's edges and
  // triples are read from once its sentence is made.
  const edgesIn = sentences.map(() => []);
  const triplesAt = sentences.map(() => []);
  const loose = new Map();
  const looseOf = (part) => {
    if (!loose.has(part.id)) loose.set(part.id, { out: [], in: [], docOut: [], docIn: [] });
    return loose.get(part.id);
  };
  relations.forEach((rel) => {
    const source = parts.get(rel.source);
    const target = parts.get(rel.target);
    if (!source || !target) return;
    const edge = edgeOf(cache, rel);
    if (source.sentence != null) sentences[source.sentence - 1].edges.push(edge);
    else looseOf(source).out.push(edge);
    if (target.sentence != null) edgesIn[target.sentence - 1].push(edge);
    else looseOf(target).in.push(edge);
  });

  // Document-level triples, attached to the LATER of the two sentences
  // involved: the one whose block the file writes them in. A triple between
  // two constants belongs to the sentences whose records list it.
  docRelations.forEach((rel) => {
    const source = parts.get(rel.source);
    const target = parts.get(rel.target);
    if (!source || !target) return;
    const triple = tripleOf(cache, rel);
    if (source.sentence != null) triplesAt[source.sentence - 1].push(triple);
    else looseOf(source).docOut.push(triple);
    if (target.sentence == null) looseOf(target).docIn.push(triple);
    else if (target.sentence !== source.sentence) triplesAt[target.sentence - 1].push(triple);
    const later = Math.max(source.sentence ?? 0, target.sentence ?? 0);
    if (later > 0) {
      sentences[later - 1].triples.push(triple);
    } else if (source.constant && target.constant) {
      [...(listedIn.get(rel.id) || [])]
        .sort((a, b) => a - b)
        .forEach((n) => sentences[n - 1].triples.push(triple));
    }
  });

  const chains = corefChains(docRelations, parts);

  // The number each sentence goes by (fileNumbers), digits only, since a
  // variable carries it.
  const numbers = fileNumbers(sentences);
  const numberOf = (s) => {
    const n = numbers.get(s);
    return /^[0-9]+$/.test(String(n)) ? Number(n) : s.index;
  };

  // Each sentence is the one read last time while its inputs are, else it
  // is made now.
  const shared =
    ilg && !ilgKey ? null : [body, entryTypes, vocabs, ilg ? 'ilg' : 'stored', ...(ilgKey || [])];
  const last =
    shared && keep?.last?.shared && sameList(keep.last.shared, shared) ? keep.last : null;
  const read = new Map();
  const kept = [];
  const entryOf = entriesOf(cache, vocabs);
  const built = sentences.map((s, i) => {
    const number = numberOf(s);
    const inputs = sentenceInputs(s, number, {
      token: sentenceTokens[i],
      words: wordsIn[i],
      morphemes: morphemesIn[i],
      edgesIn: edgesIn[i],
      triplesAt: triplesAt[i],
      recordsById,
      parts,
      chains,
    });
    const before = last?.sentences.get(s.tokenId);
    const sentence = before && sameList(before.inputs, inputs) ? before.sentence : null;
    read.set(s.tokenId, { inputs, sentence: sentence ?? s });
    if (sentence) {
      kept[i] = true;
      return sentence;
    }
    // Words and morphemes, numbered within the sentence.
    s.words = wordsIn[i].map((token, k) => ({
      id: token.id,
      index: k + 1,
      begin: token.begin,
      end: token.end,
      text: slice(token.begin, token.end),
      metadata: token.metadata || null,
    }));
    if (s.text === null || s.textWords !== wordsLine(s.words.map((w) => w.text))) {
      s.text = slice(s.begin, s.end).replace(/\n+$/, '');
    }
    // A morpheme token covers the WHOLE of its word, by the shared token
    // hierarchy: the segmentation lives in `metadata.form` and the extent
    // says only which word the morpheme belongs to. Reading the baseline
    // between its offsets therefore gave every morpheme of a word the same
    // text, the word itself, once per morpheme, on the canvas and in an
    // exported file alike.
    //
    // An empty form is IGT's "emptied by hand" and is left empty rather than
    // falling back to the word: the gloss line writes it as `_`, which is
    // what a morpheme with no form is.
    s.morphemes = morphemesIn[i].map((token) =>
      // The morph type an entry goes by when the morpheme names none.
      readMorpheme(token, slice, entryTypes?.get(entryOf.get(token.id)) ?? null),
    );
    const own = new Map(s.nodes.map((part) => [part.id, (part.node = nodeOf(part))]));
    s.edges.forEach((e) => own.get(e.source).out.push(e));
    edgesIn[i].forEach((e) => own.get(e.target).in.push(e));
    triplesAt[i].forEach((t) => {
      own.get(t.source)?.docOut.push(t);
      own.get(t.target)?.docIn.push(t);
    });
    s.nodes = [...own.values()];
    // Anchors as 1-based word indices, per piece. A node aligned to no word
    // covers its whole sentence, which is where it stands and not what it is
    // about: it aligns to nothing and lights up no word.
    s.nodes.forEach((node) => {
      node.alignment = node.aligned ? alignmentOf(node, s.words) : [];
      node.wordIds = node.aligned ? wordsUnder(node.pieces, s.words) : [];
    });
    s.nodes.sort(nodeOrder);
    s.edges.sort((a, b) => a.order - b.order);
    // The roots read the edges and sentence of a node in another sentence,
    // which its part holds as its node does.
    s.roots = rootsOf(s, { get: (id) => own.get(id) ?? parts.get(id) });
    s.ilg = ilg ? ilg(s, layerInfo) : storedLines(s);
    s.number = number;
    return s;
  });

  // Every node, in the order of the spans: a kept sentence's as the graph
  // before held it, a sentence's made now as made, the rest (constants, and
  // nodes standing in no sentence) made with their edges and triples.
  const nodesById = new Map();
  const constants = [];
  parts.forEach((part, id) => {
    let node = part.node;
    if (!node && part.sentence != null && kept[part.sentence - 1]) node = last.nodesById.get(id);
    if (!node) node = Object.assign(nodeOf(part), loose.get(id));
    nodesById.set(id, node);
    if (node.constant) constants.push(node);
  });
  if (keep) keep.last = { shared, sentences: read, nodesById };

  const graph = {
    sentences: built,
    constants,
    nodesById,
    chains,
    records,
  };
  if (keep) Object.defineProperty(graph, KEEPER, { value: keep });
  return graph;
}

// A node as the graph holds it, from what was read of its span, with no
// edges or triples yet.
const nodeOf = (part) => {
  const { meta, span } = part.read;
  return {
    id: part.id,
    var: part.var,
    // The name stored, which `var` differs from only for a node read apart
    // from another of its sentence under the same name (`readApart`).
    storedVar: part.read.var,
    concept: span.value ?? '',
    attrs: [...(meta.attrs || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    constant: part.constant,
    root: meta.root === true,
    pieces: part.pieces,
    holdIds: part.read.holdIds,
    tokenIds: part.read.tokenIds,
    aligned: part.aligned,
    metadata: span.metadata || null,
    sentence: part.sentence,
    chain: part.chain,
    out: [],
    in: [],
    docOut: [],
    docIn: [],
  };
};

/**
 * Everything a sentence object is read from, as one flat list compared value
 * by value with `Object.is`, raw rows by identity: the sentence's token, the
 * number it goes by, its records, its words and morphemes; for each of its
 * nodes what was read of its span (`spanReading`, one object while the span
 * and its tokens are), the name it is read under, its alignment and its
 * chain; the edges and triples at its nodes and the triples its block
 * writes, each in the relations' order; what it shows of every node in
 * another sentence a relation of its reaches (the name, concept, sentence
 * and chain a tag or a line reads); and the size of each chain its nodes are
 * in. Each list is preceded by its length, so two different sentences cannot
 * flatten to the same list.
 */
function sentenceInputs(s, number, { token, words, morphemes, edgesIn, triplesAt, ...rest }) {
  const { recordsById, parts, chains } = rest;
  const out = [s.index, number, token, s.recordToken && recordsById.get(s.recordToken)];
  const list = (xs) => {
    out.push(xs.length);
    xs.forEach((x) => out.push(x));
  };
  list(s.otherRecords.map((id) => recordsById.get(id)));
  list(words);
  list(morphemes);
  out.push(s.nodes.length);
  s.nodes.forEach((p) => out.push(p.read, p.var, p.aligned, p.chain));
  list(s.edges);
  list(edgesIn);
  list(triplesAt);
  list(s.triples);
  const shown = [];
  const seen = new Set();
  const note = (id) => {
    const p = parts.get(id);
    if (p.sentence === s.index || seen.has(id)) return;
    seen.add(id);
    shown.push(id, p.var, p.read.span.value ?? '', p.sentence, p.constant, p.chain);
  };
  s.edges.forEach((e) => note(e.target));
  edgesIn.forEach((e) => note(e.source));
  const ends = (t) => {
    note(t.source);
    note(t.target);
  };
  triplesAt.forEach(ends);
  s.triples.forEach(ends);
  list(shown);
  s.nodes.forEach((p) => out.push(p.chain == null ? null : chains[p.chain]?.nodes.length));
  return out;
}

// The coreference relations, whichever way they point, join nodes into chains.
const COREF_RELATIONS = new Set([':same-entity', ':same-event', ':subset-of', ':subset']);

// Chains as connected components over the coreference triples, numbered in
// order of first mention, and each node told its chain.
function corefChains(docRelations, nodesById) {
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  docRelations.forEach((rel) => {
    // The stored group first: `:contains` is temporal in one group and
    // coreference in the other, and the import records which.
    const group = umrMeta(rel).group;
    const isCoref = group ? group === 'coref' : COREF_RELATIONS.has(rel.value);
    if (!isCoref) return;
    if (nodesById.has(rel.source) && nodesById.has(rel.target)) union(rel.source, rel.target);
  });
  const members = new Map();
  parent.forEach((_, id) => {
    const root = find(id);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(id);
  });
  const position = (id) => {
    const n = nodesById.get(id);
    return [n.sentence ?? 0, n.pieces[0]?.begin ?? 0];
  };
  const chains = [...members.values()]
    .map((ids) =>
      ids.sort((a, b) => {
        const [sa, ba] = position(a);
        const [sb, bb] = position(b);
        return sa - sb || ba - bb;
      }),
    )
    .sort((a, b) => {
      const [sa, ba] = position(a[0]);
      const [sb, bb] = position(b[0]);
      return sa - sb || ba - bb;
    })
    .map((ids, i) => ({ index: i, nodes: ids }));
  chains.forEach((chain) => chain.nodes.forEach((id) => (nodesById.get(id).chain = chain.index)));
  return chains;
}

// Without a mapping, the stored lines as they were, laid under the words
// wherever the file lets that be told (ilg.js, perWordStored).
const storedLines = (s) =>
  perWordStored(
    (s.storedIlg || []).filter((line) => line.key !== 'index' && line.key !== 'words'),
    s.words.length,
  );

// An edge with a cycle role (CYCLE_ROLES) into a node does not make it a
// child, so the root of `(s / say-01 :ARG1 (b / believe-01 :quote s))` is
// still say-01.
//
/**
 * The ids of what the nodes `starts` reach by edges inside sentence `index`,
 * themselves included, as a Set in the order they are walked. `nodeOf` finds
 * a node by id. `skipEdge` and `skipNode` are the ids of an edge and a node
 * read as gone, and `into` a Set to add to, whose nodes are not walked again.
 */
export const reachWithin = (
  index,
  nodeOf,
  starts,
  { skipEdge = null, skipNode = null, into = new Set() } = {},
) => {
  const stack = [...starts];
  while (stack.length) {
    const n = stack.pop();
    if (!n || n.id === skipNode || into.has(n.id)) continue;
    into.add(n.id);
    n.out.forEach((e) => {
      const target = e.id === skipEdge ? null : nodeOf(e.target);
      if (target?.sentence === index) stack.push(target);
    });
  }
  return into;
};

// The sentence's roots. The first node marked as the root (the file's own,
// kept at import) is one whatever reaches it, since a graph may cycle back
// into its root through more than :quote in the released data. A later
// marked one (two sentences joined) is a root until an earlier one reaches
// it. Then one root for each part of the sentence no root reaches, a
// FRAGMENT: a node of it nothing reaches but a cycle role (the :quote back
// into a reported-speech root), the largest part first; and for a cycle with
// no way in, the node that reaches the most of it, ties to the first in
// anchor order. A node the marked root reaches is never a root, so a quoted
// clause made the root does not turn the old root (re-entered only by
// :quote) into a second one.
//
// The export writes the first root's graph only; `unreachedByRoot` reports
// the rest.
function rootsOf(sentence, nodesById) {
  if (!sentence.nodes.length) return [];
  const nodeOf = (id) => nodesById.get(id);
  const inSentence = (id) => nodeOf(id)?.sentence === sentence.index;
  const reach = (starts, into) => reachWithin(sentence.index, nodeOf, starts, { into });
  const roots = [];
  const reached = new Set();
  sentence.nodes.forEach((n) => {
    if (!n.root || reached.has(n.id)) return;
    roots.push(n);
    reach([n], reached);
  });
  const newReach = (n) => [...reach([n])].filter((id) => !reached.has(id)).length;
  const unreached = () => sentence.nodes.filter((n) => !reached.has(n.id));
  const entries = unreached()
    .filter((n) => !n.in.some((e) => inSentence(e.source) && !CYCLE_ROLES.has(e.role)))
    .map((n) => ({ n, size: newReach(n) }))
    .sort((a, b) => b.size - a.size);
  entries.forEach(({ n }) => {
    if (reached.has(n.id)) return;
    roots.push(n);
    reach([n], reached);
  });
  for (let left = unreached(); left.length; left = unreached()) {
    let best = left[0];
    let bestSize = -1;
    left.forEach((n) => {
      const size = newReach(n);
      if (size > bestSize) {
        best = n;
        bestSize = size;
      }
    });
    roots.push(best);
    reach([best], reached);
  }
  return roots;
}

// The ids of the nodes the export writes for a sentence: what its first root
// reaches.
export function writtenIds(sentence, nodesById) {
  const seen = new Set();
  const stack = sentence.roots.slice(0, 1);
  while (stack.length) {
    const n = stack.pop();
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    n.out.forEach((e) => {
      const t = nodesById.get(e.target);
      if (t?.sentence === sentence.index) stack.push(t);
    });
  }
  return seen;
}

// `writtenIds` of a sentence of `graph`, kept per sentence object where the
// graph was built with a keeper: a kept sentence's own nodes, edges and the
// sentences of the nodes its edges reach are as they were (sentenceInputs).
function writtenOf(graph, sentence) {
  const keep = graph[KEEPER];
  if (!keep) return writtenIds(sentence, graph.nodesById);
  let written = keep.written.get(sentence);
  if (!written) {
    written = writtenIds(sentence, graph.nodesById);
    keep.written.set(sentence, written);
  }
  return written;
}

/**
 * The parts of each sentence its root does not reach: the export writes one
 * graph a sentence, the first root's, and leaves them out. Reported as errors
 * on each part's root. Before this a part left out could go without a word:
 * an edge deleted into a cycle, a leaf in a cycle made the root.
 */
export const unreachedByRoot = (graph) => {
  const out = [];
  graph.sentences.forEach((s) => {
    if (s.roots.length < 2) return;
    const written = writtenOf(graph, s);
    const root = s.roots[0].var;
    s.roots.slice(1).forEach((r) => {
      const part = new Set();
      const stack = [r];
      while (stack.length) {
        const n = stack.pop();
        if (!n || part.has(n.id) || written.has(n.id)) continue;
        part.add(n.id);
        n.out.forEach((e) => {
          const next = graph.nodesById.get(e.target);
          if (next?.sentence === s.index) stack.push(next);
        });
      }
      const n = part.size - 1;
      out.push({
        level: 'error',
        code: 'unreached-by-root',
        sentence: s.index,
        var: r.var,
        nodes: part.size,
        message: n
          ? t(
              '{v} and {n, plural, one {# node} other {# nodes}} under it are not reached from the root {root}, and the export leaves them out.',
              { v: r.var, n, root },
            )
          : t('{v} is not reached from the root {root}, and the export leaves it out.', {
              v: r.var,
              root,
            }),
      });
    });
  });
  return out;
};

// Nodes in a sentence read by anchor position, then by variable in code-point
// order as Python sorts them (graph.py), so a list of them is stable across
// reloads and the same in both readers.
const nodeOrder = (a, b) => {
  const ab = a.pieces[0]?.begin ?? 0;
  const bb = b.pieces[0]?.begin ?? 0;
  if (ab !== bb) return ab - bb;
  return codePointOrder(String(a.var), String(b.var));
};

// Strings in code-point order, as Python compares them.
function codePointOrder(a, b) {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
}

// A name two nodes of one sentence store (an older writer or the API left
// it), which the file would write as one node: the first of them by id keeps
// it, and each other is read under a counter after it (`s1v2`), one no node
// stores. Reconcile on open stores the name read (UmrDocument._reconcile).
// graph.py `_read_apart` reads the same.
function readApart(nodesById) {
  // Most documents have no such name, and finding that out needs no sort.
  const names = new Map();
  let twice = false;
  for (const node of nodesById.values()) {
    if (!node.var || node.constant || node.sentence == null) continue;
    if (!names.has(node.sentence)) names.set(node.sentence, new Set());
    const own = names.get(node.sentence);
    if (own.has(node.var)) {
      twice = true;
      break;
    }
    own.add(node.var);
  }
  if (!twice) return;
  const taken = new Set();
  nodesById.forEach((n) => n.var && taken.add(n.var));
  const keeper = new Set();
  const twins = [];
  [...nodesById.values()]
    .sort((a, b) => codePointOrder(a.id, b.id))
    .forEach((node) => {
      if (!node.var || node.constant || node.sentence == null) return;
      const key = `${node.sentence} ${node.var}`;
      if (keeper.has(key)) twins.push(node);
      else keeper.add(key);
    });
  twins
    .sort(
      (a, b) =>
        a.sentence - b.sentence || codePointOrder(a.var, b.var) || codePointOrder(a.id, b.id),
    )
    .forEach((node) => {
      // The counter goes after the letters, as nextVariable counts.
      const stem = node.var.replace(/[0-9]+$/, '');
      let to = node.var;
      for (let n = 2; taken.has(to); n++) to = `${stem}${n}`;
      taken.add(to);
      node.var = to;
    });
}

// The 1-based inclusive word ranges a node's pieces cover. A zero-width piece
// covers nothing, so an unaligned node gives [].
function alignmentOf(node, words) {
  const ranges = [];
  node.pieces.forEach((piece) => {
    const covered = words.filter((w) => overlaps(piece, w));
    if (!covered.length) return;
    ranges.push([covered[0].index, covered[covered.length - 1].index]);
  });
  return ranges;
}

/**
 * The tag a node wears for a document-level triple it takes part in: the
 * triple read in its OWN order with the node itself left out, so
 * `(author :full-affirmative s1l)` reads `author :full-affirmative` on s1l
 * and `(s1l :before s3b)` reads `:before s3b` on s1l (s3b before s1l: a
 * temporal label says how the target stands to the source). Direction is the
 * whole of what the relation says, and a tag that always put the other end
 * first reversed it.
 *
 * @param {{source: string, target: string, rel: string}} triple
 * @param {string} selfId the node wearing the tag
 * @param {string} otherVar what the other end is called
 */
export const docTagText = (triple, selfId, otherVar) =>
  triple.source === selfId ? `${triple.rel} ${otherVar}` : `${otherVar} ${triple.rel}`;

/**
 * The modality nearly every event carries, `(author :full-affirmative x)`:
 * the document-level triple that says least, grey on its tag and its line.
 */
export const isDefaultModality = (triple, nodesById) => {
  const source = nodesById.get(triple.source);
  return !!source?.constant && source.var === 'author' && triple.rel === ':full-affirmative';
};

/**
 * Every document-level tag a node wears, at whichever end of the triple it
 * is, and in the order it wears them: a constant at the other end first
 * (the modal and temporal anchoring of an event), then a node of its own
 * sentence, then a node of another sentence, the nearest sentence first.
 *
 * A triple is written in the block of the later of its two sentences, but
 * the earlier node takes part in it as much as the later one, so both wear
 * it. Across the released corpora most node-to-node triples cross a
 * sentence (512 of 774), and a tag on the later end alone left the earlier
 * node looking unrelated.
 *
 * @returns {{id, source, target, rel, group, text, otherId, cross: boolean}[]}
 */
export const docTagsOf = (node, nodesById) => {
  const seen = new Set();
  const tags = [];
  [...(node.docOut || []), ...(node.docIn || [])].forEach((t) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    const otherId = t.source === node.id ? t.target : t.source;
    const other = nodesById.get(otherId);
    if (!other) return;
    const rank = other.constant ? 0 : other.sentence === node.sentence ? 1 : 2;
    const distance = rank === 2 ? Math.abs((other.sentence ?? 0) - (node.sentence ?? 0)) : 0;
    tags.push({
      key: [rank, distance],
      tag: {
        id: t.id,
        source: t.source,
        target: t.target,
        rel: t.rel,
        group: t.group,
        text: docTagText(t, node.id, other.var),
        otherId,
        otherVar: other.var,
        cross: rank === 2,
        isDefault: isDefaultModality(t, nodesById),
      },
    });
  });
  return tags.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]).map((x) => x.tag);
};

/**
 * The sentence-level edges whose two ends are in different sentences: what
 * splitting a sentence in another app makes of an edge between its halves.
 * They stay stored (merging the sentences back makes them whole) and the
 * export leaves them out, since a sentence graph cannot reach into another,
 * so each is reported here as an error on the node it leaves. Before this
 * the export dropped them and nothing said so.
 */
export const crossSentenceEdges = (graph) => {
  const out = [];
  graph.sentences.forEach((s) =>
    s.edges.forEach((e) => {
      const target = graph.nodesById.get(e.target);
      if (!target || target.sentence === s.index) return;
      // The number the sentence goes by, as its header shows it.
      const into = graph.sentences[target.sentence - 1]?.number ?? target.sentence;
      out.push({
        level: 'error',
        code: 'edge-across-sentences',
        sentence: s.index,
        var: graph.nodesById.get(e.source)?.var ?? null,
        message:
          target.sentence == null
            ? t('{role} to {v} reaches outside every sentence, and the export leaves it out.', {
                role: e.role,
                v: target.var,
              })
            : t('{role} to {v} reaches into sentence {n}, and the export leaves it out.', {
                role: e.role,
                v: target.var,
                n: into,
              }),
      });
    }),
  );
  return out;
};

/**
 * Variables that name more than one stored node, as `{ var, nodes }`. Read
 * over `nodesById`, since every map keyed by
 * variable (the export's, the checks') keeps only the last of them: two nodes
 * one variable names were written as one re-entrant node and nothing said so.
 * Constants are left out, since a triple's constant is found by its name.
 */
const sharedVariables = (graph) => {
  const byVar = new Map();
  graph.nodesById.forEach((n) => {
    if (n.constant || !n.var) return;
    if (!byVar.has(n.var)) byVar.set(n.var, []);
    byVar.get(n.var).push(n);
  });
  return [...byVar]
    .filter(([, nodes]) => nodes.length > 1)
    .map(([v, nodes]) => ({ var: v, nodes }));
};

/**
 * Two nodes of ONE sentence under one variable, as an error on that
 * sentence. Two sentences sharing one are the official check's to report
 * (validate.js, `non-unique-node-id`), since both graphs reach it whole, and
 * the file reads back as it was.
 */
export const variablesSharedInSentence = (graph) => {
  const out = [];
  sharedVariables(graph).forEach(({ var: v, nodes }) => {
    const counts = new Map();
    nodes.forEach((n) => {
      if (n.sentence != null) counts.set(n.sentence, (counts.get(n.sentence) || 0) + 1);
    });
    counts.forEach((count, sentence) => {
      if (count < 2) return;
      out.push({
        level: 'error',
        code: 'non-unique-node-id',
        sentence,
        var: v,
        message: t("Variable ''{v}'' names {n} nodes.", { v, n: count }),
      });
    });
  });
  return out;
};

// Which document-level group a relation belongs to, for a relation written
// by a path that did not record it. `:contains` is in two groups, which is
// why the import records the group rather than leaving it to this.
export const groupOf = (rel) => {
  if (/^:(same-entity|same-event|subset-of|subset)$/.test(rel)) return 'coref';
  if (/^:(before|after|contained|overlap|depends-on|contains)$/.test(rel)) return 'temporal';
  return 'modal';
};

/**
 * The sentence objects `serializeUmrFile` takes, from a built document graph.
 * Child order under a node follows the stored `order` across attributes and
 * edges, and a re-entrant node is expanded at the first edge reached from the
 * root (the same rule the canvas uses for tree edges). Nodes the root does
 * not reach (a second fragment) are not written: the file has one graph per
 * sentence, and the canvas and validation show the fragment.
 */
// What the file will hold, across the document: the nodes it writes, whether
// a triple's end is one of them (a triple naming a node the export leaves out
// is left out with it, as its alignment line is), and the names a held
// relation may use (see buildDocumentGraph): a written node's, a constant's,
// and a variable a graph kept as text defines while that text is what the
// file writes.
function fileNames(graph) {
  const { sentences, nodesById } = graph;
  // A sentence writes only nodes of its own, so a node is written when its
  // sentence writes it.
  const writes = (id) => {
    const sentence = sentences[(nodesById.get(id)?.sentence ?? 0) - 1];
    return !!sentence && writtenOf(graph, sentence).has(id);
  };
  const inFile = (id) => nodesById.get(id)?.constant || writes(id);
  // Read when a held relation first asks, which few documents have.
  let named = null;
  const isNamed = (name) => {
    if (!named) {
      named = new Set(DOC_CONSTANTS);
      sentences.forEach((s) =>
        writtenOf(graph, s).forEach((id) => named.add(nodesById.get(id)?.var)),
      );
      sentences.forEach((s) => {
        if (s.nodes.length || typeof s.rawGraph !== 'string') return;
        for (const m of s.rawGraph.matchAll(KEPT_VARIABLE)) named.add(m[1]);
      });
    }
    return named.has(name);
  };
  return { inFile, isNamed };
}

/**
 * The document-level relations the export leaves out because a node they
 * name is not in the file, by the sentence whose block holds them (H19-1).
 * `toUmrSentences` writes the rest.
 */
export const relationsLeftOut = (graph) => {
  const { inFile, isNamed } = fileNames(graph);
  const nameOf = (id) => graph.nodesById.get(id)?.var;
  const out = [];
  graph.sentences.forEach((s) => {
    const left = [
      ...s.triples
        .filter((t) => !(inFile(t.source) && inFile(t.target)))
        .map((t) => [nameOf(t.source), t.rel, nameOf(t.target)]),
      ...s.held
        .filter((h) => !(isNamed(h.source) && isNamed(h.target)))
        .map((h) => [h.source, h.rel, h.target]),
    ];
    left.forEach(([a, rel, b]) =>
      out.push({
        sentence: s.index,
        nodes: 0,
        relation: true,
        message: t('({a} {rel} {b}) names a node left out.', { a, rel, b }),
      }),
    );
  });
  return out;
};

export function toUmrSentences(graph) {
  const { sentences, nodesById } = graph;
  const { inFile, isNamed } = fileNames(graph);
  const sntOf = fileNumbers(sentences);
  const keep = graph[KEEPER];

  // Where the graph was built with a keeper, a sentence object read before
  // is read as it was while the rest of the document says the same of it:
  // the number its block goes by, whether each end of its triples is in the
  // file, and whether each name its held relations use is. Everything else
  // the file sentence reads is the sentence's own (sentenceInputs).
  return sentences.map((s) => {
    if (!keep) return fileSentence(s);
    const key = [sntOf.get(s)];
    s.triples.forEach((t) => key.push(inFile(t.source), inFile(t.target)));
    s.held.forEach((h) => key.push(isNamed(h.source), isNamed(h.target)));
    const hit = keep.umr.get(s);
    if (hit && sameList(hit.key, key)) return hit.sentence;
    const sentence = fileSentence(s);
    keep.umr.set(s, { key, sentence });
    return sentence;
  });

  function fileSentence(s) {
    // Only the nodes the file writes: the alignment block and the checks read
    // this map, and a node left out still wrote its line (`0-0`, for want of
    // one) and failed the official checks.
    const written = writtenOf(graph, s);
    const nodes = penmanNodes(s, nodesById, (node) => written.has(node.id));
    const root = s.roots[0]?.var ?? null;
    let penman = null;
    if (root) {
      penman = { root, nodes, errors: [] };
      for (const [parent, index] of treeEdges(penman)) {
        nodes.get(parent).children[index].inline = true;
      }
    }

    const alignment = new Map();
    s.nodes.forEach((node) => {
      if (written.has(node.id)) alignment.set(node.var, node.alignment);
    });

    const groups = { temporal: [], modal: [], coref: [] };
    const nameOf = (id) => nodesById.get(id)?.var;
    s.triples.forEach((t) => {
      if (inFile(t.source) && inFile(t.target)) {
        groups[t.group].push([nameOf(t.source), t.rel, nameOf(t.target)]);
      }
    });
    // Held relations, back in the block that wrote them, while both names
    // are in the file.
    s.held.forEach((h) => {
      if (isNamed(h.source) && isNamed(h.target) && groups[h.group]) {
        groups[h.group].push([h.source, h.rel, h.target]);
      }
    });
    const hasTriples = groups.temporal.length || groups.modal.length || groups.coref.length;

    return {
      index: s.index,
      snt: sntOf.get(s),
      sentenceText: s.text,
      meta: s.meta,
      ilg: ilgLines(s),
      words: s.words.map(wordForFile),
      graph: penman,
      // A graph kept as text is written back only while the sentence has no
      // nodes: once one is made, on the canvas or in text mode, the graph the
      // annotator sees is the one written.
      rawGraph: s.nodes.length ? undefined : s.rawGraph,
      rawAlignment: s.nodes.length ? undefined : s.rawAlignment,
      alignment,
      docGraph: hasTriples ? { var: `s${s.number ?? s.index}s0`, ...groups } : null,
    };
  }
}

// The number each sentence goes by, which the screen shows, its new
// variables and its document block carry (`number` on each sentence), and
// its `# :: snt` line writes: its position, unless the document goes by its
// file's numbers (numberedByFile). Then a stored number is written as it is, and a sentence
// that stores none, or repeats one, is written by position, or past the
// highest number when that is taken: the official validator refuses a
// repeated number. A sentence typed in before the first one in IGT stored
// nothing, and its position repeated the old first sentence's stored 1.
function fileNumbers(sentences) {
  const out = new Map();
  if (!numberedByFile(sentences)) {
    sentences.forEach((s) => out.set(s, s.index));
    return out;
  }
  const taken = new Set();
  const numeric = (n) => (/^[0-9]+$/.test(String(n)) ? Number(n) : 0);
  let highest = Math.max(0, ...sentences.map((s) => numeric(s.snt ?? 0)), sentences.length);
  const stored = new Map();
  sentences.forEach((s) => {
    if (s.snt == null || stored.has(String(s.snt))) return;
    stored.set(String(s.snt), s);
  });
  sentences.forEach((s) => {
    if (s.snt != null && stored.get(String(s.snt)) === s) {
      out.set(s, s.snt);
      taken.add(String(s.snt));
    }
  });
  sentences.forEach((s) => {
    if (out.has(s)) return;
    let n = s.index;
    if (taken.has(String(n))) n = ++highest;
    out.set(s, n);
    taken.add(String(n));
  });
  return out;
}

// A variable a graph kept as text defines: the name before a slash after an
// opening bracket.
export const KEPT_VARIABLE = /\(\s*([^\s/()"]+)\s*\//g;

/**
 * The variables the graphs kept as text still define: a sentence's own, while
 * it has no nodes, and that of every record waiting in a sentence joined to
 * the one before it, which a split gives its sentence back. A renumbered
 * node must not take one of them, nor a new one. `mending` is the position of
 * a sentence whose own kept graph is being written as nodes under its own
 * names, so they are not counted.
 */
export function keptVariables(graph, mending = null) {
  const names = new Set();
  const bySentence = graph.sentences || [];
  (graph.records || []).forEach(({ sentence, own, record }) => {
    if (typeof record.rawGraph !== 'string') return;
    if (own && (sentence === mending || bySentence[sentence - 1]?.nodes.length)) return;
    for (const m of record.rawGraph.matchAll(KEPT_VARIABLE)) names.add(m[1]);
  });
  return names;
}

// A sentence's nodes as parsePenman's map, each node's attributes and
// in-sentence edges in their stored order. `keep` picks the nodes.
function penmanNodes(s, nodesById, keep = () => true) {
  const nodes = new Map();
  s.nodes.forEach((node) => {
    if (!keep(node)) return;
    const children = [
      ...node.attrs.map((a) => ({
        rel: a.rel,
        kind: a.value.startsWith('"') ? 'string' : 'atom',
        value: a.value,
        order: a.order ?? 0,
      })),
      ...node.out
        .filter((e) => nodesById.get(e.target)?.sentence === s.index)
        .map((e) => ({
          rel: e.role,
          kind: 'node',
          value: nodesById.get(e.target).var,
          inline: false,
          order: e.order,
        })),
    ].sort((a, b) => a.order - b.order);
    nodes.set(node.var, { var: node.var, concept: node.concept, children });
  });
  return nodes;
}

/**
 * EVERY node of a sentence as PENMAN, for text mode: the root's graph, as the
 * file writes it, then each part the root does not reach as a graph of its
 * own, in the canvas's order of roots. A node is written out once, in the
 * first graph that reaches it, and named by its variable anywhere after.
 */
export function sentencePenman(s, nodesById) {
  const all = penmanNodes(s, nodesById);
  const shown = new Set();
  const parts = [];
  const tops = [...s.roots.map((r) => r.var), ...all.keys()];
  tops.forEach((top) => {
    if (shown.has(top) || !all.has(top)) return;
    const nodes = new Map([...all].filter(([v]) => !shown.has(v)));
    parts.push(serializePenman({ root: top, nodes }));
    const stack = [top];
    while (stack.length) {
      const v = stack.pop();
      if (shown.has(v) || !nodes.has(v)) continue;
      shown.add(v);
      nodes.get(v).children.forEach((c) => c.kind === 'node' && stack.push(c.value));
    }
  });
  return parts.join('\n\n');
}

// A word as the file's Words line holds it. The line is split on spaces, so
// a word with one inside (two merged in IGT, "in order") is written with `_`:
// kept whole, it was two items against one index, and every alignment after
// it pointed one word early.
export const wordForFile = (w) => w.text.trim().replace(/\s+/g, '_');

// The gloss lines to write: Index and Words regenerated from the word layer
// so they can never drift from the text, then the sentence's resolved lines.
function ilgLines(s) {
  const words = s.words.map(wordForFile);
  return [
    { header: 'Index', key: 'index', lang: null, items: words.map((_, i) => String(i + 1)) },
    { header: 'Words', key: 'words', lang: null, items: words },
    ...(s.ilg || []).map(({ header, key, lang, items }) => ({ header, key, lang, items })),
  ];
}

/**
 * The next free variable for a concept in a sentence, by the standard rule:
 * `s` + sentence number + the concept's first letter + a counter from 2 on
 * when the bare form is taken.
 *
 * The letter is always one of a to z: an accented letter gives its base
 * letter (`ébrio` gives `s4e`), anything else `x`. The spec allows accented
 * variables, but validate.py reads them only in the sentence graph, and the
 * first document-level relation on `s4é` failed its sentence's whole block.
 * A person may still type one (the owner's ruling): only the name the app
 * picks by itself is held to ASCII.
 */
export function nextVariable(sentenceIndex, concept, taken) {
  const first = String(concept || '')
    .charAt(0)
    .toLowerCase()
    .normalize('NFD')
    .charAt(0);
  const letter = /^[a-z]$/.test(first) ? first : 'x';
  const base = `s${sentenceIndex}${letter}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
