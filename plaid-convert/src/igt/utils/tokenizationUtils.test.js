// Tokenizer punctuation handling. Convention (shared with the .fwbackup
// import): ignored break chars — non-whitelisted punctuation, or chars in a
// blacklist — are NOT emitted as tokens. They're left in the gap between word
// tokens, so the word layer carries only annotatable words.
import { describe, it, expect } from 'vitest';
import {
  findUntokenizedRanges,
  isUnicodePunctuation,
  lineSentenceRanges,
  tokenizeText,
  validateTokenization,
} from './tokenizationUtils.js';

const tokenize = (text, config) => tokenizeText(text, config, findUntokenizedRanges(text, []));

describe('tokenizeText punctuation handling', () => {
  const punctCfg = { type: 'unicodePunctuation', whitelist: [] };

  it('leaves punctuation in gaps rather than emitting tokens', () => {
    expect(tokenize('hello, world.', punctCfg)).toEqual([
      { text: 'hello', begin: 0, end: 5 },
      { text: 'world', begin: 7, end: 12 },
    ]);
  });

  it('does not split words on whitelisted punctuation', () => {
    const cfg = { type: 'unicodePunctuation', whitelist: ["'", '-'] };
    expect(tokenize("don't well-known", cfg)).toEqual([
      { text: "don't", begin: 0, end: 5 },
      { text: 'well-known', begin: 6, end: 16 },
    ]);
  });

  it('emits no tokens for a run of punctuation between words', () => {
    // "a ... b": the "..." run produces zero tokens (it becomes one gap when
    // pieces are derived from token coverage), not three throwaway tokens.
    expect(tokenize('a ... b', punctCfg)).toEqual([
      { text: 'a', begin: 0, end: 1 },
      { text: 'b', begin: 6, end: 7 },
    ]);
  });

  it('handles punctuation with no surrounding whitespace', () => {
    expect(tokenize('abc,def', punctCfg)).toEqual([
      { text: 'abc', begin: 0, end: 3 },
      { text: 'def', begin: 4, end: 7 },
    ]);
  });

  // HUNT-recent 17: core's Tokenize leaves out a word the ignored-token rule
  // excludes, and this button stored it.
  it('makes no word of a token the ignored-token rule excludes, as core does', () => {
    expect(tokenize('a → b', punctCfg)).toEqual([
      { text: 'a', begin: 0, end: 1 },
      { text: 'b', begin: 4, end: 5 },
    ]);
    const cfg = { type: 'blacklist', blacklist: ['...'] };
    expect(tokenize('a ... b', cfg)).toEqual([
      { text: 'a', begin: 0, end: 1 },
      { text: 'b', begin: 6, end: 7 },
    ]);
  });

  // H16-7 (owner ruling 2026-11-17): tone letters and skin-tone modifiers
  // are letters. None of them breaks a word, so a tone letter standing alone
  // between spaces is a word of its own, and one written against a syllable
  // stays in it.
  it('makes a word of a tone letter and keeps one on its syllable', () => {
    expect(tokenize('ma ˥˩ pa', punctCfg)).toEqual([
      { text: 'ma', begin: 0, end: 2 },
      { text: '˥˩', begin: 3, end: 5 },
      { text: 'pa', begin: 6, end: 8 },
    ]);
    expect(tokenize('ma˥˩ pa꜒.', punctCfg)).toEqual([
      { text: 'ma˥˩', begin: 0, end: 4 },
      { text: 'pa꜒', begin: 5, end: 8 },
    ]);
    expect(tokenize('👍🏽 ok 🏽', punctCfg)).toEqual([
      { text: '👍🏽', begin: 0, end: 2 },
      { text: 'ok', begin: 3, end: 5 },
      { text: '🏽', begin: 6, end: 7 },
    ]);
  });

  it('blacklist mode skips blacklisted break chars too', () => {
    const cfg = { type: 'blacklist', blacklist: ['|'] };
    expect(tokenize('a|b', cfg)).toEqual([
      { text: 'a', begin: 0, end: 1 },
      { text: 'b', begin: 2, end: 3 },
    ]);
  });
});

