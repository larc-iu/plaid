import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { BECOMES, withSpeaker } from './settings.js';
import { firstWith, openingOf, openings, sentencesOf, stretchOf } from './stretch.js';

const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const timed = (id, s1, s2, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const file = (slots, tiers) =>
  readEaf(
    `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${Object.entries(slots)
      .map(
        ([id, ms]) => `<TIME_SLOT TIME_SLOT_ID="${id}"${ms == null ? '' : ` TIME_VALUE="${ms}"`}/>`,
      )
      .join('')}</TIME_ORDER>
${tiers}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
    'f.eaf',
  );

// Three sentences: one word, three words with a translation, three words
// with a translation and a note.
const THREE = file(
  { t1: 1000, t2: 2000, t3: 3000, t4: 4000 },
  `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a2', 't2', 't3', 'b c d')}${timed('a1', 't1', 't2', 'a')}${timed('a3', 't3', 't4', 'e f g')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 'a1', 'a')}${ref('w2', 'a2', 'b')}${ref('w3', 'a2', 'c', 'w2')}${ref('w4', 'a2', 'd', 'w3')}${ref('w5', 'a3', 'e')}${ref('w6', 'a3', 'f', 'w5')}${ref('w7', 'a3', 'g', 'w6')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f2', 'a2', 'B C D')}${ref('f3', 'a3', 'E F G')}</TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('n3', 'a3', 'note')}</TIER>`,
);

describe('a stretch', () => {
  it('counts no blank sentence with nothing under it, as the import skips it', () => {
    const f = file(
      { t1: 0, t2: 1000, t3: 2000, t4: 3000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'a')}${timed('a2', 't2', 't3', '')}${timed('a3', 't3', 't4', ' ')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 'a1', 'a')}${ref('w2', 'a3', 'b')}</TIER>`,
    );
    // a2 is blank with nothing under it, a3 blank with a word under it.
    expect(sentencesOf(f, ['tx']).map((s) => s.id)).toEqual(['a1', 'a3']);
  });

  it('holds the sentences in time order, and each tier’s annotations along it', () => {
    const sentences = sentencesOf(THREE, ['tx']);
    expect(sentences.map((s) => s.id)).toEqual(['a1', 'a2', 'a3']);
    const s = stretchOf(THREE, sentences[1]);
    expect(s).toMatchObject({ begin: 2000, end: 3000 });
    expect(s.tiers.tx).toEqual([{ id: 'a2', value: 'b c d', from: 0, to: 1 }]);
    // Words share out their sentence's span, a translation takes it whole.
    expect(s.tiers.wd.map((a) => [a.value, +a.from.toFixed(3), +a.to.toFixed(3)])).toEqual([
      ['b', 0, 0.333],
      ['c', 0.333, 0.667],
      ['d', 0.667, 1],
    ]);
    expect(s.tiers.ft).toEqual([{ id: 'f2', value: 'B C D', from: 0, to: 1 }]);
    expect(s.tiers.nt).toBeUndefined();
  });

  it('of a sentence with no times holds what refers to it, over the whole width', () => {
    const f = file(
      { t1: null, t2: null },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'x y')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 'a1', 'x')}${ref('w2', 'a1', 'y', 'w1')}</TIER>`,
    );
    const [s] = sentencesOf(f, ['tx']);
    expect(s.begin).toBeNull();
    expect(stretchOf(f, s).tiers.wd.map((a) => [a.value, a.from, a.to])).toEqual([
      ['x', 0, 0.5],
      ['y', 0.5, 1],
    ]);
  });
});

describe('a stretch, as RP37 to RP40 found it', () => {
  it('holds a tier named constructor, or any word an object has', () => {
    const f = file(
      { t1: 0, t2: 1000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'a')}</TIER>
<TIER TIER_ID="constructor" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('c1', 'a1', 'C')}</TIER>
<TIER TIER_ID="toString" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('s1', 'a1', 'S')}</TIER>`,
    );
    const { tiers } = stretchOf(f, sentencesOf(f, ['tx'])[0]);
    expect(tiers.constructor).toEqual([{ id: 'c1', value: 'C', from: 0, to: 1 }]);
    expect(tiers.toString).toEqual([{ id: 's1', value: 'S', from: 0, to: 1 }]);
  });

  it('draws every annotation that overlaps it, those that start before it too, and a point on its end', () => {
    const f = file(
      { t1: 0, t2: 1000, t3: 2000, t4: 500, t5: 1500, t6: 2000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'a')}${timed('a2', 't2', 't3', 'b')}</TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="utt">${timed('n1', 't4', 't5', 'over both')}</TIER>
<TIER TIER_ID="pt" LINGUISTIC_TYPE_REF="utt">${timed('p1', 't6', 't6', 'point')}</TIER>`,
    );
    const second = stretchOf(f, sentencesOf(f, ['tx'])[1]);
    expect(second.tiers.nt).toEqual([{ id: 'n1', value: 'over both', from: 0, to: 0.5 }]);
    expect(second.tiers.pt).toEqual([{ id: 'p1', value: 'point', from: 1, to: 1 }]);
  });
});

describe('a sentence associated with a timed parent', () => {
  it('is drawn on its parent’s times, with the tiers under the parent beside it (RP38 M6)', () => {
    const f = file(
      { t1: 1000, t2: 2000 },
      `<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="utt">${timed('r1', 't1', 't2', '0001')}</TIER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="ref">${ref('s1', 'r1', 'x y')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="ref">${ref('w1', 'r1', 'x')}${ref('w2', 'r1', 'y', 'w1')}</TIER>`,
    );
    const [s] = sentencesOf(f, ['tx']);
    expect([s.begin, s.end]).toEqual([1000, 2000]);
    const { tiers } = stretchOf(f, s);
    expect(tiers.wd.map((a) => [a.value, a.from, a.to])).toEqual([
      ['x', 0, 0.5],
      ['y', 0.5, 1],
    ]);
  });
});

describe('a stretch with no times, under an untimed parent', () => {
  it('draws the parent the sentence refers to as well as what refers to it (RP37 M2)', () => {
    const f = file(
      { t1: null, t2: null },
      `<TIER TIER_ID="id" LINGUISTIC_TYPE_REF="utt">${timed('i1', 't1', 't2', '0001')}</TIER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="id">${ref('u1', 'i1', 'x y')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'u1', 'x')}${ref('w2', 'u1', 'y', 'w1')}</TIER>`,
    );
    const [s] = sentencesOf(f, ['utt']);
    const { tiers } = stretchOf(f, s);
    expect(tiers.id).toEqual([{ id: 'i1', value: '0001', from: 0, to: 1 }]);
    expect(tiers.wd.map((a) => a.value)).toEqual(['x', 'y']);
  });
});

describe('words on unaligned slots', () => {
  it('share their sentence’s time evenly, as ELAN draws them, wherever TIME_ORDER lists the slots', () => {
    // FLEx's ELAN export: the inner slots listed after the sentence's end.
    const f = file(
      { t1: 0, t2: 900, t3: null, t4: null, t5: 900 },
      [
        `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'a b c')}</TIER>`,
        `<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="timesub" PARENT_REF="tx">${timed('w1', 't1', 't3', 'a')}${timed('w2', 't3', 't4', 'b')}${timed('w3', 't4', 't2', 'c')}</TIER>`,
      ].join('\n'),
    );
    const [sentence] = sentencesOf(f, ['tx']);
    const words = stretchOf(f, sentence).tiers.wd.map((w) => [w.value, w.from, w.to]);
    expect(words.map(([v, from, to]) => [v, +from.toFixed(3), +to.toFixed(3)])).toEqual([
      ['a', 0, 0.333],
      ['b', 0.333, 0.667],
      ['c', 0.667, 1],
    ]);
  });
});

describe('the opening stretch', () => {
  it('is the first of three words or more where the most tiers have something', () => {
    const sentences = sentencesOf(THREE, ['tx']);
    expect(openingOf(THREE, sentences)).toBe(2);
  });

  it('is the first with the most tiers where none has three words', () => {
    const f = file(
      { t1: 0, t2: 1000, t3: 2000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'a')}${timed('a2', 't2', 't3', 'b')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f2', 'a2', 'B')}</TIER>`,
    );
    expect(openingOf(f, sentencesOf(f, ['tx']))).toBe(1);
  });

  it('counts only the sentence’s own speaker, so a pause over another’s talk is not it', () => {
    // A's pause runs over all of B's talk, B's second sentence has three
    // words and a translation.
    const speaker = (p, body) => body.replaceAll('<TIER ', `<TIER PARTICIPANT="${p}" `);
    const f = file(
      { t0: 0, t1: 1000, t2: 2000, t3: 3000, t9: 9000 },
      speaker(
        'A',
        `<TIER TIER_ID="tx@A" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't0', 't9', '&lt;p:&gt;')}</TIER>
<TIER TIER_ID="wd@A" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx@A">${ref('aw1', 'a1', '&lt;p:&gt;')}</TIER>`,
      ) +
        speaker(
          'B',
          `<TIER TIER_ID="tx@B" LINGUISTIC_TYPE_REF="utt">${timed('b1', 't1', 't2', 'x')}${timed('b2', 't2', 't3', 'b c d')}</TIER>
<TIER TIER_ID="wd@B" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx@B">${ref('bw1', 'b1', 'x')}${ref('bw2', 'b2', 'b')}${ref('bw3', 'b2', 'c', 'bw2')}${ref('bw4', 'b2', 'd', 'bw3')}</TIER>
<TIER TIER_ID="ft@B" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx@B">${ref('bf2', 'b2', 'B C D')}</TIER>`,
        ),
    );
    const sentences = sentencesOf(f, ['tx@A', 'tx@B']);
    expect(sentences[openingOf(f, sentences)].value).toBe('b c d');
  });

  it('reads each tier’s speaker as assigned, name@speaker first', () => {
    // A note of no speaker in the time of Ben's sentence counts for Ben only
    // once it is given Ben as its speaker.
    const f = file(
      { t0: 0, t1: 1000, t2: 2000, t3: 3000 },
      `<TIER TIER_ID="tx@Ana" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't0', 't1', 'a b c')}</TIER>
<TIER TIER_ID="tx@Ben" LINGUISTIC_TYPE_REF="utt">${timed('b1', 't2', 't3', 'd e f')}</TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="utt">${timed('n1', 't2', 't3', 'note')}</TIER>`,
    );
    const sentences = sentencesOf(f, ['tx@Ana', 'tx@Ben']);
    expect(openingOf(f, sentences)).toBe(0);
    const settings = new Map([
      ['nt', withSpeaker({ becomes: BECOMES.ON_SENTENCE, field: 'nt' }, 'nt', 'Ben')],
    ]);
    expect(openingOf(f, sentences, settings)).toBe(1);
  });

  it('is a sentence of three to eight words where there is one, though a longer has more tiers', () => {
    const long = 'a b c d e f g h i';
    const f = file(
      { t1: 0, t2: 1000, t3: 2000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', long)}${timed('a2', 't2', 't3', 'b c d')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 'a1', 'A')}</TIER>`,
    );
    expect(openingOf(f, sentencesOf(f, ['tx']))).toBe(1);
    // With none that short, the longer.
    const g = file(
      { t1: 0, t2: 1000, t3: 2000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', long)}${timed('a2', 't2', 't3', 'b')}</TIER>`,
    );
    expect(openingOf(g, sentencesOf(g, ['tx']))).toBe(0);
  });

  it('reads the words from the tiers alone: an id sentence opens on the speech its text tier holds, never a pause', () => {
    // As DoReCo writes it: ref is an id, tx under it one text, wd its words
    // (whatever they are set to), ft a translation, the first two pauses.
    const P = '&lt;p:&gt;';
    const words = (s, list) =>
      list.map((w, i) => ref(`${s}w${i}`, `${s}x`, w, i ? `${s}w${i - 1}` : null)).join('');
    const SENT = [
      ['s1', P, P],
      ['s2', P, P],
      ['s3', 'ka mi lo ta', 'we went home then'],
    ];
    const f = file(
      { t0: 0, t1: 1000, t2: 2000, t3: 3000 },
      `<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="utt">${SENT.map(([id], i) => timed(id, `t${i}`, `t${i + 1}`, `000${i + 1}_DoReCo_x`)).join('')}</TIER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="ref">${SENT.map(([id, tx]) => ref(`${id}x`, id, tx)).join('')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${SENT.map(([id, tx]) => words(id, tx.split(' '))).join('')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="ref">${SENT.map(([id, , ft]) => ref(`${id}f`, id, ft)).join('')}</TIER>`,
    );
    const sentences = sentencesOf(f, ['ref']);
    expect(openingOf(f, sentences)).toBe(2);
    expect(openings(f, sentences)).toEqual([false, false, true]);
  });

  it('counts no word the ignored-tokens rule skips, such as punctuation alone', () => {
    const f = file(
      { t1: 0, t2: 1000, t3: 2000 },
      `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'a . ,')}${timed('a2', 't2', 't3', 'b c d')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 'a1', 'A')}</TIER>`,
    );
    expect(openingOf(f, sentencesOf(f, ['tx']))).toBe(1);
  });

  it('for a tier is the first where the tier has something', () => {
    const sentences = sentencesOf(THREE, ['tx']);
    expect(firstWith(THREE, sentences, ['ft'])).toBe(1);
    expect(firstWith(THREE, sentences, ['nt'])).toBe(2);
    expect(firstWith(THREE, sentences, ['none'])).toBe(-1);
  });
});
