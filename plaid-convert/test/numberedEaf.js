// A file of the shape ELAN makes when it imports a FLEx text, made up by
// hand with invented words: the top tier holds only each sentence's number,
// with no tier of the sentence text. Under it, by Time_Subdivision, the
// words, under them the morphemes by Symbolic_Subdivision, the morphemes'
// glosses and the words' parts of speech by Symbolic_Association, and the
// translation under the top tier.
//
// The slots are laid out as such a file lays them out: each sentence's two
// timed slots first, then its words' unaligned slots, so the last word of a
// sentence starts at a slot listed after the slot it ends at.

/** The tiers' names. */
export const NUMBERED = Object.freeze({
  number: 'A_phrase-segnum-en',
  translation: 'A_phrase-gls-en',
  words: 'A_word-txt-qaa',
  pos: 'A_word-pos-en',
  morphemes: 'A_morph-txt-qaa',
  glosses: 'A_morph-gls-en',
});

/**
 * The sentences: each its number, its translation, its times and its words,
 * each word `[form, part of speech, [[morpheme, gloss]]]`.
 */
export const NUMBERED_SENTENCES = Object.freeze([
  {
    number: '1',
    translation: 'the houses are near',
    begin: 0,
    end: 1500,
    words: [
      [
        'tavi',
        'n',
        [
          ['tav', 'house'],
          ['-i', 'PL'],
        ],
      ],
      ['moku', 'v', [['moku', 'be.near']]],
      ['ren', 'adv', [['ren', 'here']]],
    ],
  },
  {
    number: '2',
    translation: 'we see houses',
    begin: 1500,
    end: 2600,
    words: [
      [
        'suli',
        'v',
        [
          ['su', 'see'],
          ['-li', '1PL'],
        ],
      ],
      [
        'tavi',
        'n',
        [
          ['tav', 'house'],
          ['-i', 'PL'],
        ],
      ],
    ],
  },
]);

/** The .eaf, as text. */
export function numberedEaf() {
  const T = NUMBERED;
  const slots = [];
  const slot = (ms) => {
    slots.push(ms);
    return `ts${slots.length}`;
  };
  const phrases = [];
  const words = [];
  const translations = [];
  const pos = [];
  const morphs = [];
  const glosses = [];
  const ref = (id, of, value, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const timed = (id, a, b, value) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${a}" TIME_SLOT_REF2="${b}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  NUMBERED_SENTENCES.forEach((s, i) => {
    const p = `p${i + 1}`;
    // The sentence's two timed slots, then one unaligned slot between each
    // two words: the last word goes from the last of those to the
    // sentence's end, listed before it.
    const begin = slot(s.begin);
    const end = slot(s.end);
    const inner = s.words.slice(1).map(() => slot(null));
    const edges = [begin, ...inner, end];
    phrases.push(timed(p, begin, end, s.number));
    translations.push(ref(`${p}t`, p, s.translation));
    s.words.forEach(([form, part, parts], j) => {
      const w = `${p}w${j + 1}`;
      words.push(timed(w, edges[j], edges[j + 1], form));
      pos.push(ref(`${w}p`, w, part));
      parts.forEach(([m, g], k) => {
        const id = `${w}m${k + 1}`;
        morphs.push(ref(id, w, m, k ? `${w}m${k}` : null));
        glosses.push(ref(`${id}g`, id, g));
      });
    });
  });
  const tier = (id, type, parent, anns) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${anns.join('')}</TIER>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="ts${i + 1}"${v == null ? '' : ` TIME_VALUE="${v}"`}/>`).join('')}</TIME_ORDER>
${tier(T.number, 'segnum', null, phrases)}
${tier(T.translation, 'gls', T.number, translations)}
${tier(T.words, 'txt', T.number, words)}
${tier(T.pos, 'gls', T.words, pos)}
${tier(T.morphemes, 'morph', T.words, morphs)}
${tier(T.glosses, 'gls', T.morphemes, glosses)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="segnum" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="txt" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="morph" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="gls" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
}
