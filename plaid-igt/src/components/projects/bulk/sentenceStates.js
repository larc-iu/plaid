// What a search pattern can have seen of each sentence of a document, as one
// text a sentence. A pattern stays inside one sentence, so a match whose
// sentence reads the same is the match it was, and nothing has to be matched
// again to know it.
//
// Read from the document as the server sent it, ignored tokens and all: the
// text, every word and morpheme in order with its metadata and links, and the
// fields given.

import { cpSlicer } from '@larc-iu/plaid-client';

const byKey = (o) => Object.entries(o || {}).sort(([a], [b]) => (a < b ? -1 : 1));

/**
 * Map sentence id -> its state. `reads` is what the pattern reads
 * (compileSearch's `reads`): the layer ids of its fields, and whether it asks
 * for the document's own name or fields, which then count for every sentence.
 */
export function sentenceStates(doc, reads) {
  const info = doc.layerInfo;
  const { raw } = doc;
  const slice = cpSlicer(info.primaryTextLayer?.text?.body ?? '');
  const sentences = [...(info.sentenceTokenLayer?.tokens || [])].sort((a, b) => a.begin - b.begin);
  const parts = sentences.map((s) => [slice(s.begin, s.end)]);
  // The sentence a token begins in, by halving.
  const sentenceAt = (offset) => {
    let lo = 0;
    let hi = sentences.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sentences[mid].begin <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const layers = [info.sentenceTokenLayer, info.primaryTokenLayer, info.morphemeTokenLayer];
  for (const layer of sentences.length ? layers.filter(Boolean) : []) {
    const on = new Map();
    const put = (tokenId, item) => {
      if (!on.has(tokenId)) on.set(tokenId, []);
      on.get(tokenId).push(item);
    };
    for (const sl of layer.spanLayers || []) {
      if (!reads.layers.has(sl.id)) continue;
      for (const x of sl.spans || [])
        for (const id of x.tokens || []) put(id, [sl.id, x.id, x.value, byKey(x.metadata)]);
    }
    for (const v of layer.vocabs || [])
      for (const l of v.vocabLinks || [])
        for (const id of l.tokens || [])
          put(id, [v.id, l.id, l.vocabItem?.id ?? l.vocabItem, byKey(l.metadata)]);
    const tokens = [...(layer.tokens || [])].sort(
      (a, b) =>
        a.begin - b.begin ||
        a.end - b.end ||
        (a.precedence ?? 0) - (b.precedence ?? 0) ||
        (a.id < b.id ? -1 : 1),
    );
    for (const x of tokens) {
      const k = sentenceAt(x.begin);
      const from = sentences[k].begin;
      const items = (on.get(x.id) || []).map((i) => JSON.stringify(i)).sort();
      parts[k].push([
        x.id,
        x.begin - from,
        x.end - from,
        x.precedence ?? null,
        byKey(x.metadata),
        items,
      ]);
    }
  }
  const document = reads.document ? [raw?.name, byKey(raw?.metadata)] : [];
  return new Map(sentences.map((s, k) => [s.id, JSON.stringify([document, parts[k]])]));
}