// The token-boundary rule is not \p{P} alone: it is generated
// (tools/punctuationClasses.mjs) as \p{P} and 24 Latin-1 symbols. These pin
// the parts that a plausible "cleanup" would silently change.
describe('isUnicodePunctuation', () => {
  it('breaks on ordinary punctuation', () => {
    for (const c of ['.', ',', '!', '?', ';', ':', '-', '(', ')', '«', '¿', '।']) {
      expect(isUnicodePunctuation(c)).toBe(true);
    }
  });

  it('breaks on the keyboard symbols too, which \\p{P} alone would drop', () => {
    // 24 characters hang on this. "=" is the clitic marker, so losing it would
    // change how every document tokenizes.
    for (const c of ['=', '+', '<', '>', '$', '^', '`', '|', '~', '¢', '£', '¥']) {
      expect(isUnicodePunctuation(c)).toBe(true);
    }
  });

  it('breaks on all of \\p{P} at the pinned Unicode, the class being generated', () => {
    // U+061D Arabic End of Text Mark (Unicode 14), U+111CD Sharada Sutra Mark
    // and U+11F43 Kawi Danda (Unicode 15) were missing from the old
    // hand-kept snapshot.
    for (const c of ['\u061D', '\u{111CD}', '\u{11F43}']) {
      expect(isUnicodePunctuation(c)).toBe(true);
    }
  });

  it('does not break on letters, digits or whitespace', () => {
    for (const c of ['a', 'Z', 'ß', 'д', '漢', '5', ' ']) {
      expect(isUnicodePunctuation(c)).toBe(false);
    }
  });

  it('does not break on a combining mark or a letter, whatever the script', () => {
    // U+111C9 (Sharada Sandhi Mark, Mn) and U+111DA (Sharada Ekam, Lo) were
    // both in the class. A combining mark cannot stand alone as punctuation,
    // and eslint's no-misleading-character-class is what caught it.
    expect(isUnicodePunctuation('\u{111C9}')).toBe(false);
    expect(isUnicodePunctuation('\u{111DA}')).toBe(false);
    expect(isUnicodePunctuation('́')).toBe(false); // combining acute
  });

  it('rejects anything that is not exactly one code point', () => {
    expect(isUnicodePunctuation('')).toBe(false);
    expect(isUnicodePunctuation('..')).toBe(false);
    expect(isUnicodePunctuation(null)).toBe(false);
  });
});

const surfaces = (text, words) => {
  const cps = [...text];
  for (const w of words) expect(cps.slice(w.begin, w.end).join('')).toBe(w.text);
  return words.map((w) => w.text);
};

describe('an explicit list with a letter in it', () => {
  it('cuts no word that holds the letter, and makes no word of the letter alone', () => {
    const cfg = { type: 'blacklist', blacklist: ['.', ',', 'x'] };
    const text = 'the text next x box, x.';
    expect(surfaces(text, tokenize(text, cfg))).toEqual(['the', 'text', 'next', 'box']);
  });

  it('counts in code points, and keeps a combining mark in its word', () => {
    const cfg = { type: 'blacklist', blacklist: ['\u{1d465}', '\u0301'] };
    const text = '\u{1d465}y \u{1d465} q\u0301a';
    expect(tokenize(text, cfg)).toEqual([
      { text: '\u{1d465}y', begin: 0, end: 2 },
      { text: 'q\u0301a', begin: 5, end: 8 },
    ]);
  });
});

describe('characters that show nothing', () => {
  const rlm = '\u200f';
  it('makes no word of a direction mark with no letter beside it, and keeps one in its word', () => {
    for (const cfg of [null, { type: 'unicodePunctuation', whitelist: [] }]) {
      const text = `\u0647\u0630\u0627 \u0643\u062a\u0627\u0628.${rlm} \u202b ${rlm}\u0642\u0644\u0645`;
      expect(surfaces(text, tokenize(text, cfg))).toEqual([
        '\u0647\u0630\u0627',
        '\u0643\u062a\u0627\u0628',
        `${rlm}\u0642\u0644\u0645`,
      ]);
      const paris = `\u05e4 (Paris)${rlm} \u05d1`;
      expect(surfaces(paris, tokenize(paris, cfg))).toEqual(['\u05e4', 'Paris', '\u05d1']);
    }
  });

  it('makes a word of a format character that is drawn', () => {
    expect(surfaces('a \u0600', tokenize('a \u0600', null))).toEqual(['a', '\u0600']);
  });
});

describe('findUntokenizedRanges with sentences', () => {
  it('cuts every range where a sentence begins', () => {
    const text = '\u{20000}\u597d\u4e16\u754c foo';
    const sentences = [
      { begin: 0, end: 2 },
      { begin: 2, end: 5 },
      { begin: 5, end: 8 },
    ];
    expect(findUntokenizedRanges(text, [], sentences)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 5 },
      { start: 5, end: 8 },
    ]);
    expect(
      findUntokenizedRanges(
        text,
        [
          { begin: 1, end: 3 },
          { begin: 5, end: 6 },
        ],
        sentences,
      ),
    ).toEqual([
      { start: 0, end: 1 },
      { start: 3, end: 5 },
      { start: 6, end: 8 },
    ]);
  });
});

describe('a long text', () => {
  it('is checked and cut into lines without copying it per word', () => {
    const line = '\u{1d465}y e\u0301a \u0643\u062a\u0627\u0628';
    const text = Array(6000).fill(line).join('\n');
    const words = tokenize(text, null);
    const lineLength = [...line].length + 1;
    const begun = performance.now();
    expect(validateTokenization(words, text).isValid).toBe(true);
    const lines = lineSentenceRanges(text);
    // A copy of the text per word takes some 30 s here, one pass under 0.1 s.
    expect(performance.now() - begun).toBeLessThan(3000);
    expect(words).toHaveLength(18000);
    expect(lines).toHaveLength(6000);
    expect(lines[4000]).toEqual({ begin: 4000 * lineLength, end: 4001 * lineLength });
    expect(lines[5999].end).toBe([...text].length);
  });
});
