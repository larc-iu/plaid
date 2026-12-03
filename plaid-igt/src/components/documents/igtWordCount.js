import { isTokenIgnored, readIgnoredTokens } from '@/domain/igtConfig';

// The count for a word list, with the text and the config it was counted
// under. The document screen asks on every render, and an edit of a value
// leaves the word list, its config and the text the objects they were
// (plaid-ui rawCopy.js), so the count is not made again for it.
const counted = new WeakMap();

// The words the long-document notice weighs: a token the ignored-tokens rule
// excludes is text, not a word.
export const igtWordCount = (doc) => {
  const layer = doc?.layerInfo?.primaryTokenLayer;
  if (!layer?.tokens) return undefined;
  const text = doc.body || '';
  const last = counted.get(layer.tokens);
  if (last && last.config === layer.config && last.text === text) return last.n;
  const cfg = readIgnoredTokens(layer.config);
  const body = [...text];
  const n = layer.tokens.filter(
    (t) => !isTokenIgnored(body.slice(t.begin, t.end).join(''), cfg),
  ).length;
  counted.set(layer.tokens, { config: layer.config, text, n });
  return n;
};
