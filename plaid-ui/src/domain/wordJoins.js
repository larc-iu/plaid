// The words a save of a text joins, read before it is sent: what the core
// does (plaid-core `join-parted-words`, on a word layer that sets
// `config.plaid.splitOnSpace`), so a question can name what the join loses.
// Two words with whitespace between them that touch once the save is made are
// one word, whatever else the save deleted or typed between them. Words that
// touched before it, words of two sentences, and a word that is only
// punctuation or that the layer's ignored-tokens rule ignores stay apart.
//
// Held to the core by plaid-client-js/test/fixtures/word-joins.json.
//
// No bare imports: plaid-ud's node suite imports this file by path.
import { readIgnoredTokens, SPLIT_ON_SPACE_KEY } from '../../../plaid-client-js/src/roles.js';
import { changedStretches } from '../lib/editLog.js';
import {
  isPunctNotEmoji,
  isTokenIgnored,
  isWordSpace,
  shouldTokenizeCharacter,
} from './igtWordBreaks.js';

const ZERO_MORPH = '\u2205';

// The text rules' punctuation (plaid-core `punct?`), `ignored` the word
// layer's rule: a character it calls a letter is none. Under an explicit list
// only its entries are punctuation.
const punctuation = (ignored) => (c) => {
  if (!isPunctNotEmoji(c) || c === ZERO_MORPH) return false;
  if (ignored?.type === 'unicodePunctuation') return !(ignored.whitelist || []).includes(c);
  if (ignored?.type === 'blacklist') return (ignored.blacklist || []).includes(c);
  return true;
};

// Whether a typed character stays out of a word it is typed against
// (plaid-core `:kept-out?`): none does under no rule.
const keptOut = (ignored) =>
  ['unicodePunctuation', 'blacklist'].includes(ignored?.type)
    ? (c) => shouldTokenizeCharacter(c, ignored)
    : () => false;

/**
 * The words a save of `gaps` over `body` joins, as groups in the order of the
 * text: each group the stored words that are one word after it. A group of one
 * word is a word that takes in a part a typed space split off its neighbour.
 *
 * @param {string} body the stored text
 * @param {{start: number, end: number, value: string}[]} gaps the edits, code
 *   points of `body`
 * @param {object} layers
 * @param {{begin: number, end: number}[]} layers.words the word layer's tokens
 * @param {{begin: number, end: number}[]} [layers.sentences] the sentences
 * @param {object|null} [layers.ignored] the word layer's ignored-tokens rule
 */
export function joinedWords(body, gaps, { words, sentences = [], ignored = null }) {
  const cps = Array.from(body);
  const tokens = words.filter((w) => w.begin < w.end).sort((a, b) => a.begin - b.begin);
  const isPunct = punctuation(ignored);
  const staysOut = keptOut(ignored);

  // The new text, each character with the place it had in `body`, if any.
  const text = [];
  let at = 0;
  const keepTo = (x) => {
    for (; at < x; at += 1) text.push({ c: cps[at], old: at });
  };
  const changes = changedStretches(
    body,
    gaps,
    tokens.map((w) => [w.begin, w.end]),
  );
  for (const { start, end, value } of changes) {
    keepTo(start);
    for (const c of value) text.push({ c, old: null });
    at = end;
  }
  keepTo(cps.length);

  // Each word's parts: its letters left, cut where whitespace was typed
  // between two of them. The word goes on with the part holding the most.
  const parts = [];
  let next = 0;
  for (const word of tokens) {
    const letters = [];
    for (; next < text.length && (text[next].old ?? -1) < word.end; next += 1) {
      if (text[next].old >= word.begin && text[next].old !== null && !isWordSpace(text[next].c)) {
        letters.push(next);
      }
    }
    if (!letters.length) continue;
    const own = [{ word, first: letters[0], last: letters[0], count: 1 }];
    for (const i of letters.slice(1)) {
      const part = own[own.length - 1];
      const cut = text.slice(part.last + 1, i).some(({ c, old }) => old === null && isWordSpace(c));
      if (cut) own.push({ word, first: i, last: i, count: 1 });
      else Object.assign(part, { last: i, count: part.count + 1 });
    }
    const most = Math.max(...own.map((p) => p.count));
    own.find((p) => p.count === most).home = true;
    parts.push(...own);
  }

  // A part with the text typed against it, which a word only of punctuation
  // takes none of. What is typed between two parts goes to the first that
  // takes it.
  const takes = ({ word }) => !cps.slice(word.begin, word.end).every(isPunct);
  const typed = (x) => x && x.old === null && !isWordSpace(x.c) && !staysOut(x.c);
  let taken = 0;
  for (const part of parts) {
    let [from, to] = [part.first, part.last + 1];
    if (takes(part)) {
      while (from > taken && typed(text[from - 1])) from -= 1;
      while (typed(text[to])) to += 1;
    }
    taken = to;
    const said = text.slice(from, to).map((x) => x.c);
    part.apart = said.every(isPunct) || isTokenIgnored(said.join(''), ignored);
  }

  const sentenceOf = (word) =>
    sentences.findIndex((s) => s.begin <= word.begin && word.begin < s.end);
  const joins = (a, b) =>
    cps.slice(a.word.end, b.word.begin).some(isWordSpace) &&
    text.slice(a.last + 1, b.first).every(typed) &&
    sentenceOf(a.word) === sentenceOf(b.word) &&
    !a.apart &&
    !b.apart;

  const groups = [];
  let run = [];
  const close = () => {
    const stored = run.filter((p) => p.home).map((p) => p.word);
    if (run.length > 1 && stored.length) groups.push(stored);
  };
  for (const part of parts) {
    if (run.length && joins(run[run.length - 1], part)) {
      run.push(part);
    } else {
      close();
      run = [part];
    }
  }
  close();
  return groups;
}

/**
 * `joinedWords` on a text layer's token layers as the document read holds
 * them: the words of `wordLayer` in the tokens of `sentenceLayer`, or none
 * when no token layer of the text sets `splitOnSpace`, which holds for the
 * whole text.
 */
export function joinsOnSave(body, gaps, { tokenLayers, wordLayer, sentenceLayer }) {
  if (!(tokenLayers || []).some((tl) => tl.config?.plaid?.[SPLIT_ON_SPACE_KEY] === true)) return [];
  return joinedWords(body, gaps, {
    words: wordLayer?.tokens || [],
    sentences: sentenceLayer?.tokens || [],
    ignored: readIgnoredTokens(wordLayer?.config),
  });
}

/**
 * The vocabulary links `words`, merged into one word, do not all keep: those
 * that lie on them alone all come to rest on the one word, which keeps one of
 * them (the single-link rule).
 */
export const surplusLinks = (links, words) => {
  const ids = new Set(words.map((w) => w.id));
  const on = links.filter((l) => l.tokens?.length && l.tokens.every((id) => ids.has(id)));
  return Math.max(0, on.length - 1);
};
