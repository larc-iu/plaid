// RP20 H3 and H4 on the real files' shapes (tier names, types and their
// counts per sentence as in the files, synthetic text): sign glosses
// on top tiers beside each speaker's translation, a few a little outside
// it (SSLC01_003), and a word tier at the foot of a chain of time
// subdivisions (RINCO's news, inton-news-r--v1-AD5a).
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { matchMediaFiles } from './buildDocuments.js';
import { sessionBuild, sessionProblems } from './session.js';
import { addFiles, BECOMES as B, rowsOf, setRow, startTable, tableSession } from './table.js';

// An .eaf from tiers `{id, type, parent, participant, anns: [[value, b, e]]}`,
// a Time_Subdivision child's annotations given by times as well.
const eafOf = (tiers, types) => {
  const slots = new Map();
  const slot = (ms) => {
    if (!slots.has(ms)) slots.set(ms, `t${slots.size}`);
    return slots.get(ms);
  };
  let n = 0;
  const body = tiers
    .map(
      (x) =>
        `<TIER TIER_ID="${x.id}" LINGUISTIC_TYPE_REF="${x.type}"${x.parent ? ` PARENT_REF="${x.parent}"` : ''}${x.participant ? ` PARTICIPANT="${x.participant}"` : ''}>${x.anns
          .map(
            ([v, b, e]) =>
              `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${++n}" TIME_SLOT_REF1="${slot(b)}" TIME_SLOT_REF2="${slot(e)}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
          )
          .join('')}</TIER>`,
    )
    .join('\n');
  const order = [...slots].sort((a, b) => a[0] - b[0]);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${order.map(([ms, id]) => `<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${ms}"/>`).join('')}</TIME_ORDER>
${body}
${types}
</ANNOTATION_DOCUMENT>`;
};

const tableOf = (xml, name) => addFiles(startTable(), [readEaf(xml, name, { structural: true })]);
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const set = (t, label, becomes) => {
  expect(row(t, label).choices).toContain(becomes);
  return setRow(t, row(t, label).key, { becomes });
};
const build = (t) => {
  const s = tableSession(t);
  expect(sessionProblems(s)).toEqual([]);
  return { s, doc: sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents[0] };
};

describe('SSLC01_003’s sign glosses beside the translations (RP20 H3)', () => {
  // Each speaker's translations, and their glosses: six to a sentence, the
  // last of every fifth sentence past its end, as some are in the file.
  const sslc = () => {
    const tiers = [];
    for (const [sp, who, at] of [
      ['S1', 'S001', 0],
      ['S2', 'S002', 100_000],
    ]) {
      const tr = [];
      const gl = [];
      for (let i = 0; i < 10; i += 1) {
        const b = at + i * 4000;
        tr.push([`mening ${i}`, b, b + 3000]);
        for (let k = 0; k < 6; k += 1) {
          const late = k === 5 && i % 5 === 0;
          gl.push([
            `TECKEN${i}-${k}`,
            b + k * 450 + (late ? 700 : 0),
            b + k * 450 + (late ? 1300 : 400),
          ]);
        }
      }
      tiers.push({ id: `Översättning ${sp}`, type: 'top', participant: who, anns: tr });
      tiers.push({ id: `Glosa_DH ${sp}`, type: 'top', participant: who, anns: gl });
    }
    return eafOf(tiers, '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>');
  };

  it('offers the glosses as Words, and names those in no translation', () => {
    let t = tableOf(sslc(), 'SSLC01_003_UD.eaf');
    t = set(t, 'Översättning S1', B.SENTENCES);
    t = set(t, 'Översättning S2', B.SENTENCES);
    t = set(t, 'Glosa_DH S1', B.WORDS);
    t = set(t, 'Glosa_DH S2', B.WORDS);
    const { s, doc } = build(t);
    expect(doc.sentences).toHaveLength(20);
    expect(doc.words).toHaveLength(116);
    expect(s.timesStray.map((x) => [x.id, x.values])).toEqual([
      ['Glosa_DH S1', 2],
      ['Glosa_DH S2', 2],
    ]);
  });
});

describe('the news file’s Word tier under a chain of subdivisions (RP20 H4)', () => {
  const news = () => {
    const utt = [];
    const acc = [];
    const ip = [];
    const wd = [];
    for (let i = 0; i < 4; i += 1) {
      const b = i * 3000;
      utt.push([`utt ${i}`, b, b + 3000]);
      acc.push([`H* L%`, b, b + 3000]);
      ip.push(['ip', b, b + 1500], ['ip', b + 1500, b + 3000]);
      for (let k = 0; k < 6; k += 1) wd.push([`w${i}${k}`, b + k * 500, b + k * 500 + 500]);
    }
    return eafOf(
      [
        { id: 'Paragraph', type: 'top', anns: [['para', 0, 12000]] },
        { id: 'Utterance', type: 'sub', parent: 'Paragraph', anns: utt },
        { id: 'Accent', type: 'sub', parent: 'Utterance', anns: acc },
        { id: 'Int-phrase', type: 'sub', parent: 'Accent', anns: ip },
        { id: 'Word', type: 'sub', parent: 'Int-phrase', anns: wd },
      ],
      `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
<CONSTRAINT STEREOTYPE="Time_Subdivision"/>`,
    );
  };

  for (const accent of [B.ON_SENTENCE, B.OUT]) {
    it(`may be the words of the utterances, Accent set to ${accent}`, () => {
      let t = tableOf(news(), 'inton-news-r--v1-AD5a.eaf');
      t = set(t, 'Utterance', B.SENTENCES);
      t = set(t, 'Accent', accent);
      t = set(t, 'Int-phrase', B.OUT);
      t = set(t, 'Word', B.WORDS);
      const { doc } = build(t);
      expect(doc.sentences).toHaveLength(4);
      expect(doc.words).toHaveLength(24);
    });
  }
});

describe('a second gloss tier on the very times of the signs (RP20 H5, LSE’s shape)', () => {
  const lse = () => {
    const ref = [];
    const md = [];
    const rd = [];
    for (let i = 0; i < 3; i += 1) {
      const b = i * 3000;
      ref.push([`${i + 1}`, b, b + 2500]);
      for (let k = 0; k < 4; k += 1) {
        md.push([`SEÑA${i}${k}`, b + k * 600, b + k * 600 + 500]);
        rd.push([`SIGN${i}${k}`, b + k * 600, b + k * 600 + 500]);
      }
    }
    return eafOf(
      [
        { id: 'Ref', type: 'top', anns: ref },
        { id: 'MD_Glosa', type: 'top', anns: md },
        { id: 'RD_Gloss', type: 'top', anns: rd },
      ],
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>',
    );
  };

  it('is offered On every word once the signs are the words, and Words no more', () => {
    let t = tableOf(lse(), 'BL-FRE_z.eaf');
    t = set(t, 'Ref', B.SENTENCES);
    t = set(t, 'MD_Glosa', B.WORDS);
    expect(row(t, 'RD_Gloss').choices).not.toContain(B.WORDS);
    t = set(t, 'RD_Gloss', B.ON_WORD);
    const { doc } = build(t);
    expect(doc.words).toHaveLength(12);
    expect(doc.words[0].fields).toMatchObject({ RD_Gloss: 'SIGN00' });
  });
});
