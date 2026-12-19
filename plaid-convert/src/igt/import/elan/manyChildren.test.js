import { describe, it, expect } from 'vitest';
import { readEaf } from './readEaf.js';
import { compareSchemas, ROLES } from './schema.js';
import { buildElanDocuments } from './buildDocuments.js';

// One sentence that holds more words than the engine takes as the arguments
// of one call. Reading it once failed with "Maximum call stack size exceeded".

const N = 200000;

/** An .eaf of one sentence with N words, on a word tier of `constraint`. */
function oneSentence(constraint) {
  const timed = constraint !== 'Symbolic_Subdivision';
  const slots = ['<TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/>'];
  const words = [];
  for (let i = 0; i < N; i += 1) {
    if (timed) {
      slots.push(`<TIME_SLOT TIME_SLOT_ID="w${i}" TIME_VALUE="${i}"/>`);
      const end = i + 1 < N ? `w${i + 1}` : 'ts2';
      words.push(
        `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${i}" TIME_SLOT_REF1="w${i}" TIME_SLOT_REF2="${end}"><ANNOTATION_VALUE>w</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
      );
    } else {
      const prev = i ? ` PREVIOUS_ANNOTATION="a${i - 1}"` : '';
      words.push(
        `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a${i}" ANNOTATION_REF="s"${prev}><ANNOTATION_VALUE>w</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      );
    }
  }
  slots.push(`<TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="${N}"/>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.join('')}</TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>${Array(N).fill('w').join(' ')}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="wd" PARENT_REF="tx">${words.join('')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="wd" TIME_ALIGNABLE="${timed}" CONSTRAINTS="${constraint}"/>
</ANNOTATION_DOCUMENT>`;
}

const read = (constraint) => {
  const parsed = [readEaf(oneSentence(constraint), 'big.eaf')];
  const { nodes } = compareSchemas(parsed);
  // The sentences, and the word tier the words, whichever way it is tied to
  // its sentence.
  const roles = { 'tx:utt': ROLES.UTTERANCE, 'tx:utt/wd:wd': ROLES.WORD };
  return buildElanDocuments(parsed, nodes, roles).documents[0];
};

// Each read takes about 3 s alone, so vitest's 5 s limit failed it under a
// loaded machine. What it guards is the engine's stack, not the time: the
// limit is 60 s, which a read slower by a power of N (minutes at this size)
// still fails.
describe('an ELAN sentence of 200,000 words', () => {
  for (const constraint of ['Symbolic_Subdivision', 'Included_In']) {
    it(`reads, on a ${constraint} word tier`, { timeout: 60_000 }, () => {
      const doc = read(constraint);
      expect(doc.sentences).toHaveLength(1);
      expect(doc.words).toHaveLength(N);
      expect(doc.words.at(-1)).toMatchObject({ begin: 2 * N - 2, end: 2 * N - 1 });
    });
  }
});
