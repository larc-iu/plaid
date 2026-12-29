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
 * text: each group the stored words, two or more, that are one word after it.
 * Letters a typed space cuts off a word that then touch its neighbour go to the
 * neighbour (`itr aem` typed as `i traem`), which joins no words.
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
  // between two of them.
  const cutUp = [];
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
    cutUp.push(own);
  }
  const parts = cutUp.flat();

  // A part with the text typed against it, which a word only of punctuation
  // takes none of, but where the edit deletes up to that end of it. What is typed between two parts goes to the first that
  // takes it.
  const takes = ({ word }) => !cps.slice(word.begin, word.end).every(isPunct);
  const typed = (x) => x && x.old === null && !isWordSpace(x.c) && !staysOut(x.c);
  const deleted = changes.filter((g) => g.start < g.end);
  let taken = 0;
  for (const part of parts) {
    let [from, to] = [part.first, part.last + 1];
    const { begin, end } = part.word;
    const all = takes(part);
    if (all || deleted.some((g) => g.start === begin && g.end <= end)) {
      while (from > taken && typed(text[from - 1])) from -= 1;
    }
    if (all || deleted.some((g) => g.start >= begin && g.end === end)) {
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

  const runs = [];
  for (const part of parts) {
    const run = runs.at(-1);
    if (run && joins(run.at(-1), part)) run.push(part);
    else runs.push([part]);
  }

  // The part each word stays on: the one holding the most of its letters, or,
  // when that one is a neighbour's now, the most of the others that can be a
  // word.
  const most = (own) => own.reduce((a, b) => (b.count > a.count ? b : a));
  const given = new Set(runs.filter((run) => run.length > 1).flat());
  const homes = new Set(
    cutUp.map((own) => {
      const home = most(own);
      const others = own.filter((p) => !given.has(p) && !p.apart);
      return given.has(home) && others.length ? most(others) : home;
    }),
  );
  return runs
    .map((run) => run.filter((p) => homes.has(p)).map((p) => p.word))
    .filter((words) => words.length > 1);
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
