// The owner's ruling of 2026-12-19 after RP18 H2 and H3: one line lists
// each speaker read from the text after "@" in a tier name. Unticked, every
// tier with that ending is read by its whole name, of no speaker, in every
// pattern; the rows keep their settings, lapsed where no longer offered, and the import
// honours it. Synthetic files of the hunter's shapes.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { matchMediaFiles } from './buildDocuments.js';
import { sessionBuild, sessionProblems } from './session.js';
import {
  addFiles,
  BECOMES as B,
  BY,
  rowsOf,
  setRow,
  setSpeakerFromName,
  speakersFromNames,
  startTable,
  tableSession,
} from './table.js';

// An .eaf of top tiers `[id, [[value, begin, end]]]` and symbolic children
// `[id, parent, [value per parent annotation]]`.
const eaf = (tops, kids = []) => {
  let slot = 0;
  let ann = 0;
  const slots = [];
  const tiers = tops.map(([id, anns]) => {
    const body = anns
      .map(([v, b, e]) => {
        slots.push([++slot, b], [++slot, e]);
        return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${++ann}" TIME_SLOT_REF1="ts${slot - 1}" TIME_SLOT_REF2="ts${slot}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
      })
      .join('');
    return {
      id,
      first: ann - anns.length + 1,
      xml: `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${body}</TIER>`,
    };
  });
  const kidXml = kids.map(([id, parent, values]) => {
    const p = tiers.find((x) => x.id === parent);
    const body = values
      .map(
        (v, i) =>
          `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a${++ann}" ANNOTATION_REF="a${p.first + i}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      )
      .join('');
    return `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="sym" PARENT_REF="${parent}">${body}</TIER>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map(([i, v]) => `<TIME_SLOT TIME_SLOT_ID="ts${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${tiers.map((x) => x.xml).join('\n')}
${kidXml.join('\n')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sym" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<CONSTRAINT STEREOTYPE="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

const tableOf = (files) =>
  addFiles(
    startTable(),
    files.map(([name, xml]) => readEaf(xml, name, { structural: true })),
  );
const rows = (t, label) => rowsOf(t).filter((r) => r.label === label);
const build = (t) => {
  const s = tableSession(t);
  expect(sessionProblems(s)).toEqual([]);
  return sessionBuild(s, { media: matchMediaFiles(s.files, []) });
};

const twoSpeakers = eaf([
  ['utt@Maria', [['hola', 0, 1000]]],
  ['utt@Juan', [['buenas', 1200, 2000]]],
]);
const langAt = eaf(
  [
    [
      'text@en',
      [
        ['the dog', 0, 1000],
        ['barks', 1200, 2000],
      ],
    ],
  ],
  [['free@en', 'text@en', ['el perro', 'ladra']]],
);

describe('speakers read from tier names', () => {
  it('lists every speaker once, of every file and pattern, a second tier of one too (RP18 H3)', () => {
    const t = tableOf([
      ['two.eaf', twoSpeakers],
      ['lang.eaf', langAt],
    ]);
    expect(speakersFromNames(t)).toEqual([
      { speaker: 'Juan', on: true },
      { speaker: 'Maria', on: true },
      { speaker: 'en', on: true },
    ]);
  });

  it('unticked, the import reads the tiers with no speaker (RP18 H2)', () => {
    let t = tableOf([['two.eaf', twoSpeakers]]);
    t = setSpeakerFromName(t, 'Maria', false);
    t = setSpeakerFromName(t, 'Juan', false);
    for (const r of rowsOf(t)) t = setRow(t, r.key, { becomes: B.SENTENCES });
    const [doc] = build(t).documents;
    expect(doc.sentences).toHaveLength(2);
    expect(doc.sentences.map((x) => x.speaker ?? null)).toEqual([null, null]);
    expect(doc.speakers ?? []).toEqual([]);
  });

  it('unticked after the rows are set, keeps their settings and who set them (RP18 H2, H3)', () => {
    let t = tableOf([['lang.eaf', langAt]]);
    t = setRow(t, rows(t, 'text')[0].key, { becomes: B.SENTENCES }, { by: BY.ASSISTANT });
    t = setRow(t, rows(t, 'free')[0].key, { becomes: B.ON_SENTENCE });
    t = setSpeakerFromName(t, 'en', false);
    expect(speakersFromNames(t)).toEqual([{ speaker: 'en', on: false }]);
    expect(rows(t, 'text@en')[0]).toMatchObject({ becomes: B.SENTENCES, by: BY.ASSISTANT });
    expect(rows(t, 'free@en')[0]).toMatchObject({ becomes: B.ON_SENTENCE, by: BY.PERSON });
    const [doc] = build(t).documents;
    expect(doc.sentences.map((x) => [x.speaker ?? null, Object.values(x.fields)])).toEqual([
      [null, ['el perro']],
      [null, ['ladra']],
    ]);
    t = setSpeakerFromName(t, 'en', true);
    expect(rows(t, 'text')[0].becomes).toBe(B.SENTENCES);
  });

  it('unticked, a person’s setting the row no longer offers is lapsed, shown and counted, never cleared (REV R7-L2)', () => {
    // The reviewer's b3.eaf: Ana's comment inside Ben's turn.
    const b3 = eaf([
      [
        'tx@Ana',
        [
          ['hola Ben', 500, 2000],
          ['bien', 4500, 5500],
        ],
      ],
      ['tx@Ben', [['como estas Ana', 2500, 4000]]],
      ['com@Ana', [['ana laughs', 3000, 3500]]],
    ]);
    let t = tableOf([['b3.eaf', b3]]);
    t = setRow(t, rows(t, 'com')[0].key, { becomes: B.SENTENCES });
    t = setRow(t, rows(t, 'tx')[0].key, { becomes: B.WORDS });
    t = setSpeakerFromName(t, 'Ben', false);
    const [tx] = rows(t, 'tx');
    expect(tx.choices).not.toContain(B.WORDS);
    expect(tx).toMatchObject({ becomes: null, lapsed: true });
    expect(rows(t, 'tx@Ben')[0]).toMatchObject({ becomes: B.WORDS, by: BY.PERSON });
    // Ticked again, the setting is back.
    t = setSpeakerFromName(t, 'Ben', true);
    expect(rows(t, 'tx')[0]).toMatchObject({ becomes: B.WORDS, by: BY.PERSON, lapsed: false });
  });
});
