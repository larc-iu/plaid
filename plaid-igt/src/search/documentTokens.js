// The tokens of a document read whole, as a search pattern reads them
// (match.js): each with its surface, its form, its fields and its entries.

import { cpSlicer } from '../../../plaid-convert/src/client/codepoint.js';
import { isTokenIgnored } from '../../../plaid-convert/src/ui/domain/igtWordBreaks.js';

/** The order core reads tokens in: by where they begin, then by precedence,
 * those with none last. */
const inOrder = (a, b) =>
  a.begin - b.begin ||
  Number(a.precedence == null) - Number(b.precedence == null) ||
  (a.precedence ?? 0) - (b.precedence ?? 0) ||
  a.end - b.end ||
  (a.id < b.id ? -1 : 1);

/** Whether two tokens take up the same text, as a word's morphemes do. */
export const sameExtent = (a, b) => a.begin === b.begin && a.end === b.end;

/**
 * The tokens of `raw` (client.documents.get with its layers), a list for each
 * unit in reading order: { s, w, m } of
 *
 *   { id, unit, begin, end, metadata, surface, form, spans, links }
 *
 * `form` is a morpheme's own form, else the surface of its word when it is
 * alone in it, else null. `spans` is a map from field layer id to the spans on
 * the token, and `links` its lexicon links. A token the project ignores is no
 * word and is left out. `target` is searchTarget()'s (target.js).
 */
export function documentTokens(raw, target) {
  const tokens = { s: [], w: [], m: [] };
  for (const { text, tokenLayers } of raw.textLayers || []) {
    const slice = cpSlicer(text?.body);
    for (const layer of tokenLayers || []) {
      const unit = Object.keys(tokens).find((u) => target.layers[u] === layer.id);
      if (!unit) continue;
      const byId = new Map();
      for (const { id, begin, end, precedence, metadata } of layer.tokens || []) {
        const surface = slice(begin, end);
        if (unit === 'w' && isTokenIgnored(surface, target.ignored)) continue;
        byId.set(id, {
          ...{ id, unit, begin, end, precedence, surface, metadata: metadata ?? {} },
          ...{ form: null, spans: new Map(), links: [] },
        });
      }
      for (const { id, spans } of layer.spanLayers || [])
        for (const span of spans || [])
          for (const token of span.tokens) {
            const held = byId.get(token)?.spans;
            held?.set(id, [...(held.get(id) ?? []), span]);
          }
      for (const { vocabLinks } of layer.vocabs || [])
        for (const link of vocabLinks || [])
          for (const token of link.tokens) byId.get(token)?.links.push(link);
      tokens[unit] = [...byId.values()].sort(inOrder);
    }
  }
  tokens.m.forEach((m, i) => {
    const alone = ![tokens.m[i - 1], tokens.m[i + 1]].some((x) => x && sameExtent(x, m));
    m.form = m.metadata.form || (alone ? m.surface : null);
  });
  return tokens;
}

/** The tokens of `list`, one of documentTokens()'s or a part of one, inside
 * `container`. */
export const tokensWithin = (list, { begin, end }) => {
  let from = 0;
  let to = list.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    if (list[mid].begin < begin) from = mid + 1;
    else to = mid;
  }
  const out = [];
  for (let i = from; i < list.length && list[i].begin <= end; i += 1)
    if (list[i].end <= end) out.push(list[i]);
  return out;
};
