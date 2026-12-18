import { describe, it, expect } from 'vitest';
import { readEaf, baseTierName, chainOrder, EafError } from './readEaf.js';
import {
  tierSchema,
  signatureOf,
  compareSchemas,
  suggestRoles,
  validateRoles as validateRolesSaid,
  validateBatch as validateBatchSaid,
  nearMissesUnder,
  nodeLabel,
  ROLES,
} from './schema.js';
import {
  buildElanDocuments as buildElanDocumentsSaid,
  buildElanBatch as buildElanBatchSaid,
  matchMediaFiles,
  mediaDescriptors,
  readMorphForm,
  alignSegments,
  trackSpeaker,
} from './buildDocuments.js';
import { buildEafDocument } from '../../export/elan.js';
import { ELAN_FIELD_NAMES_PROPERTY } from '../../domain/elanFieldNames.js';
import { makeAlignmentToken, makeSentence } from '../../export/testFixtures.js';
import { tokenizeText } from '../../utils/tokenizationUtils.js';
import { DEFAULT_IGNORED_TOKENS } from '../../domain/igtConfig.js';
import { previewSentence } from './preview.js';
import {
  adoptBatch,
  emptySession,
  sessionBuild,
  setName,
  setRole,
  setTextFrom,
  TEXT_FROM,
} from './session.js';
import { english } from '../../../../plaid-convert/test/english.js';

// What these give is read in English (test/english.js).
const validateRoles = (...args) => english(validateRolesSaid(...args));
const validateBatch = (...args) => english(validateBatchSaid(...args));
const buildElanDocuments = (...args) => english(buildElanDocumentsSaid(...args));
const buildElanBatch = (...args) => english(buildElanBatchSaid(...args));

// ---- fixtures --------------------------------------------------------------

// A compact .eaf writer, so a fixture reads as its tier structure rather than
// as 60 lines of XML. `tiers` is [{id, type, parent, participant, anns}] where
// an ann is [id, value, ref|null, previous|null] or [id, value, beginMs, endMs].
function eafXml({ tiers, types, properties = {}, media = null }) {
  const slots = [];
  const body = tiers
    .map((t) => {
      const anns = t.anns
        .map((a) => {
          if (typeof a[2] === 'number' || a[2] === null_ms) {
            const [id, value, beginMs, endMs] = a;
            const s1 = `ts${slots.length + 1}`;
            slots.push([s1, beginMs]);
            const s2 = `ts${slots.length + 1}`;
            slots.push([s2, endMs]);
            return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
          }
          const [id, value, ref, previous] = a;
          const prev = previous ? ` PREVIOUS_ANNOTATION="${previous}"` : '';
          return `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${ref}"${prev}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
        })
        .join('');
      const parent = t.parent ? ` PARENT_REF="${t.parent}"` : '';
      const who = t.participant ? ` PARTICIPANT="${t.participant}"` : '';
      return `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="${t.type}"${parent}${who}>${anns}</TIER>`;
    })
    .join('');
  const typeXml = Object.entries(types)
    .map(
      ([id, constraint]) =>
        `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" TIME_ALIGNABLE="${constraint === null || constraint === 'Included_In' || constraint === 'Time_Subdivision'}"${constraint ? ` CONSTRAINTS="${constraint}"` : ''}/>`,
    )
    .join('');
  const props = Object.entries(properties)
    .map(([k, v]) => `<PROPERTY NAME="${k}">${v}</PROPERTY>`)
    .join('');
  // `media` is one file name, or a list of descriptors `{url, mimeType?, timeOrigin?, extractedFrom?}`.
  const descriptors = !media ? [] : Array.isArray(media) ? media : [{ url: media }];
  const mediaXml = descriptors
    .map(
      (d) =>
        `<MEDIA_DESCRIPTOR MEDIA_URL="${d.url}" RELATIVE_MEDIA_URL="./${d.url}" MIME_TYPE="${d.mimeType ?? 'audio/x-wav'}"${
          d.timeOrigin != null ? ` TIME_ORIGIN="${d.timeOrigin}"` : ''
        }${d.extractedFrom ? ` EXTRACTED_FROM="${d.extractedFrom}"` : ''}/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds">${mediaXml}${props}</HEADER>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}"${v === null ? '' : ` TIME_VALUE="${v}"`}/>`).join('')}</TIME_ORDER>
${body}${typeXml}
</ANNOTATION_DOCUMENT>`;
}
// Sentinel so an unaligned annotation is still recognised as alignable.
const null_ms = null;

// The Toolbox/Shoebox shape that dominates real ELAN documentation corpora:
// a speaker-named top tier, words under it, morphemes under those, glosses
// under those, and a free translation on the utterance.
const toolboxFile = (speaker, utterances) =>
  eafXml({
    types: {
      utterance: null,
      wd: 'Symbolic_Subdivision',
      mb: 'Symbolic_Subdivision',
      ge: 'Symbolic_Association',
      ft: 'Symbolic_Association',
    },
    properties: {},
    tiers: [
      {
        id: speaker,
        type: 'utterance',
        participant: speaker,
        anns: utterances.map((u) => [u.id, u.text, u.begin, u.end]),
      },
      {
        id: `wd@${speaker}`,
        type: 'wd',
        parent: speaker,
        participant: speaker,
        anns: utterances.flatMap((u) => u.words.map((w) => [w.id, w.form, u.id, w.previous])),
      },
      {
        id: `mb@${speaker}`,
        type: 'mb',
        parent: `wd@${speaker}`,
        participant: speaker,
        anns: utterances.flatMap((u) =>
          u.words.flatMap((w) => (w.morphs || []).map((m) => [m.id, m.form, w.id, m.previous])),
        ),
      },
      {
        id: `ge@${speaker}`,
        type: 'ge',
        parent: `mb@${speaker}`,
        participant: speaker,
        anns: utterances.flatMap((u) =>
          u.words.flatMap((w) =>
            (w.morphs || []).filter((m) => m.gloss).map((m) => [`g-${m.id}`, m.gloss, m.id, null]),
          ),
        ),
      },
      {
        id: `ft@${speaker}`,
        type: 'ft',
        parent: speaker,
        participant: speaker,
        anns: utterances.filter((u) => u.free).map((u) => [`f-${u.id}`, u.free, u.id, null]),
      },
    ],
  });

const ANA = toolboxFile('Ana', [
  {
    id: 'a1',
    text: 'los perros corren',
    begin: 500,
    end: 2250,
    free: 'the dogs run',
    words: [
      { id: 'w1', form: 'los', morphs: [{ id: 'm1', form: 'los', gloss: 'DET' }] },
      {
        id: 'w2',
        form: 'perros',
        previous: 'w1',
        morphs: [
          { id: 'm2', form: 'perro', gloss: 'dog' },
          { id: 'm3', form: '-s', gloss: 'PL', previous: 'm2' },
        ],
      },
      {
        id: 'w3',
        form: 'corren',
        previous: 'w2',
        morphs: [{ id: 'm4', form: 'corren', gloss: 'run' }],
      },
    ],
  },
]);

// ---- readEaf ---------------------------------------------------------------

describe('readEaf', () => {
  it('reads tiers, annotations, times and properties', () => {
    const eaf = readEaf(ANA, 'ana.eaf');
    expect(eaf.tiers).toHaveLength(5);
    const top = eaf.tiers[0];
    expect(top.id).toBe('Ana');
    expect(top.participant).toBe('Ana');
    expect(top.annotations[0]).toMatchObject({
      id: 'a1',
      kind: 'alignable',
      value: 'los perros corren',
      beginMs: 500,
      endMs: 2250,
    });
    const words = eaf.tiers[1];
    expect(words.annotations.map((a) => a.value)).toEqual(['los', 'perros', 'corren']);
    expect(words.annotations[1]).toMatchObject({ kind: 'ref', ref: 'a1', previous: 'w1' });
  });

  it('normalizes the participant out of a tier name', () => {
    expect(baseTierName('mb@Ana', 'Ana')).toBe('mb');
    expect(baseTierName('Ana', 'Ana')).toBe(''); // speaker-named top tier
    expect(baseTierName('ref', '')).toBe('ref');
    expect(baseTierName('gloss@Bo', '')).toBe('gloss'); // no PARTICIPANT attribute
  });

  it('leaves an annotation on a value-less time slot untimed', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [{ id: 'T', type: 'u', anns: [['a1', 'no time', null_ms, null_ms]] }],
    });
    const ann = readEaf(xml, 'x.eaf').tiers[0].annotations[0];
    expect(ann.beginMs).toBeNull();
    expect(ann.endMs).toBeNull();
    expect(ann.value).toBe('no time');
  });

  it('takes the document name from our own exporter, else the filename', () => {
    expect(readEaf(ANA, 'some/path/Ana Story.eaf').documentName).toBe('Ana Story');
    const named = eafXml({
      types: { u: null },
      tiers: [{ id: 'T', type: 'u', anns: [] }],
      properties: { documentName: 'Real Name' },
    });
    expect(readEaf(named, 'x.eaf').documentName).toBe('Real Name');
  });

  it('rejects a file that is not EAF', () => {
    expect(() => readEaf('<html><body>no</body></html>', 'x.eaf')).toThrow(EafError);
    expect(() => readEaf('<ANNOTATION_DOCUMENT><TIER>', 'x.eaf')).toThrow(EafError);
  });

  it('chainOrder follows PREVIOUS_ANNOTATION and falls back to document order', () => {
    const anns = [
      { id: 'c', previous: 'b' },
      { id: 'a', previous: null },
      { id: 'b', previous: 'a' },
    ];
    expect(chainOrder(anns).map((a) => a.id)).toEqual(['a', 'b', 'c']);
    // A broken chain (two heads) is left as it was rather than half-sorted.
    const broken = [
      { id: 'x', previous: null },
      { id: 'y', previous: null },
    ];
    expect(chainOrder(broken).map((a) => a.id)).toEqual(['x', 'y']);
  });
});

// ---- schema ----------------------------------------------------------------

describe('tier schema', () => {
  it('collapses participants into one node per tier position', () => {
    const eaf = readEaf(ANA, 'ana.eaf');
    // The speaker tier, the only one of its row, is called by its id.
    const nodes = tierSchema(eaf);
    expect(nodes.map(nodeLabel).sort()).toEqual(['Ana', 'ft', 'ge', 'mb', 'wd']);
    const wd = nodes.find((n) => n.baseName === 'wd');
    expect(wd.stereotype).toBe('Symbolic_Subdivision');
    expect(wd.participants).toEqual(['Ana']);
    expect(wd.annotationCount).toBe(3);
  });

  it('matches two files whose only difference is the speaker', () => {
    const bo = toolboxFile('Bo', [
      { id: 'b1', text: 'tres gatos', begin: 0, end: 900, words: [{ id: 'v1', form: 'tres' }] },
    ]);
    const a = signatureOf(tierSchema(readEaf(ANA, 'a.eaf')));
    const b = signatureOf(tierSchema(readEaf(bo, 'b.eaf')));
    expect(a).toBe(b);
    const { nodes } = compareSchemas([readEaf(ANA, 'a.eaf'), readEaf(bo, 'b.eaf')]);
    expect(nodes.every((n) => n.fileCount === 2 && !n.others.length)).toBe(true);
  });

  it('reads every file of a batch, not only the first with that shape', () => {
    // Two speakers, two files, one schema. The nodes must hold both files'
    // tiers, or the second file imports as an empty document.
    const bo = toolboxFile('Bo', [
      { id: 'b1', text: 'tres gatos', begin: 0, end: 900, words: [{ id: 'v1', form: 'tres' }] },
    ]);
    const parsed = [readEaf(ANA, 'a.eaf'), readEaf(bo, 'b.eaf')];
    const { nodes } = compareSchemas(parsed);
    const utterance = nodes.find((n) => !n.parentKey);
    expect(utterance.participants.sort()).toEqual(['Ana', 'Bo']);
    expect(utterance.tierIds.length).toBe(2);
    const roles = suggestRoles(nodes);
    const build = buildElanDocuments(parsed, nodes, roles, {});
    expect(build.documents.map((d) => d.sentences.length)).toEqual([1, 1]);
  });

  it('takes a file that lacks some tiers, as rows only some files fill', () => {
    const noGloss = eafXml({
      types: { utterance: null, wd: 'Symbolic_Subdivision' },
      tiers: [
        { id: 'Cy', type: 'utterance', participant: 'Cy', anns: [['c1', 'hola', 0, 100]] },
        {
          id: 'wd@Cy',
          type: 'wd',
          parent: 'Cy',
          participant: 'Cy',
          anns: [['x1', 'hola', 'c1', null]],
        },
      ],
    });
    const result = compareSchemas([
      readEaf(ANA, 'a.eaf'),
      readEaf(ANA, 'a2.eaf'),
      readEaf(noGloss, 'odd.eaf'),
    ]);
    expect(result.nodes.filter((n) => n.others.length)).toEqual([]);
    expect(result.groups).toHaveLength(2);
    const filesOf = (name) => result.nodes.find((n) => n.baseName === name).fileCount;
    expect(['wd', 'mb', 'ge', 'ft'].map(filesOf)).toEqual([3, 2, 2, 2]);
    // The odd file's speaker tier is the sentences, as the others' are.
    const sentences = result.nodes.filter((n) => result.suggested[n.key] === ROLES.UTTERANCE);
    expect(sentences).toHaveLength(1);
    expect(sentences[0].tierIds.sort()).toEqual(['Ana', 'Cy']);
  });

  it('suggests roles from the tier tree', () => {
    const nodes = tierSchema(readEaf(ANA, 'a.eaf'));
    const roles = suggestRoles(nodes);
    const roleOf = (name) => roles[nodes.find((n) => n.baseName === name).key];
    expect(roles[nodes.find((n) => n.baseName === '').key]).toBe(ROLES.UTTERANCE);
    expect(roleOf('wd')).toBe(ROLES.WORD);
    expect(roleOf('mb')).toBe(ROLES.MORPHEME);
    expect(roleOf('ge')).toBe(ROLES.MORPH_FIELD);
    expect(roleOf('ft')).toBe(ROLES.SENTENCE_FIELD);
    expect(validateRoles(nodes, roles)).toEqual([]);
  });

  it('takes a time-aligned tier under a top tier left out for the sentences', () => {
    // span is one annotation over the recording, utt divides it in time into
    // the utterances, wd into words, ft translates each utterance.
    const xml = eafXml({
      types: {
        top: null,
        time: 'Time_Subdivision',
        wd: 'Symbolic_Subdivision',
        ft: 'Symbolic_Association',
      },
      tiers: [
        { id: 'span', type: 'top', anns: [['s1', 'Story', 0, 1800]] },
        {
          id: 'utt',
          type: 'time',
          parent: 'span',
          anns: [
            ['u1', 'los perros', 0, 900],
            ['u2', 'un gato', 900, 1800],
          ],
        },
        {
          id: 'wd',
          type: 'wd',
          parent: 'utt',
          anns: [
            ['w1', 'los', 'u1', null],
            ['w2', 'perros', 'u1', 'w1'],
            ['w3', 'un', 'u2', null],
            ['w4', 'gato', 'u2', 'w3'],
          ],
        },
        {
          id: 'ft',
          type: 'ft',
          parent: 'utt',
          anns: [
            ['f1', 'the dogs', 'u1', null],
            ['f2', 'a cat', 'u2', null],
          ],
        },
      ],
    });
    const parsed = [readEaf(xml, 's.eaf')];
    const nodes = tierSchema(parsed[0]);
    const key = (name) => nodes.find((n) => n.baseName === name || n.tierIds.includes(name)).key;
    const roles = {
      [key('span')]: ROLES.OFF,
      [key('utt')]: ROLES.UTTERANCE,
      [key('wd')]: ROLES.WORD,
      [key('ft')]: ROLES.SENTENCE_FIELD,
    };
    expect(validateRoles(nodes, roles)).toEqual([]);
    const [doc] = buildElanDocuments(parsed, nodes, roles, {}).documents;
    expect(doc.sentences.map((x) => x.fields.ft)).toEqual(['the dogs', 'a cat']);
    expect(doc.words.length).toBe(4);
  });

  // Found by running real corpora through the pipeline: the Poio sample's word
  // tier is a Time_Subdivision, and treating only Symbolic_Subdivision as words
  // collapsed the whole interlinear hierarchy beneath it to "off".
  it('takes a Time_Subdivision tier as the words, not as time alignment', () => {
    const xml = eafXml({
      types: { u: null, wd: 'Time_Subdivision', ps: 'Symbolic_Association' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'los perros', 0, 1000]] },
        {
          id: 'W-Words',
          type: 'wd',
          parent: 'T',
          anns: [
            ['w1', 'los', 0, 400],
            ['w2', 'perros', 400, 1000],
          ],
        },
        {
          id: 'W-POS',
          type: 'ps',
          parent: 'W-Words',
          anns: [
            ['p1', 'DET', 'w1', null],
            ['p2', 'NOUN', 'w2', null],
          ],
        },
      ],
    });
    const parsed = [readEaf(xml, 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    const roleOf = (name) => roles[nodes.find((n) => n.baseName === name).key];
    expect(roleOf('W-Words')).toBe(ROLES.WORD);
    expect(roleOf('W-POS')).toBe(ROLES.WORD_FIELD);

    // Time_Subdivision children are ALIGNABLE annotations with no
    // ANNOTATION_REF, so they are found by time containment, not by reference.
    const doc = buildElanDocuments(parsed, nodes, roles).documents[0];
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['los', 'perros']);
    expect(doc.words.map((w) => w.fields['W-POS'])).toEqual(['DET', 'NOUN']);
  });

  // Also from real data: the Abui sample's tiers all hold one annotation, so the
  // annotation count says nothing and picking alphabetically chose `gloss`.
  it('prefers a transcription-shaped name when root tiers tie', () => {
    const xml = eafXml({
      types: { a: null },
      tiers: [
        { id: 'gloss', type: 'a', anns: [['g1', 'add gloss here', 0, 500]] },
        { id: 'transcription', type: 'a', anns: [['t1', 'real text here', 0, 500]] },
      ],
    });
    const parsed = [readEaf(xml, 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    expect(roles[nodes.find((n) => n.baseName === 'transcription').key]).toBe(ROLES.UTTERANCE);
    expect(roles[nodes.find((n) => n.baseName === 'gloss').key]).not.toBe(ROLES.UTTERANCE);
  });

  // A template file: a `Language` tier of one annotation with nothing under it
  // comes first, beside the utterance tier of one annotation that carries the words.
  it('prefers the root with tiers beneath it when root tiers still tie', () => {
    const xml = eafXml({
      types: { a: null, sub: 'Symbolic_Subdivision' },
      tiers: [
        { id: 'Language', type: 'a', anns: [['l1', 'Akan', 0, 500]] },
        { id: 'Utt', type: 'a', anns: [['u1', 'los perros', 0, 500]] },
        {
          id: 'WORD',
          type: 'sub',
          parent: 'Utt',
          anns: [
            ['w1', 'los', 'u1'],
            ['w2', 'perros', 'u1', 'w1'],
          ],
        },
      ],
    });
    const { nodes } = compareSchemas([readEaf(xml, 'x.eaf')]);
    const roles = suggestRoles(nodes);
    expect(roles[nodes.find((n) => n.baseName === 'Utt').key]).toBe(ROLES.UTTERANCE);
    expect(roles[nodes.find((n) => n.baseName === 'WORD').key]).toBe(ROLES.WORD);
    expect(roles[nodes.find((n) => n.baseName === 'Language').key]).toBe(ROLES.OFF);
  });

  it('reports an unusable mapping', () => {
    const nodes = tierSchema(readEaf(ANA, 'a.eaf'));
    const roles = suggestRoles(nodes);
    const none = Object.fromEntries(Object.keys(roles).map((k) => [k, ROLES.OFF]));
    expect(validateRoles(nodes, none)[0]).toMatch(/which tier holds the sentences/);

    const wdKey = nodes.find((n) => n.baseName === 'wd').key;
    const orphanMorphemes = { ...roles, [wdKey]: ROLES.OFF };
    expect(validateRoles(nodes, orphanMorphemes)).toContain(
      'A morpheme tier needs a word tier above it.',
    );
  });
});

// ---- buildDocuments --------------------------------------------------------

const buildFrom = (files, overrides = {}, options = {}) => {
  const parsed = files.map(([xml, name]) => readEaf(xml, name));
  const { nodes } = compareSchemas(parsed);
  const roles = { ...suggestRoles(nodes), ...overrides };
  const build = buildElanDocuments(parsed, nodes, roles, options);
  // Every fixture, not just the one written for it, has to satisfy the
  // partition invariant the server enforces.
  build.documents.forEach(expectSentencesTile);
  return { build, nodes, roles };
};

// The sentence layer is `partitioning`, so the server rejects any bulk call
// whose sentence tokens do not tile [0, len) exactly. The engine tests run
// against a stub client that cannot enforce that, so it is asserted here on the
// model instead. A real .eaf with several utterances broke on a live server
// because each sentence stopped short of the newline joining it to the next.
const expectSentencesTile = (doc) => {
  const len = [...doc.body].length;
  if (!len) return;
  let at = 0;
  for (const s of doc.sentences) {
    expect(s.begin).toBe(at);
    expect(s.end).toBeGreaterThanOrEqual(s.begin);
    at = s.end;
  }
  expect(at).toBe(len);
};

describe('buildElanDocuments', () => {
  it('synthesizes a baseline and re-derives every offset', () => {
    const { build } = buildFrom([[ANA, 'ana.eaf']]);
    const doc = build.documents[0];
    expect(doc.body).toBe('los perros corren');
    expect(doc.sentences).toEqual([
      { begin: 0, end: 17, annotation: 'a1', fields: { ft: 'the dogs run' } },
    ]);
    expect(doc.words.map((w) => [w.begin, w.end])).toEqual([
      [0, 3],
      [4, 10],
      [11, 17],
    ]);
    expect(doc.words[1].morphemes.map((m) => [m.form, m.fields.ge])).toEqual([
      ['perro', 'dog'],
      ['s', 'PL'],
    ]);
    expect(doc.alignments).toEqual([
      { begin: 0, end: 17, timeBegin: 0.5, timeEnd: 2.25, speaker: 'Ana' },
    ]);
  });

  it('tiles the body with sentences, absorbing the joining newlines', () => {
    const three = toolboxFile('Ana', [
      { id: 'a1', text: 'uno', begin: 0, end: 1000, words: [{ id: 'w1', form: 'uno' }] },
      { id: 'a2', text: 'dos tres', begin: 1000, end: 2000, words: [{ id: 'w2', form: 'dos' }] },
      { id: 'a3', text: 'cuatro', begin: 2000, end: 3000, words: [{ id: 'w3', form: 'cuatro' }] },
    ]);
    const { build } = buildFrom([[three, 'three.eaf']]);
    const doc = build.documents[0];
    expect(doc.body).toBe('uno\ndos tres\ncuatro');
    // Each sentence runs up to the start of the next, so the newline belongs to
    // the sentence before it and there is no gap anywhere.
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([
      [0, 4],
      [4, 13],
      [13, 19],
    ]);
    expectSentencesTile(doc);
    // Words still sit on the text itself, never on a joining newline.
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['uno', 'dos', 'cuatro']);
  });

  it('interleaves speakers by start time across one file', () => {
    // Two top tiers, one per speaker, whose utterances alternate in time.
    const xml = eafXml({
      types: { u: null },
      tiers: [
        {
          id: 'Ana',
          type: 'u',
          participant: 'Ana',
          anns: [
            ['a1', 'primero', 0, 1000],
            ['a2', 'tercero', 4000, 5000],
          ],
        },
        { id: 'Bo', type: 'u', participant: 'Bo', anns: [['b1', 'segundo', 2000, 3000]] },
      ],
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    expect(build.documents[0].body).toBe('primero\nsegundo\ntercero');
    expect(build.documents[0].alignments.map((a) => a.speaker)).toEqual(['Ana', 'Bo', 'Ana']);
    expect(build.stats.speakers).toEqual(['Ana', 'Bo']);
  });

  it('keeps unaligned utterances where TIME_ORDER places them among the timed ones', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [
        {
          id: 'T',
          type: 'u',
          anns: [
            ['a1', 'untimed one', null_ms, null_ms],
            ['a2', 'timed', 1000, 2000],
            ['a3', 'untimed two', null_ms, null_ms],
          ],
        },
      ],
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    expect(build.documents[0].body).toBe('untimed one\ntimed\nuntimed two');
    // Only the timed one can carry alignment.
    expect(build.documents[0].alignments).toHaveLength(1);
  });

  it('keeps an unaligned utterance after the one before it when two speakers overlap', () => {
    // Our own export of two speakers: the first sentence 0 to 1500 on one
    // tier, the second unaligned, the third 1000 to 2000 on another tier.
    // TIME_ORDER is in document order, so the times alone disagree with it.
    const xml = eafXml({
      types: { u: null },
      tiers: [
        { id: 'A', type: 'u', participant: 'A', anns: [['a1', 'one', 0, 1500]] },
        {
          id: 'B',
          type: 'u',
          anns: [
            ['b1', 'two', null_ms, null_ms],
            ['b2', 'three', 1000, 2000],
          ],
        },
      ],
    });
    const parsed = [readEaf(xml, 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    // Both tiers are sentences, as the mapping table lets a person say.
    const both = Object.fromEntries(nodes.map((n) => [n.key, ROLES.UTTERANCE]));
    const { build } = buildFrom([[xml, 'x.eaf']], both);
    expect(build.documents[0].body).toBe('one\ntwo\nthree');
  });

  it('orders aligned utterances by time even when TIME_ORDER lists them out of order', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [
        {
          id: 'T',
          type: 'u',
          anns: [
            ['a1', 'later', 5000, 6000],
            ['a2', 'earlier', 1000, 2000],
          ],
        },
      ],
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    expect(build.documents[0].body).toBe('earlier\nlater');
  });

  it('reads back its own export of a half-aligned document in the same order', () => {
    // Only the second sentence is time-aligned, the ordinary state of a
    // document part way through alignment.
    const body = 'uno\ndos\ntres';
    const sentence = (begin, content) =>
      makeSentence({
        begin,
        end: begin + content.length,
        tokens: [
          {
            id: `w${begin}`,
            begin,
            end: begin + content.length,
            content,
            metadata: {},
            annotations: {},
            morphemes: [],
          },
        ],
      });
    const doc = {
      document: { id: 'd1', name: 'Half', mediaUrl: null, metadata: {} },
      body,
      sortedSentences: [sentence(0, 'uno'), sentence(4, 'dos'), sentence(8, 'tres')],
      alignmentTokens: [makeAlignmentToken('a1', 4, 7, 1, 2)],
    };
    const xml = buildEafDocument(
      doc,
      {
        orthographies: [],
        wordFields: [],
        morphFields: [],
        sentFields: [],
        segmentMorphemes: false,
      },
      { exportedAt: '2026-01-01T00:00:00Z' },
    );
    const { build } = buildFrom([[xml, 'half.eaf']]);
    expect(build.documents[0].body).toBe(body);
  });

  it('reads back its own export of a document with no text as an empty document', () => {
    const doc = {
      document: { id: 'd1', name: 'Empty', mediaUrl: null, metadata: { Genre: 'notes' } },
      body: '',
      sortedSentences: [],
      alignmentTokens: [],
    };
    const xml = buildEafDocument(
      doc,
      {
        orthographies: [],
        wordFields: [],
        morphFields: [],
        sentFields: [],
        segmentMorphemes: false,
      },
      { exportedAt: '2026-01-01T00:00:00Z' },
    );
    const parsed = [readEaf(xml, 'Empty.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    expect(validateRoles(nodes, roles)).toEqual([]);
    const { build } = buildFrom([[xml, 'Empty.eaf']]);
    expect(build.documents).toHaveLength(1);
    expect(build.documents[0].body).toBe('');
  });

  it('tokenizes on whitespace when the corpus has no word tier', () => {
    const xml = eafXml({
      types: { u: null, ft: 'Symbolic_Association' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'sin palabras aqui', 0, 1000]] },
        { id: 'ft', type: 'ft', parent: 'T', anns: [['f1', 'no words here', 'a1', null]] },
      ],
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    const doc = build.documents[0];
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'sin',
      'palabras',
      'aqui',
    ]);
    expect(doc.words.every((w) => w.morphemes.length === 0)).toBe(true);
    expect(doc.sentences[0].fields).toEqual({ ft: 'no words here' });
  });

  describe('words made with no word tier', () => {
    // A speaker's transcription tier and nothing under it, the shape the tier
    // screen offers only Sentences for. Each utterance's words are what
    // the Tokenize tab makes of its text, under the rule given.
    const transcription = (values) =>
      eafXml({
        types: { u: null },
        tiers: [
          {
            id: 'A',
            type: 'u',
            participant: 'A',
            anns: values.map((v, i) => [`a${i}`, v, i * 1000, i * 1000 + 900]),
          },
        ],
      });
    const wordsOf = (doc) => {
      const chars = [...doc.body];
      return doc.words.map((w) => chars.slice(w.begin, w.end).join(''));
    };
    // What a Tokenize run over the whole stored body makes.
    const tokenized = (doc, rule) =>
      tokenizeText(doc.body, rule, [{ start: 0, end: [...doc.body].length }]).map((t) => ({
        begin: t.begin,
        end: t.end,
      }));
    const spans = (doc) => doc.words.map((w) => ({ begin: w.begin, end: w.end }));

    it('leaves punctuation out of the words under the default rule', () => {
      const xml = eafXml({
        types: { u: null },
        tiers: [
          {
            id: 'Ana',
            type: 'u',
            participant: 'Ana',
            anns: [['a1', 'ama, kilu sipa. ¿tuni wari?', 0, 900]],
          },
          {
            id: 'Bo',
            type: 'u',
            participant: 'Bo',
            anns: [['b1', '(???) "puri", nina.', 1000, 1900]],
          },
        ],
      });
      const { build } = buildFrom([[xml, 'x.eaf']]);
      const [doc] = build.documents;
      expect(wordsOf(doc)).toEqual(['ama', 'kilu', 'sipa', 'tuni', 'wari', 'puri', 'nina']);
      expect(spans(doc)).toEqual(tokenized(doc, DEFAULT_IGNORED_TOKENS));
      expect(build.stats.words).toBe(7);
      // The review shows the stored words.
      expect(previewSentence(doc, 0).words).toEqual(['ama', 'kilu', 'sipa', 'tuni', 'wari']);
    });

    it("follows the project's rule", () => {
      const xml = transcription(["k'a ama, kilu-ta."]);
      const keepApostrophe = { type: 'unicodePunctuation', whitelist: ["'"], blacklist: [] };
      const kept = buildFrom([[xml, 'x.eaf']], {}, { ignoredTokens: keepApostrophe }).build
        .documents[0];
      expect(wordsOf(kept)).toEqual(["k'a", 'ama', 'kilu', 'ta']);
      expect(spans(kept)).toEqual(tokenized(kept, keepApostrophe));
      const onlyComma = { type: 'blacklist', whitelist: [], blacklist: [','] };
      const listed = buildFrom([[xml, 'x.eaf']], {}, { ignoredTokens: onlyComma }).build
        .documents[0];
      expect(wordsOf(listed)).toEqual(["k'a", 'ama', 'kilu-ta.']);
      expect(spans(listed)).toEqual(tokenized(listed, onlyComma));
      // No rule stored: as the Tokenize tab reads a project without one.
      const none = buildFrom([[xml, 'x.eaf']], {}, { ignoredTokens: null }).build.documents[0];
      expect(spans(none)).toEqual(tokenized(none, null));
    });

    it('counts code points in right-to-left text, astral text and text without spaces', () => {
      const xml = transcription(['«مرحبا، يا صديقي؟»', '𐌰𐌱𐌲, 𐌳𐌴.', '我们走了。好！', '¿Qué?']);
      const [doc] = buildFrom([[xml, 'x.eaf']]).build.documents;
      expect(wordsOf(doc)).toEqual(['مرحبا', 'يا', 'صديقي', '𐌰𐌱𐌲', '𐌳𐌴', '我们走了', '好', 'Qué']);
      expect(spans(doc)).toEqual(tokenized(doc, DEFAULT_IGNORED_TOKENS));
      expect(doc.words.every((w) => w.sentenceIndex != null)).toBe(true);
      expect(doc.words.map((w) => w.sentenceIndex)).toEqual([0, 0, 0, 1, 1, 2, 2, 3]);
    });

    it('makes no word of an utterance that is only punctuation', () => {
      const xml = transcription(['ama.', '(???)', '  ', '... ¿?', 'kilu']);
      const { build } = buildFrom([[xml, 'x.eaf']]);
      const [doc] = build.documents;
      // The blank one is skipped, the punctuation ones are sentences with no words.
      expect(doc.sentences).toHaveLength(4);
      expect(wordsOf(doc)).toEqual(['ama', 'kilu']);
      expect(doc.words.map((w) => w.sentenceIndex)).toEqual([0, 3]);
      expect(build.stats.words).toBe(2);
    });
  });

  it('drops a morph annotation that says nothing, so the word reads as unanalyzed', () => {
    // FieldWorks writes a morph annotation under every word, blank until
    // someone segments it. A blank one stored as a morpheme showed an empty
    // cell where the word belongs.
    const xml = toolboxFile('Ana', [
      {
        id: 'a1',
        text: 'again again again',
        begin: 0,
        end: 900,
        words: [
          {
            id: 'w1',
            form: 'again',
            morphs: [
              { id: 'm1', form: 'a', gloss: '3' },
              { id: 'm2', form: '-gain', gloss: 'take', previous: 'm1' },
            ],
          },
          { id: 'w2', form: 'again', previous: 'w1', morphs: [{ id: 'm3', form: '' }] },
          {
            id: 'w3',
            form: 'again',
            previous: 'w2',
            morphs: [{ id: 'm4', form: '', gloss: 'take' }],
          },
        ],
      },
    ]);
    const [, blank, glossOnly] = buildFrom([[xml, 'x.eaf']]).build.documents[0].words;
    expect(blank.morphemes).toEqual([]);
    // A gloss with no form is kept, and a null form falls back to the word.
    expect(glossOnly.morphemes).toEqual([{ form: null, morphType: null, fields: { ge: 'take' } }]);
  });

  it('renames fields and reports the project schema', () => {
    const parsed = [readEaf(ANA, 'ana.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    const geKey = nodes.find((n) => n.baseName === 'ge').key;
    const ftKey = nodes.find((n) => n.baseName === 'ft').key;
    const build = buildElanDocuments(parsed, nodes, roles, {
      fieldNames: { [geKey]: 'Gloss', [ftKey]: 'Translation' },
    });
    expect(build.schema.fields).toEqual([
      // `lang` is what the TIER's name declares, and 'ft'/'ge' declare nothing.
      { name: 'Translation', scope: 'Sentence', lang: null },
      { name: 'Gloss', scope: 'Morpheme', lang: null },
    ]);
    expect(build.documents[0].sentences[0].fields).toEqual({ Translation: 'the dogs run' });
    expect(build.documents[0].words[1].morphemes[0].fields).toEqual({ Gloss: 'dog' });
  });

  it('keeps a name two documents share, as a project may', () => {
    const { build } = buildFrom([
      [ANA, 'Story.eaf'],
      [ANA, 'other/Story.eaf'],
    ]);
    expect(build.documents.map((d) => d.name)).toEqual(['Story', 'Story']);
  });

  it('carries an orthography into token metadata', () => {
    const xml = eafXml({
      types: { u: null, wd: 'Symbolic_Subdivision', ipa: 'Symbolic_Association' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'casa', 0, 500]] },
        { id: 'wd', type: 'wd', parent: 'T', anns: [['w1', 'casa', 'a1', null]] },
        { id: 'IPA', type: 'ipa', parent: 'wd', anns: [['i1', 'ˈka.sa', 'w1', null]] },
      ],
    });
    const { build, nodes, roles } = buildFrom([[xml, 'x.eaf']]);
    expect(roles[nodes.find((n) => n.baseName === 'IPA').key]).toBe(ROLES.ORTHOGRAPHY);
    expect(build.documents[0].words[0].fields).toEqual({ 'orthog:IPA': 'ˈka.sa' });
    expect(build.schema.orthographies).toEqual(['IPA']);
  });

  it('records the referenced media file and says when it was not supplied', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [{ id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] }],
      media: 'rec.wav',
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    expect(build.documents[0].metadata['Media file']).toBe('rec.wav');
    expect(build.documents[0].mediaFile).toBeNull();
    expect(build.warnings[0]).toMatch(/without media/);
  });

  it('leaves the Media file field out when asked to', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [{ id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] }],
      media: 'rec.wav',
    });
    const { build } = buildFrom([[xml, 'x.eaf']], {}, { recordMediaName: false });
    expect(build.documents[0].metadata).toEqual({});
    expect(build.schema.documentMetadata).toEqual([]);
  });

  it('carries a supplied recording on its document and drops the warning', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [{ id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] }],
      media: 'rec.wav',
    });
    const recording = { name: 'rec.wav' };
    const { build } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: new Map([['x.eaf', recording]]) },
    );
    expect(build.documents[0].mediaFile).toBe(recording);
    expect(build.warnings.join(' ')).not.toMatch(/without media/);
  });

  it('drops blank utterances rather than emitting a zero-width sentence', () => {
    // A trailing blank annotation is a placeholder real ELAN files carry. Kept,
    // it becomes a zero-width token, which the partitioning sentence layer
    // rejects outright, so the whole document fails to import.
    const xml = eafXml({
      types: { u: null },
      tiers: [
        {
          id: 'T',
          type: 'u',
          anns: [
            ['a1', 'uno', 0, 500],
            ['a2', '', 500, 900],
            ['a3', 'dos', 900, 1500],
            ['a4', '   ', 1500, 1900],
          ],
        },
      ],
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    const doc = build.documents[0];
    expect(doc.body).toBe('uno\ndos');
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([
      [0, 4],
      [4, 7],
    ]);
    expect(doc.warnings.some((w) => /2 empty annotations/.test(w))).toBe(true);
  });

  it('counts what the mapping leaves behind, so the loss is not silent', () => {
    // An unmapped tier is dropped in silence otherwise: the import stats only
    // describe what IS imported, so a whole annotation stream can vanish while
    // the summary still reads like a clean run.
    const xml = eafXml({
      types: { u: null, note: 'Symbolic_Association', gest: 'Symbolic_Association' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'hola mundo', 0, 500]] },
        { id: 'ft', type: 'note', parent: 'T', anns: [['f1', 'hello world', 'a1', null]] },
        {
          id: 'gesture',
          type: 'gest',
          parent: 'T',
          anns: [['g1', 'points left', 'a1', null]],
        },
      ],
    });
    const parsed = [readEaf(xml, 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    const gestureNode = nodes.find((n) => n.baseName === 'gesture');
    // Whatever the suggestion did with it, pin it off: that is the case at issue.
    const build = buildElanDocuments(parsed, nodes, { ...roles, [gestureNode.key]: ROLES.OFF });
    expect(build.stats.skipped).toEqual([
      { label: 'gesture', values: 1, tiers: ['gesture'], files: ['x.eaf'] },
    ]);
  });

  it('reports nothing skipped when every tier carrying values is mapped', () => {
    const { build } = buildFrom([[ANA, 'ana.eaf']]);
    expect(build.stats.skipped).toEqual([]);
  });

  it('keeps HEADER properties as metadata but drops ELAN bookkeeping', () => {
    const xml = eafXml({
      types: { u: null },
      properties: { Researcher: 'Ana', lastUsedAnnotationId: 'a417' },
      tiers: [{ id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] }],
    });
    const { build } = buildFrom([[xml, 'x.eaf']]);
    expect(build.documents[0].metadata).toEqual({ Researcher: 'Ana' });
  });

  it('joins the values when a field tier has several per parent', () => {
    const xml = eafXml({
      types: { u: null, note: 'Symbolic_Subdivision' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] },
        {
          id: 'note',
          type: 'note',
          parent: 'T',
          anns: [
            ['n1', 'first', 'a1', null],
            ['n2', 'second', 'a1', 'n1'],
          ],
        },
      ],
    });
    const noteKey = (() => {
      const parsed = [readEaf(xml, 'x.eaf')];
      return compareSchemas(parsed).nodes.find((n) => n.baseName === 'note').key;
    })();
    const { build } = buildFrom([[xml, 'x.eaf']], { [noteKey]: ROLES.SENTENCE_FIELD });
    expect(build.documents[0].sentences[0].fields).toEqual({ note: 'first second' });
    expect(english(build.documents[0].warnings)).toEqual([
      'note has several values under one annotation in 1 place. They are joined with a space.',
    ]);
  });
});

describe('several tier trees in one file', () => {
  // A corpus may give each speaker a whole tier tree named by prefix rather than
  // by @participant (the Poio sample does). Taking only the first would silently
  // drop a speaker.
  const twoTrees = () =>
    eafXml({
      types: { u: null, ft: 'Symbolic_Association' },
      tiers: [
        {
          id: 'W-Spch',
          type: 'u',
          anns: [
            ['w1', 'primero', 0, 1000],
            ['w2', 'tercero', 4000, 5000],
          ],
        },
        { id: 'W-ft', type: 'ft', parent: 'W-Spch', anns: [['wf1', 'first', 'w1', null]] },
        { id: 'K-Spch', type: 'u', anns: [['k1', 'segundo', 2000, 3000]] },
        { id: 'K-ft', type: 'ft', parent: 'K-Spch', anns: [['kf1', 'second', 'k1', null]] },
      ],
    });

  it('suggests only ONE utterance tier, never guessing that two are one voice', () => {
    const parsed = [readEaf(twoTrees(), 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    expect(nodes.filter((n) => roles[n.key] === ROLES.UTTERANCE)).toHaveLength(1);
  });

  it('interleaves by time once the user maps the second tree as well', () => {
    const parsed = [readEaf(twoTrees(), 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const key = (name) => nodes.find((n) => n.baseName === name).key;
    const roles = {
      ...suggestRoles(nodes),
      [key('K-Spch')]: ROLES.UTTERANCE,
      [key('K-ft')]: ROLES.SENTENCE_FIELD,
    };
    expect(validateRoles(nodes, roles)).toEqual([]);
    const doc = buildElanDocuments(parsed, nodes, roles).documents[0];
    expect(doc.body).toBe('primero\nsegundo\ntercero');
    expect(doc.sentences.map((s) => s.fields['W-ft'] ?? s.fields['K-ft'])).toEqual([
      'first',
      'second',
      undefined,
    ]);
  });

  it('names each tree’s speaker by what its tier name does not share, as written', () => {
    const speakersOf = (xml) => {
      const parsed = [readEaf(xml, 'x.eaf')];
      const { nodes } = compareSchemas(parsed);
      const roles = Object.fromEntries(
        nodes.map((n) => [n.key, n.parentKey ? ROLES.OFF : ROLES.UTTERANCE]),
      );
      return buildElanDocuments(parsed, nodes, roles).documents[0].alignments.map((a) => a.speaker);
    };
    expect(speakersOf(twoTrees())).toEqual(['W', 'K', 'W']);
    const named = (a, b) =>
      eafXml({
        types: { u: null },
        tiers: [
          { id: a, type: 'u', anns: [['a1', 'uno', 0, 1000]] },
          { id: b, type: 'u', anns: [['b1', 'dos', 2000, 3000]] },
        ],
      });
    // Nothing shared: each name whole, never re-joined.
    expect(speakersOf(named('Trancrip 2', 'code_num_periodic'))).toEqual([
      'Trancrip 2',
      'code_num_periodic',
    ]);
    expect(speakersOf(named('Ana main_tx', 'Bo main_tx'))).toEqual(['Ana', 'Bo']);
  });

  it('passes the batch gate with both trees mapped, in a file of its own (H8-1)', () => {
    // Two sentence tiers in ONE file read as "a different name in some files",
    // and the import stayed off with no word tier to choose.
    const result = compareSchemas([readEaf(twoTrees(), 'x.eaf')]);
    const key = (name) => result.nodes.find((n) => n.baseName === name).key;
    const roles = {
      ...result.suggested,
      [key('K-Spch')]: ROLES.UTTERANCE,
      [key('K-ft')]: ROLES.SENTENCE_FIELD,
    };
    expect(validateBatch(result, roles)).toEqual([]);
    expect(buildElanBatch(result, roles).documents[0].body).toBe('primero\nsegundo\ntercero');
  });

  it('passes the batch gate beside a file with one of the two speakers (REV-HFM-5)', () => {
    const oneTree = eafXml({
      types: { u: null, ft: 'Symbolic_Association' },
      tiers: [
        { id: 'W-Spch', type: 'u', anns: [['w1', 'cuarto', 0, 1000]] },
        { id: 'W-ft', type: 'ft', parent: 'W-Spch', anns: [['wf1', 'fourth', 'w1', null]] },
      ],
    });
    const result = compareSchemas([readEaf(twoTrees(), 'x.eaf'), readEaf(oneTree, 'y.eaf')]);
    const key = (name) => result.nodes.find((n) => n.baseName === name).key;
    const roles = {
      ...result.suggested,
      [key('K-Spch')]: ROLES.UTTERANCE,
      [key('K-ft')]: ROLES.SENTENCE_FIELD,
    };
    expect(validateBatch(result, roles)).toEqual([]);
    expect(buildElanBatch(result, roles).documents.map((d) => d.body)).toEqual([
      'primero\nsegundo\ntercero',
      'cuarto',
    ]);
  });

  it('lets two tiers be renamed onto one field, and asks for that layer once', () => {
    const parsed = [readEaf(twoTrees(), 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const key = (name) => nodes.find((n) => n.baseName === name).key;
    const roles = {
      ...suggestRoles(nodes),
      [key('K-Spch')]: ROLES.UTTERANCE,
      [key('K-ft')]: ROLES.SENTENCE_FIELD,
    };
    const names = Object.fromEntries(
      nodes.filter((n) => n.baseName.endsWith('-ft')).map((n) => [n.key, 'Translation']),
    );
    const build = buildElanDocuments(parsed, nodes, roles, { fieldNames: names });
    expect(build.schema.fields).toEqual([{ name: 'Translation', scope: 'Sentence', lang: null }]);
    expect(build.documents[0].sentences.map((s) => s.fields.Translation)).toEqual([
      'first',
      'second',
      undefined,
    ]);
  });
});

describe('a corpus prepared for FieldWorks', () => {
  // Her own file's shape: `Transcription-txt-oni` with a free translation per
  // analysis language under it.
  const fieldWorks = (translations) =>
    eafXml({
      types: { u: null, ft: 'Symbolic_Association' },
      tiers: [
        {
          id: 'A_Transcription-txt-oni',
          type: 'u',
          participant: 'A',
          anns: [['u1', 'ai', 0, 1000]],
        },
        ...translations.map((ws, i) => ({
          id: `A_Translation-gls-${ws}`,
          type: 'ft',
          parent: 'A_Transcription-txt-oni',
          participant: 'A',
          anns: [[`t${i}`, `in ${ws}`, 'u1', null]],
        })),
      ],
    });
  const built = (translations) => {
    const parsed = [readEaf(fieldWorks(translations), 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    return buildElanDocuments(parsed, nodes, suggestRoles(nodes));
  };

  // Named as the FLEx importer names the same fields, never after FLEx's own
  // item codes.
  it('names each field as the FLEx importer would', () => {
    const build = built(['pmy', 'en']);
    expect(build.schema.fields).toHaveLength(2);
    expect(build.schema.fields).toEqual(
      expect.arrayContaining([
        { name: 'Translation (pmy)', scope: 'Sentence', lang: 'pmy' },
        { name: 'Translation (en)', scope: 'Sentence', lang: 'en' },
      ]),
    );
    expect(build.documents[0].sentences[0].fields).toEqual({
      'Translation (pmy)': 'in pmy',
      'Translation (en)': 'in en',
    });
  });

  it('leaves the code off a single language', () => {
    expect(built(['pmy']).schema.fields).toEqual([
      { name: 'Translation', scope: 'Sentence', lang: 'pmy' },
    ]);
  });
});

describe('tier names differing only in case', () => {
  // Real file: CoEDL/elan-helpers' Abui fixture has `Phrase` (participant SL)
  // and `phrase`, unrelated tiers holding unrelated text. EAF's TIER_ID is
  // case-sensitive, so this is legal, and they must stay two distinct tiers.
  const abuiShaped = () =>
    eafXml({
      types: { 'default-lt': null, transcription: null, gloss: null },
      tiers: [
        {
          id: 'Phrase',
          type: 'default-lt',
          participant: 'SL',
          anns: [['a1', 'a m a k', 100, 900]],
        },
        { id: 'transcription@speaker1', type: 'transcription', anns: [['a2', 'amak', 200, 700]] },
        { id: 'gloss@speaker1', type: 'gloss', anns: [['a3', 'add gloss here', 300, 800]] },
        { id: 'phrase', type: 'default-lt', anns: [['a4', 'mememe', 0, 1000]] },
      ],
    });

  it('keeps them as separate nodes and never merges them into one role', () => {
    const parsed = [readEaf(abuiShaped(), 'abui.eaf')];
    const { nodes } = compareSchemas(parsed);
    expect(nodes.filter((n) => n.baseName.toLowerCase() === 'phrase')).toHaveLength(2);
    const roles = suggestRoles(nodes);
    const chosen = nodes.filter((n) => roles[n.key] === ROLES.UTTERANCE);
    expect(chosen).toHaveLength(1);
    // Three roots are named plausibly and all hold one annotation, so the tier
    // TYPE is what settles it: `transcription` declares itself, `default-lt`
    // does not.
    expect(chosen[0].baseName).toBe('transcription');
  });

  it('reports the collision so the mapping table is not two rows that read alike', () => {
    const result = compareSchemas([readEaf(abuiShaped(), 'abui.eaf')]);
    expect(result.nearMisses).toEqual([
      { fold: 'phrase', names: ['Phrase', 'phrase'], differsBy: 'capitalization', mergeable: true },
    ]);
  });

  it('names a near-miss difference across the batch for what it is', () => {
    const upper = eafXml({
      types: { u: null },
      tiers: [{ id: 'Phrase', type: 'u', anns: [['a1', 'hola', 0, 100]] }],
    });
    const lower = eafXml({
      types: { u: null },
      tiers: [{ id: 'phrase', type: 'u', anns: [['a1', 'hola', 0, 100]] }],
    });
    const result = compareSchemas([readEaf(upper, 'a.eaf'), readEaf(lower, 'b.eaf')]);
    // A row each, each saying the other holds the sentences of the other file,
    // and the pair offered as a merge.
    expect(result.nodes.map((n) => [n.key, n.files, n.others])).toEqual([
      ['Phrase:u', ['a.eaf'], ['phrase:u']],
      ['phrase:u', ['b.eaf'], ['Phrase:u']],
    ]);
    expect(result.nearMisses.map((g) => g.names)).toEqual([['Phrase', 'phrase']]);
  });

  it('has no collisions to report in an ordinary file', () => {
    expect(compareSchemas([readEaf(ANA, 'a.eaf')]).nearMisses).toEqual([]);
  });

  it('merges a near-miss pair onto one agreed name when the user says so', () => {
    const twoTiers = eafXml({
      types: { u: null },
      tiers: [
        { id: 'Phrase', type: 'u', anns: [['a1', 'hola', 0, 100]] },
        { id: 'phrase', type: 'u', anns: [['a2', 'adios', 200, 300]] },
      ],
    });
    const parsed = [readEaf(twoTiers, 'x.eaf')];
    // Untouched they are two tiers, reported as a near miss.
    expect(compareSchemas(parsed).nearMisses).toHaveLength(2 - 1);
    expect(compareSchemas(parsed).nodes).toHaveLength(2);

    // Merged onto "Phrase" they are one node carrying both tiers.
    const canonical = new Map([['phrase', 'Phrase']]);
    const merged = compareSchemas(parsed, canonical);
    expect(merged.nearMisses).toEqual([]);
    expect(merged.nodes).toHaveLength(1);
    expect(merged.nodes[0].baseName).toBe('Phrase');
    expect(merged.nodes[0].tierIds.sort()).toEqual(['Phrase', 'phrase']);

    // And the annotations of both land in the built document.
    const roles = { [merged.nodes[0].key]: ROLES.UTTERANCE };
    const doc = buildElanDocuments(parsed, merged.nodes, roles).documents[0];
    expect(doc.body).toBe('hola\nadios');
  });

  it('a merge makes a batch split by one misspelling consistent again', () => {
    const withName = (id) =>
      eafXml({ types: { u: null }, tiers: [{ id, type: 'u', anns: [['a1', 'hola', 0, 100]] }] });
    const parsed = [readEaf(withName('Phrase'), 'a.eaf'), readEaf(withName('phrase'), 'b.eaf')];
    // The typo splits the batch, and the near miss is found across the groups.
    const split = compareSchemas(parsed);
    expect(split.nodes).toHaveLength(2);
    expect(split.nearMisses).toEqual([
      { fold: 'phrase', names: ['Phrase', 'phrase'], differsBy: 'capitalization', mergeable: true },
    ]);
    // Merging is the way forward that does not mean editing the files in ELAN.
    const merged = compareSchemas(parsed, new Map([['phrase', 'Phrase']]));
    expect(merged.nodes).toHaveLength(1);
    expect(merged.nodes[0]).toMatchObject({ key: 'Phrase:u', fileCount: 2, others: [] });
  });

  it('refuses to offer a merge that renaming could not actually perform', () => {
    // Same folded name, different LINGUISTIC_TYPE. Renaming would make the two
    // rows read identically while leaving them two nodes, which is the exact
    // confusion this check exists to prevent, so merging is not on offer.
    const xml = eafXml({
      types: { ta: null, tb: null },
      tiers: [
        { id: 'Note', type: 'ta', anns: [['a1', 'hola', 0, 100]] },
        { id: 'note', type: 'tb', anns: [['a2', 'adios', 100, 200]] },
      ],
    });
    const result = compareSchemas([readEaf(xml, 'x.eaf')]);
    expect(result.nearMisses).toEqual([
      {
        fold: 'note',
        names: ['Note', 'note'],
        differsBy: 'capitalization',
        mergeable: false,
      },
    ]);
  });

  // H8-5: a child pair under a near-miss parent pair could never be merged,
  // and read "ELAN gives them different types" though the types were one.
  describe('a pair under a pair of parents that read alike', () => {
    const story = (phrase, translation) =>
      eafXml({
        types: { utt: null, assoc: 'Symbolic_Association' },
        tiers: [
          { id: phrase, type: 'utt', anns: [['a1', 'hola', 0, 100]] },
          { id: translation, type: 'assoc', parent: phrase, anns: [['t1', 'hi', 'a1', null]] },
        ],
      });
    const files = () => [
      readEaf(story('Phrase', 'Translation'), 'g1.eaf'),
      readEaf(story('phrase', 'translation'), 'g2.eaf'),
    ];

    it('says the parents differ, not the types', () => {
      const pair = compareSchemas(files()).nearMisses.find((g) => g.fold === 'translation');
      expect(pair).toMatchObject({ mergeable: false, parentsDiffer: true, mergeFirst: true });
    });

    it('says nothing of merging parents that do not read alike (REV-HFM-8)', () => {
      const parsed = [
        readEaf(story('Phrase', 'Translation'), 'g1.eaf'),
        readEaf(story('Line', 'translation'), 'g2.eaf'),
      ];
      const pair = compareSchemas(parsed).nearMisses.find((g) => g.fold === 'translation');
      expect(pair).toMatchObject({ mergeable: false, parentsDiffer: true });
      expect(pair.mergeFirst).toBeUndefined();
    });

    it('can be merged once its parents are, and the merge goes when they part again', () => {
      const groups = compareSchemas(files()).nearMisses;
      const merged = nearMissesUnder(files(), groups, { phrase: 'Phrase' });
      expect(merged.groups.find((g) => g.fold === 'translation').mergeable).toBe(true);

      const both = { phrase: 'Phrase', translation: 'Translation' };
      const built = compareSchemas(files(), new Map(Object.entries(both)));
      expect(built.nodes.every((n) => n.fileCount === 2)).toBe(true);
      expect(built.nodes.map((n) => n.baseName).sort()).toEqual(['Phrase', 'Translation']);

      const parted = nearMissesUnder(files(), groups, { ...both, phrase: 'separate' });
      expect(parted.groups.find((g) => g.fold === 'translation').mergeable).toBe(false);
      expect(parted.choices).toEqual({ phrase: 'separate' });
    });
  });

  it('catches near misses that are not about case at all', () => {
    const twoTiers = (a, b) =>
      eafXml({
        types: { u: null, s: 'Symbolic_Association' },
        tiers: [
          { id: a, type: 'u', anns: [['a1', 'hola', 0, 100]] },
          { id: b, type: 'u', anns: [['a2', 'adios', 100, 200]] },
        ],
      });
    // A trailing space, which nothing in the table would show.
    expect(compareSchemas([readEaf(twoTiers('ft', 'ft '), 'x.eaf')]).nearMisses).toEqual([
      { fold: 'ft', names: ['ft', 'ft '], differsBy: 'spacing', mergeable: true },
    ]);
    // Composed vs decomposed accents: the same word to a reader, two TIER_IDs.
    const nfc = 'caf\u00e9';
    const nfd = 'cafe\u0301';
    expect(compareSchemas([readEaf(twoTiers(nfc, nfd), 'y.eaf')]).nearMisses).toEqual([
      {
        fold: 'caf\u00e9',
        names: [nfc, nfd].sort(),
        differsBy: 'Unicode spelling',
        mergeable: true,
      },
    ]);
    // A zero-width space, which is invisible everywhere.
    expect(compareSchemas([readEaf(twoTiers('ref', 'ref\u200b'), 'z.eaf')]).nearMisses).toEqual([
      {
        fold: 'ref',
        names: ['ref', 'ref\u200b'].sort(),
        differsBy: 'invisible characters',
        mergeable: true,
      },
    ]);
    // And an ordinary pair of distinct names is not a near miss.
    expect(compareSchemas([readEaf(twoTiers('ref', 'gloss'), 'w.eaf')]).nearMisses).toEqual([]);
  });
});

describe('morph forms', () => {
  it('strips the joint and reads a clitic off "="', () => {
    expect(readMorphForm('perro')).toEqual({ form: 'perro', morphType: null });
    // "-" says a boundary is present but not what sits on either side.
    expect(readMorphForm('-s')).toEqual({ form: 's', morphType: null });
    expect(readMorphForm('=lo')).toEqual({ form: 'lo', morphType: 'enclitic' });
  });

  it('reads a word whose only morph spells it, joint and all, as unanalyzed', () => {
    const file = toolboxFile('Bo', [
      {
        id: 'u1',
        text: 'go- me- going',
        begin: 0,
        end: 1000,
        words: [
          { id: 'w1', form: 'go-', morphs: [{ id: 'm1', form: 'go-' }] },
          { id: 'w2', form: 'me-', previous: 'w1', morphs: [{ id: 'm2', form: 'me' }] },
          { id: 'w3', form: 'going', previous: 'w2', morphs: [{ id: 'm3', form: 'going' }] },
        ],
      },
    ]);
    const doc = buildFrom([[file, 'bo.eaf']]).build.documents[0];
    // "me" is not spelled as its word, so it is a morpheme of its own.
    expect(doc.words.map((w) => w.morphemes.map((m) => m.form))).toEqual([[], ['me'], []]);
  });

  it('strips a trailing joint too, and reads a proclitic off "="', () => {
    expect(readMorphForm('me-')).toEqual({ form: 'me', morphType: null });
    expect(readMorphForm('se=')).toEqual({ form: 'se', morphType: 'proclitic' });
    expect(readMorphForm(' -a- ')).toEqual({ form: 'a', morphType: null });
    expect(readMorphForm('-')).toEqual({ form: '', morphType: null });
    expect(readMorphForm('N-...-i')).toEqual({ form: 'N-...-i', morphType: null });
  });
});

describe('matchMediaFiles', () => {
  const file = (name) => ({ name });
  const eaf = (fileName, referenced = null) => ({
    fileName,
    media: referenced ? [{ relativeUrl: `./${referenced}`, url: '', mimeType: 'video/mp4' }] : [],
  });

  it('pairs a file with the .eaf that names it, whatever it is called', () => {
    const video = file('oni-lifestory-ah-c.mp4');
    const { byFile, unmatched, missing } = matchMediaFiles(
      [eaf('oni-lifestory-ah.eaf', 'oni-lifestory-ah-c.mp4')],
      [video],
    );
    expect(byFile.get('oni-lifestory-ah.eaf')).toBe(video);
    expect(unmatched).toEqual([]);
    expect(missing).toEqual([]);
  });

  it('still pairs a recording that was converted to another format', () => {
    const audio = { name: 'oni-lifestory-ah-c.mp3' };
    const { byFile, missing } = matchMediaFiles(
      [eaf('oni-lifestory-ah.eaf', 'oni-lifestory-ah-c.mp4')],
      [audio],
    );
    expect(byFile.get('oni-lifestory-ah.eaf')).toBe(audio);
    expect(missing).toEqual([]);
  });

  it('pairs a file the .eaf names percent-encoded (H2-13-1)', () => {
    const market = file('Market talk 2024.wav');
    const sesion = file('Sesión 12 Kofi.wav');
    const { byFile, unmatched, missing } = matchMediaFiles(
      [
        {
          fileName: 'mt.eaf',
          media: [
            {
              url: 'file:///D:/fieldwork/Market%20talk%202024.wav',
              relativeUrl: '../Market%20talk%202024.wav',
              mimeType: 'audio/x-wav',
            },
          ],
        },
        eaf('s12.eaf', 'Sesi%C3%B3n%2012%20Kofi.wav'),
        // A malformed escape is the name as written.
        eaf('pct.eaf', '100%.wav'),
      ],
      [market, sesion],
    );
    expect(byFile.get('mt.eaf')).toBe(market);
    expect(byFile.get('s12.eaf')).toBe(sesion);
    expect(unmatched).toEqual([]);
    expect(missing).toEqual(['100%.wav']);
  });

  it('pairs a file named with an escape in it by its name as written first (REV-G3-4)', () => {
    const raw = file('a%20b.wav');
    const spaced = file('a b.wav');
    const one = matchMediaFiles([eaf('x.eaf', 'a%20b.wav')], [raw]);
    expect(one.byFile.get('x.eaf')).toBe(raw);
    expect(one.missing).toEqual([]);
    // Both chosen: the name as written wins, the decoded one is left over.
    const both = matchMediaFiles([eaf('x.eaf', 'a%20b.wav')], [spaced, raw]);
    expect(both.byFile.get('x.eaf')).toBe(raw);
    expect(both.unmatched).toEqual([spaced]);
  });

  it("matches the recording plaid-igt's own export names, kept name escapes and all (REV-G3-4)", () => {
    for (const kept of ['Market%20talk.wav', 'Market talk.wav', 'Sesión 12.wav']) {
      const xml = buildEafDocument(
        {
          document: {
            id: 'd1',
            name: 'Doc',
            mediaUrl: '/api/v1/documents/d1/media?v=1-5',
            metadata: { 'Media file': kept },
          },
          body: 'hola',
          sortedSentences: [makeSentence({ begin: 0, end: 4, tokens: [] })],
          alignmentTokens: [],
        },
        { orthographies: [], wordFields: [], morphFields: [], sentFields: [] },
        { exportedAt: '2026-01-01T00:00:00Z' },
      );
      const recording = file(kept);
      const { byFile, missing } = matchMediaFiles([readEaf(xml, 'Doc.eaf')], [recording]);
      expect(missing).toEqual([]);
      expect(byFile.get('Doc.eaf')).toBe(recording);
    }
  });

  it('falls back to a file whose stem matches the .eaf', () => {
    const audio = file('story.wav');
    const { byFile } = matchMediaFiles([eaf('story.eaf', 'recorded-2019.wav')], [audio]);
    expect(byFile.get('story.eaf')).toBe(audio);
  });

  it('claims each file once, so two .eafs cannot take the same recording', () => {
    const one = file('a.mp4');
    const { byFile, missing } = matchMediaFiles(
      [eaf('a.eaf', 'a.mp4'), eaf('b.eaf', 'a.mp4')],
      [one],
    );
    expect(byFile.get('a.eaf')).toBe(one);
    expect(byFile.has('b.eaf')).toBe(false);
    expect(missing).toEqual(['a.mp4']);
  });

  it('matches a name written in another Unicode normalization, in any case', () => {
    // macOS writes the accents as combining marks, FieldWorks and ELAN as one character.
    const nfd = file('Narración_Ñandú.WAV'.normalize('NFD'));
    const { byFile, unmatched, missing } = matchMediaFiles(
      [eaf('a.eaf', 'narración_ñandú.wav'.normalize('NFC'))],
      [nfd],
    );
    expect(byFile.get('a.eaf')).toBe(nfd);
    expect(unmatched).toEqual([]);
    expect(missing).toEqual([]);
    // And by stem, with another extension.
    const mp3 = file('Narración.mp3'.normalize('NFD'));
    expect(matchMediaFiles([eaf('b.eaf', 'Narración.wav')], [mp3]).byFile.get('b.eaf')).toBe(mp3);
  });

  it('pairs two names that differ only in case each with its own recording', () => {
    // Core lets "Story?" and "story" be two documents, and the export names
    // them Story.TextGrid and story.TextGrid, each with its own recording.
    const upper = file('Story.wav');
    const lower = file('story.wav');
    for (const pool of [
      [upper, lower],
      [lower, upper],
    ]) {
      // A TextGrid names no recording: it is paired by its own name.
      const grids = matchMediaFiles([eaf('story.TextGrid'), eaf('Story.TextGrid')], pool);
      expect(grids.byFile.get('story.TextGrid')).toBe(lower);
      expect(grids.byFile.get('Story.TextGrid')).toBe(upper);
      // An .eaf names its recording, by its full name or by its stem.
      const eafs = matchMediaFiles([eaf('a.eaf', 'story.wav'), eaf('b.eaf', 'Story.mp4')], pool);
      expect(eafs.byFile.get('a.eaf')).toBe(lower);
      expect(eafs.byFile.get('b.eaf')).toBe(upper);
    }
  });

  it('with shared, gives one recording to every entry that names it', () => {
    const one = file('session.wav');
    const { byFile, unmatched, missing } = matchMediaFiles(
      [eaf('a', 'session.wav'), eaf('b', 'session.wav'), eaf('c', 'other.wav')],
      [one],
      { shared: true },
    );
    expect(byFile.get('a')).toBe(one);
    expect(byFile.get('b')).toBe(one);
    expect(unmatched).toEqual([]);
    expect(missing).toEqual(['other.wav']);
  });

  it('names a missing recording once however many entries want it', () => {
    const { missing } = matchMediaFiles([eaf('a', 'x.wav'), eaf('b', 'x.wav')], [], {
      shared: true,
    });
    expect(missing).toEqual(['x.wav']);
  });

  it('reports what nobody claimed and what nobody supplied', () => {
    const spare = file('unrelated.mp4');
    const { byFile, unmatched, missing } = matchMediaFiles(
      [eaf('a.eaf', 'a.mp4'), eaf('b.eaf')],
      [spare],
    );
    expect(byFile.size).toBe(0);
    expect(unmatched).toEqual([spare]);
    expect(missing).toEqual(['a.mp4']); // b.eaf names none, so it is not missing one
  });
});

describe('alignSegments', () => {
  it('places multi-word segments in order', () => {
    const body = 'los perros corren aqui';
    expect(alignSegments(body, 0, body.length, ['los perros', 'corren aqui'])).toEqual([
      { beginU16: 0, endU16: 10 },
      { beginU16: 11, endU16: 22 },
    ]);
  });

  it('returns null for a segment whose text is not there', () => {
    const body = 'los perros';
    expect(alignSegments(body, 0, body.length, ['gatos'])).toEqual([null]);
  });
});

// ---- round trip against our own exporter -----------------------------------

describe('round trip starting from a .eaf', () => {
  // The other direction from the test below: begin at a file, import it, export
  // it, and compare the two FILES. Tier names legitimately change (structural
  // tiers take our own default names), so the comparison is by role.
  const rolesToValues = (xml) => {
    const eaf = readEaf(xml, 'x.eaf');
    const { nodes } = compareSchemas([eaf]);
    const roles = suggestRoles(nodes);
    const roleOfTier = new Map();
    for (const n of nodes)
      for (const id of n.tierIds) roleOfTier.set(id, roles[n.key] ?? ROLES.OFF);
    const out = {};
    for (const tier of eaf.tiers) {
      const role = roleOfTier.get(tier.id) ?? ROLES.OFF;
      const field = [ROLES.SENTENCE_FIELD, ROLES.WORD_FIELD, ROLES.MORPH_FIELD].includes(role);
      const key = field ? `${role}:${tier.baseName}` : role;
      const vals = tier.annotations.map((a) => String(a.value ?? '').trim()).filter(Boolean);
      out[key] = [...(out[key] || []), ...vals];
    }
    return out;
  };

  // The build model in the shape buildEafDocument reads.
  const toIgtDoc = (doc) => ({
    document: { id: 'd1', name: doc.name, mediaUrl: null, metadata: doc.metadata },
    body: doc.body,
    sortedSentences: doc.sentences.map((s, si) => ({
      id: `s${si}`,
      begin: s.begin,
      end: s.end,
      annotations: Object.fromEntries(Object.entries(s.fields).map(([k, v]) => [k, { value: v }])),
      tokens: doc.words
        .filter((w) => w.sentenceIndex === si)
        .map((w, wi) => ({
          id: `w${si}_${wi}`,
          begin: w.begin,
          end: w.end,
          content: doc.body.slice(w.begin, w.end),
          orthographies: {},
          annotations: Object.fromEntries(
            Object.entries(w.fields).map(([k, v]) => [k, { value: v }]),
          ),
          morphemes: w.morphemes.map((m, mi) => ({
            id: `m${si}_${wi}_${mi}`,
            metadata: { form: m.form, morphType: m.morphType },
            annotations: Object.fromEntries(
              Object.entries(m.fields).map(([k, v]) => [k, { value: v }]),
            ),
          })),
        })),
    })),
  });

  it('reproduces every value when the source file agrees with itself', () => {
    const original = ANA;
    const parsed = [readEaf(original, 'ana.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    const build = buildElanDocuments(parsed, nodes, roles);

    const exported = buildEafDocument(
      toIgtDoc(build.documents[0]),
      {
        orthographies: [],
        wordFields: ['ps'],
        morphFields: ['ge'],
        sentFields: ['ft'],
        segmentMorphemes: true,
        // On, which is what makes the morph tier come back spelling its
        // boundaries the way the source file spelled them ("-s", not "s").
        affixMarkers: true,
        perSpeaker: false,
      },
      { exportedAt: '2026-01-01T00:00:00Z', author: 'test' },
    );

    const before = rolesToValues(original);
    const after = rolesToValues(exported);
    expect(after[ROLES.UTTERANCE]).toEqual(before[ROLES.UTTERANCE]);
    expect(after[ROLES.WORD]).toEqual(before[ROLES.WORD]);
    expect(after[ROLES.MORPHEME]).toEqual(before[ROLES.MORPHEME]);
    expect(after[`${ROLES.SENTENCE_FIELD}:ft`]).toEqual(before[`${ROLES.SENTENCE_FIELD}:ft`]);
    expect(after[`${ROLES.MORPH_FIELD}:ge`]).toEqual(before[`${ROLES.MORPH_FIELD}:ge`]);
  });
});

describe('round trip through the .eaf exporter', () => {
  const span = (v) => ({ value: v });
  const sourceDoc = {
    document: { id: 'd1', name: 'Cuento', mediaUrl: null, metadata: { Source: 'notes' } },
    body: 'los perros corren',
    sortedSentences: [
      {
        id: 's1',
        begin: 0,
        end: 17,
        annotations: { Translation: span('The dogs run.') },
        tokens: [
          {
            id: 'w1',
            begin: 0,
            end: 3,
            content: 'los',
            orthographies: { IPA: 'los' },
            annotations: { POS: span('DET') },
            morphemes: [],
          },
          {
            id: 'w2',
            begin: 4,
            end: 10,
            content: 'perros',
            orthographies: {},
            annotations: { POS: span('NOUN') },
            morphemes: [
              {
                id: 'm1',
                metadata: { form: 'perro', morphType: 'stem' },
                // The derived type the exporter reads, as the view gives it.
                morphType: 'stem',
                annotations: { Gloss: span('dog') },
              },
              {
                id: 'm2',
                metadata: { form: 's', morphType: 'enclitic' },
                morphType: 'enclitic',
                annotations: { Gloss: span('PL') },
              },
            ],
          },
          {
            id: 'w3',
            begin: 11,
            end: 17,
            content: 'corren',
            orthographies: {},
            annotations: { POS: span('VERB') },
            morphemes: [],
          },
        ],
      },
    ],
    alignmentTokens: [
      { id: 'a1', begin: 0, end: 17, metadata: { timeBegin: 1.25, timeEnd: 3.5, speaker: 'Ana' } },
    ],
  };

  it('comes back with the same text, tiers, glosses and times', () => {
    const xml = buildEafDocument(
      sourceDoc,
      {
        orthographies: ['IPA'],
        wordFields: ['POS'],
        morphFields: ['Gloss'],
        sentFields: ['Translation'],
        segmentMorphemes: true,
        affixMarkers: true,
        perSpeaker: true,
      },
      { exportedAt: '2026-01-01T00:00:00.000Z' },
    );
    const { build } = buildFrom([[xml, 'Cuento.eaf']]);
    const doc = build.documents[0];

    expect(doc.name).toBe('Cuento');
    expect(doc.metadata.Source).toBe('notes');
    expect(doc.body).toBe('los perros corren');
    expect(doc.sentences[0].fields).toEqual({ Translation: 'The dogs run.' });
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'los',
      'perros',
      'corren',
    ]);
    expect(doc.words.map((w) => w.fields.POS)).toEqual(['DET', 'NOUN', 'VERB']);
    expect(doc.words[0].fields['orthog:IPA']).toBe('los');
    expect(doc.words[1].morphemes.map((m) => [m.form, m.fields.Gloss])).toEqual([
      ['perro', 'dog'],
      ['s', 'PL'],
    ]);
    // "=" survives the trip as a clitic; "-" asserts nothing, by design.
    expect(doc.words[1].morphemes[1].morphType).toBe('enclitic');
    expect(doc.alignments).toEqual([
      { begin: 0, end: 17, timeBegin: 1.25, timeEnd: 3.5, speaker: 'Ana' },
    ]);
  });
});

// ---- a FLEx text brought in with ELAN's own "Import FLEx" -----------------
// The shape of a real file a user could not import: a blank, time-aligned
// paragraph tier at the top with the phrases Included_In it, tiers named
// `<speaker>_<level>-<item>-<writing system>`, a morph type tier, analysis
// tiers added in ELAN under the segment number, and made-up whole-second
// times with no recording.

// `shape` is how the FLEx export was set up, which varies between the texts of
// one corpus: 'phrase' exports the phrase line, 'segnum' does not (so the
// segment number is the phrase tier, under the paragraph), and 'top' exports
// neither paragraph nor phrase line (the segment number is a top tier).
const flexViaElan = ({ media = null, shape = 'phrase' } = {}) =>
  eafXml({
    media,
    types: {
      paragraph: null,
      phrase: 'Included_In',
      'phrase-top': null,
      'phrase-item': 'Symbolic_Association',
      word: 'Symbolic_Subdivision',
      'word-item': 'Symbolic_Association',
      morph: 'Symbolic_Subdivision',
      'morph-item': 'Symbolic_Association',
      Mood: 'Symbolic_Association',
      txt: null,
    },
    tiers: reshapeFlexTiers(shape, [
      { id: 'interlinear-text-title-en', type: 'txt', anns: [['t1', 'A walk', 0, 40000]] },
      { id: 'A_paragraph', type: 'paragraph', anns: [['p1', '', 0, 40000]] },
      {
        id: 'A_phrase-txt-qaa-x-dim',
        type: 'phrase',
        parent: 'A_paragraph',
        anns: [
          ['s1', 'Joy walked', 0, 20000],
          ['s2', 'sat', 20000, 40000],
        ],
      },
      {
        id: 'A_phrase-gls-en',
        type: 'phrase-item',
        parent: 'A_phrase-txt-qaa-x-dim',
        anns: [
          ['g1', 'Joy walked.', 's1'],
          ['g2', 'Joy sat.', 's2'],
        ],
      },
      {
        id: 'A_phrase-segnum-en',
        type: 'phrase-item',
        parent: 'A_phrase-txt-qaa-x-dim',
        anns: [
          ['n1', '1', 's1'],
          ['n2', '2', 's2'],
        ],
      },
      {
        id: 'Mood',
        type: 'Mood',
        parent: 'A_phrase-segnum-en',
        anns: [
          ['md1', 'declarative', 'n1'],
          ['md2', 'realis', 'n2'],
        ],
      },
      {
        id: 'A_word-txt-qaa-x-dim',
        type: 'word',
        parent: 'A_phrase-txt-qaa-x-dim',
        anns: [
          ['w1', 'Joy', 's1'],
          ['w2', 'walked', 's1', 'w1'],
          ['w3', '[0]', 's2'],
          ['w4', 'sat', 's2', 'w3'],
          ['w5', '', 's2', 'w4'],
        ],
      },
      {
        id: 'A_word-gls-en',
        type: 'word-item',
        parent: 'A_word-txt-qaa-x-dim',
        anns: [
          ['wg2', 'walk.PST', 'w2'],
          ['wg3', '3SG', 'w3'],
          ['wg4', 'sit.PST', 'w4'],
        ],
      },
      {
        id: 'A_word-pos-en',
        type: 'word-item',
        parent: 'A_word-txt-qaa-x-dim',
        anns: [['wp2', 'v', 'w2']],
      },
      {
        id: 'A_word-txt-dis-Latn-AF',
        type: 'word-item',
        parent: 'A_word-txt-qaa-x-dim',
        anns: [
          ['wo2', 'uokt', 'w2'],
          ['wo5', '.', 'w5'],
        ],
      },
      {
        id: 'A_morph-txt-qaa-x-dim',
        type: 'morph',
        parent: 'A_word-txt-qaa-x-dim',
        anns: [
          ['m1', 'walk', 'w2'],
          ['m2', '-ed', 'w2', 'm1'],
        ],
      },
      {
        id: 'A_morph-gls-en',
        type: 'morph-item',
        parent: 'A_morph-txt-qaa-x-dim',
        anns: [
          ['mg1', 'walk', 'm1'],
          ['mg2', 'PST', 'm2'],
        ],
      },
      {
        id: 'A_morph-cf-qaa-x-dim',
        type: 'morph-item',
        parent: 'A_morph-txt-qaa-x-dim',
        anns: [['mc1', 'walk', 'm1']],
      },
      {
        id: 'A_morph-type',
        type: 'morph-item',
        parent: 'A_morph-txt-qaa-x-dim',
        anns: [
          ['mt1', 'stem', 'm1'],
          ['mt2', 'suffix', 'm2'],
        ],
      },
    ]),
  });

// The phrase line taken out of a flexViaElan file, its children moved onto
// the segment-number tier as a FLEx export without it writes them.
function reshapeFlexTiers(shape, tiers) {
  if (shape === 'phrase') return tiers;
  const phrase = 'A_phrase-txt-qaa-x-dim';
  const segnum = 'A_phrase-segnum-en';
  const phraseTier = tiers.find((t) => t.id === phrase);
  const numberOf = Object.fromEntries(
    tiers.find((t) => t.id === segnum).anns.map(([id, , ref]) => [ref, id]),
  );
  return tiers
    .filter((t) => t.id !== phrase && (shape !== 'top' || t.id !== 'A_paragraph'))
    .map((t) => {
      if (t.id === segnum) {
        return {
          ...t,
          type: shape === 'top' ? 'phrase-top' : 'phrase',
          parent: shape === 'top' ? undefined : 'A_paragraph',
          anns: t.anns.map(([id, value, ref]) => {
            const [, , begin, end] = phraseTier.anns.find((a) => a[0] === ref);
            return [id, value, begin, end];
          }),
        };
      }
      if (t.parent !== phrase) return t;
      return {
        ...t,
        parent: segnum,
        anns: t.anns.map(([id, value, ref, previous]) => [id, value, numberOf[ref], previous]),
      };
    });
}

describe('a FLEx text brought in with ELAN', () => {
  const setup = (opts) => {
    const parsed = [readEaf(flexViaElan(opts), 'walk.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    const role = (name) => roles[nodes.find((n) => n.baseName === name).key];
    return { parsed, nodes, roles, role };
  };

  it('takes the phrases as the sentences, not the blank paragraph tier above them', () => {
    const { nodes, roles, role } = setup();
    expect(role('A_paragraph')).toBe(ROLES.OFF);
    expect(role('A_phrase-txt-qaa-x-dim')).toBe(ROLES.UTTERANCE);
    expect(role('A_word-txt-qaa-x-dim')).toBe(ROLES.WORD);
    expect(role('A_morph-txt-qaa-x-dim')).toBe(ROLES.MORPHEME);
    expect(role('A_morph-type')).toBe(ROLES.MORPH_TYPE);
    expect(role('A_word-txt-dis-Latn-AF')).toBe(ROLES.ORTHOGRAPHY);
    expect(role('A_phrase-segnum-en')).toBe(ROLES.OFF);
    expect(role('Mood')).toBe(ROLES.SENTENCE_FIELD);
    expect(validateRoles(nodes, roles)).toEqual([]);
  });

  it('takes a field under a root tier whose type is declared an association', () => {
    // As in DoReCo's files: the time-aligned root's type says Symbolic_Association.
    const node = (key, parentKey, stereotype) => ({
      key,
      parentKey,
      stereotype,
      name: key,
      annotationCount: 1,
      filledCount: 1,
    });
    const nodes = [
      node('ref', null, 'Symbolic_Association'),
      node('ref/ft', 'ref', 'Symbolic_Association'),
      node('ref/wd', 'ref', 'Included_In'),
    ];
    const roles = { ref: ROLES.UTTERANCE, 'ref/ft': ROLES.SENTENCE_FIELD, 'ref/wd': ROLES.WORD };
    expect(validateRoles(nodes, roles)).toEqual([]);
  });

  it('refuses a sentence tier that holds no text', () => {
    const { nodes, roles } = setup();
    const byName = (name) => nodes.find((n) => n.baseName === name).key;
    const wrong = {
      ...roles,
      [byName('A_paragraph')]: ROLES.UTTERANCE,
      [byName('A_phrase-txt-qaa-x-dim')]: ROLES.OFF,
    };
    expect(validateRoles(nodes, wrong)).toContain(
      '"A_paragraph" holds no text. Choose the tier that holds the sentences.',
    );
  });

  // The sentence tiers whose text is written from the words.
  const fromWords = (nodes, roles) => ({
    textFromWords: nodes.filter((n) => roles[n.key] === ROLES.UTTERANCE).map((n) => n.key),
  });

  it('writes each sentence from its words, zero words and punctuation included', () => {
    const { parsed, nodes, roles } = setup();
    const doc = buildElanDocuments(parsed, nodes, roles, fromWords(nodes, roles)).documents[0];
    // The phrase line says only "sat". The words say who: the zero argument
    // is a word with a gloss of its own, and the full stop is FLEx's.
    expect(doc.body).toBe('Joy walked\n[0] sat.');
    const at = (w) => doc.body.slice(w.begin, w.end);
    expect(doc.words.map(at)).toEqual(['Joy', 'walked', '[0]', 'sat']);
    expect(doc.words[2].fields).toEqual({ Gloss: '3SG' });
    expect(doc.warnings.some((w) => /aligned by position|no text left/.test(w))).toBe(false);
  });

  it('finds the punctuation of a blank word by its value, whatever its tier is named', () => {
    const renamed = flexViaElan().replaceAll('A_word-txt-dis-Latn-AF', 'spelling');
    const parsed = [readEaf(renamed, 'walk.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = suggestRoles(nodes);
    const doc = buildElanDocuments(parsed, nodes, roles, fromWords(nodes, roles)).documents[0];
    expect(doc.body).toBe('Joy walked\n[0] sat.');
  });

  it('reads the phrase line as the text where its words are in it, else the words', () => {
    const { parsed, nodes, roles } = setup();
    const doc = buildElanDocuments(parsed, nodes, roles).documents[0];
    // The second phrase line says only "sat", the words "[0] sat".
    expect(doc.body).toBe('Joy walked\n[0] sat.');
    expect(doc.sentences.map((s) => s.fields['A_phrase-txt-qaa-x-dim'] ?? null)).toEqual([
      null,
      'sat',
    ]);
    expect(english(doc.warnings)).toContain(
      '1 sentence of “A_phrase-txt-qaa-x-dim” takes its text from the words, which are not all found in its text. That text is kept as the field “A_phrase-txt-qaa-x-dim”.',
    );
  });

  it('suggests writing the text from the words, which a person may undo', () => {
    let s = adoptBatch(emptySession(), [readEaf(flexViaElan(), 'walk.eaf')]);
    const media = { byFile: new Map(), tracks: new Map() };
    const build = sessionBuild(s, { media });
    const [[key, from]] = Object.entries(build.textFrom);
    expect(from).toEqual({
      value: TEXT_FROM.WORDS,
      suggested: TEXT_FROM.WORDS,
      chosen: false,
      keepsField: true,
      sentences: 2,
      fromWords: 2,
      files: ['walk.eaf'],
    });
    expect(build.documents[0].body).toBe('Joy walked\n[0] sat.');
    // The phrase line is kept as a field, named as the FLEx importer names
    // its siblings, and a person may name it otherwise.
    expect(s.fieldNames[key]).toBe('Text');
    expect(build.documents[0].sentences[1].fields.Text).toBe('sat');
    const renamed = sessionBuild(setName(s, key, 'Phrase'), { media });
    expect(renamed.documents[0].sentences[1].fields.Phrase).toBe('sat');
    expect(renamed.schema.fields.map((f) => f.name)).toContain('Phrase');
    s = setTextFrom(s, key, TEXT_FROM.TIER);
    const own = sessionBuild(s, { media });
    expect(own.textFrom[key]).toEqual({
      value: TEXT_FROM.TIER,
      suggested: TEXT_FROM.WORDS,
      chosen: true,
      keepsField: true,
      sentences: 2,
      fromWords: 1,
      files: ['walk.eaf'],
    });
    // The words are not all in the second phrase line, so that sentence
    // still takes its text from the words, and keeps the phrase line.
    expect(own.documents[0].body).toBe('Joy walked\n[0] sat.');
    expect(own.documents[0].sentences[1].fields.Text).toBe('sat');
  });

  it('reads a field below the segment number, and names the fields as the FLEx importer does', () => {
    const { parsed, nodes, roles } = setup();
    const build = buildElanDocuments(parsed, nodes, roles);
    const doc = build.documents[0];
    expect(doc.sentences.map((s) => s.fields)).toEqual([
      { Translation: 'Joy walked.', Mood: 'declarative' },
      // The phrase line, kept: its words are not all in it.
      { Translation: 'Joy sat.', Mood: 'realis', 'A_phrase-txt-qaa-x-dim': 'sat' },
    ]);
    expect(doc.words[1].fields).toEqual({
      Gloss: 'walk.PST',
      POS: 'v',
      'orthog:dis-Latn-AF': 'uokt',
    });
    expect(doc.words[1].morphemes).toEqual([
      { form: 'walk', morphType: 'stem', fields: { Gloss: 'walk', 'Citation Form': 'walk' } },
      { form: 'ed', morphType: 'suffix', fields: { Gloss: 'PST' } },
    ]);
    expect(build.schema.fields).toEqual([
      { name: 'A_phrase-txt-qaa-x-dim', scope: 'Sentence', lang: 'qaa-x-dim' },
      { name: 'Translation', scope: 'Sentence', lang: 'en' },
      { name: 'Mood', scope: 'Sentence', lang: null },
      { name: 'Gloss', scope: 'Word', lang: 'en' },
      { name: 'POS', scope: 'Word', lang: 'en' },
      { name: 'Gloss', scope: 'Morpheme', lang: 'en' },
      { name: 'Citation Form', scope: 'Morpheme', lang: 'qaa-x-dim' },
    ]);
    expect(build.schema.orthographies).toEqual(['dis-Latn-AF']);
  });

  it('leaves out whole-second times when the text is from the words and no recording is named', () => {
    const { parsed, nodes, roles } = setup();
    const doc = buildElanDocuments(parsed, nodes, roles, fromWords(nodes, roles)).documents[0];
    expect(doc.alignments).toEqual([]);
    expect(doc.warnings.some((w) => /placeholders/.test(w))).toBe(true);
    // Read from the phrase line, the times are the file's, whatever its tier
    // names.
    const own = buildElanDocuments(parsed, nodes, roles).documents[0];
    expect(own.alignments).toHaveLength(2);
  });

  it('keeps the same times when the file names its recording', () => {
    const { parsed, nodes, roles } = setup({ media: 'walk.wav' });
    const doc = buildElanDocuments(parsed, nodes, roles, fromWords(nodes, roles)).documents[0];
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 20],
      [20, 40],
    ]);
  });
});

describe('a batch of FLEx texts exported in different shapes', () => {
  const batch = () => [
    readEaf(flexViaElan(), 'a.eaf'),
    readEaf(flexViaElan(), 'b.eaf'),
    readEaf(flexViaElan({ shape: 'segnum' }), 'c.eaf'),
    readEaf(flexViaElan({ shape: 'top' }), 'd.eaf'),
  ];

  it('gives each sentence tier name its rows, as any other tier', () => {
    const result = compareSchemas(batch());
    expect(result.groups).toHaveLength(3);
    const sentences = result.nodes.filter((n) => result.suggested[n.key] === ROLES.UTTERANCE);
    expect(sentences.map((n) => [n.baseName, n.files])).toEqual([
      ['A_phrase-txt-qaa-x-dim', ['a.eaf', 'b.eaf']],
      ['A_phrase-segnum-en', ['c.eaf', 'd.eaf']],
    ]);
    // The tiers below are a row for each sentence tier they hang from.
    expect(result.nodes.filter((n) => n.baseName === 'Mood')).toHaveLength(2);
    expect(result.nodes.find((n) => n.baseName === 'A_paragraph').fileCount).toBe(3);
    expect(validateBatch(result, result.suggested)).toEqual([]);
  });

  it('writes the text of every file from its words, the segment numbers too', () => {
    const s = adoptBatch(emptySession(), batch());
    const build = sessionBuild(s, { media: { byFile: new Map(), tracks: new Map() } });
    expect(Object.values(build.textFrom).map((t) => t.value)).toEqual([
      TEXT_FROM.WORDS,
      TEXT_FROM.WORDS,
    ]);
    expect(build.documents.map((d) => d.body)).toEqual(Array(4).fill('Joy walked\n[0] sat.'));
    // A segment number is not kept as a field, in the files of either shape.
    expect(Object.values(build.textFrom).map((t) => t.keepsField)).toEqual([true, false]);
    const kept = build.documents.map((d) => Object.keys(d.sentences[0].fields).sort());
    expect(kept).toEqual([
      ['Mood', 'Text', 'Translation'],
      ['Mood', 'Text', 'Translation'],
      ['Mood', 'Translation'],
      ['Mood', 'Translation'],
    ]);
  });

  it('builds every file as it would be built alone', () => {
    const files = batch();
    const result = compareSchemas(files);
    const built = buildElanBatch(result, result.suggested);
    expect(built.documents.map((d) => d.id)).toEqual(['a.eaf', 'b.eaf', 'c.eaf', 'd.eaf']);
    const alone = files.map((f) => {
      const one = compareSchemas([f]);
      return buildElanDocuments([f], one.nodes, one.suggested).documents[0];
    });
    const shapeOf = ({ body, sentences, words }) => ({ body, sentences, words });
    expect(built.documents.map(shapeOf)).toEqual(alone.map(shapeOf));
    // The segment number is no field.
    expect(built.documents[3].sentences[0].fields).toEqual({
      Translation: 'Joy walked.',
      Mood: 'declarative',
    });
    expect(built.stats.files).toBe(4);
    expect(built.stats.sentences).toBe(8);
    expect(built.schema.fields.filter((f) => f.name === 'Mood')).toHaveLength(1);
  });

  it('applies a role chosen on a row to every file in it', () => {
    const result = compareSchemas(batch());
    const mood = result.nodes.find((n) => n.baseName === 'Mood');
    const built = buildElanBatch(result, { ...result.suggested, [mood.key]: ROLES.OFF });
    const inRow = built.documents.filter((d) => mood.files.includes(d.id));
    expect(inRow.every((d) => d.sentences.every((s) => !('Mood' in s.fields)))).toBe(true);
    expect(built.stats.skipped.find((s) => s.label === 'Mood').values).toBe(4);
  });

  it('gives a tier that is two different things a row for each, and imports both', () => {
    // `Mood` under the words in one file and under the sentences in the
    // others: a row for each, answered on its own.
    const wordMood = flexViaElan().replace(
      /<TIER TIER_ID="Mood" LINGUISTIC_TYPE_REF="Mood" PARENT_REF="A_phrase-segnum-en">.*?<\/TIER>/,
      '<TIER TIER_ID="Mood" LINGUISTIC_TYPE_REF="Mood" PARENT_REF="A_word-txt-qaa-x-dim"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="md9" ANNOTATION_REF="w1"><ANNOTATION_VALUE>x</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>',
    );
    const result = compareSchemas([batch()[0], batch()[1], readEaf(wordMood, 'odd.eaf')]);
    const moods = result.nodes.filter((n) => n.baseName === 'Mood');
    expect(moods.map((n) => [result.suggested[n.key], n.files])).toEqual([
      [ROLES.SENTENCE_FIELD, ['a.eaf', 'b.eaf']],
      [ROLES.WORD_FIELD, ['odd.eaf']],
    ]);
    expect(moods[0].others).toEqual([moods[1].key]);
    expect(moods[1].others).toEqual([moods[0].key]);
    expect(validateBatch(result, result.suggested)).toEqual([]);
    const built = buildElanBatch(result, result.suggested);
    expect(built.documents).toHaveLength(3);
    expect(built.documents[2].words[0].fields.Mood).toBe('x');
    expect(built.documents[0].sentences[0].fields.Mood).toBe('declarative');
    // Each row is its own answer.
    const off = buildElanBatch(result, { ...result.suggested, [moods[1].key]: ROLES.OFF });
    expect(off.documents[2].words[0].fields.Mood).toBeUndefined();
    expect(off.documents[0].sentences[0].fields.Mood).toBe('declarative');
  });
});

// A top tier of ids, the text one to one below it, and the words below it in
// time: the shape of a DoReCo file, with made-up words.
const idTopFile = ({ wordsUnder = 'all' } = {}) =>
  eafXml({
    types: { ref: null, tx: 'Symbolic_Association', ft: 'Symbolic_Association', wd: 'Included_In' },
    tiers: [
      {
        id: 'ref',
        type: 'ref',
        anns: [
          ['r1', 'k01', 0, 1000],
          ['r2', 'k02', 1000, 2000],
        ],
      },
      {
        id: 'tx',
        type: 'tx',
        parent: 'ref',
        anns: [
          ['t1', 'ko lotupa, seri.', 'r1'],
          ['t2', 'pa mi.', 'r2'],
        ],
      },
      {
        id: 'ft',
        type: 'ft',
        parent: 'ref',
        anns: [
          ['f1', 'one two three', 'r1'],
          ['f2', 'four five', 'r2'],
        ],
      },
      {
        id: 'wd',
        type: 'wd',
        parent: 'ref',
        anns: [
          ['w1', 'ko', 0, 300],
          ['w2', 'lotupa', 300, 600],
          ['w3', 'seri', 600, 1000],
          ['w4', 'pa', 1000, 1500],
          ['w5', 'mi', 1500, 2000],
        ].slice(0, wordsUnder === 'first' ? 3 : 5),
      },
    ],
  });

describe('a top tier of ids over the words', () => {
  const media = { byFile: new Map(), tracks: new Map() };
  const mapped = () => {
    let s = adoptBatch(emptySession(), [readEaf(idTopFile(), 'k.eaf')]);
    const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
    s = setRole(s, key('ref'), ROLES.UTTERANCE);
    s = setRole(s, key('tx'), ROLES.SENTENCE_FIELD);
    s = setRole(s, key('wd'), ROLES.WORD);
    return { s, ref: key('ref') };
  };

  it('suggests writing the text from the words, which keeps every word as the tier spells it', () => {
    const { s, ref } = mapped();
    const build = sessionBuild(s, { media });
    expect(build.textFrom[ref]).toEqual({
      value: TEXT_FROM.WORDS,
      suggested: TEXT_FROM.WORDS,
      chosen: false,
      keepsField: true,
      sentences: 2,
      fromWords: 2,
      files: ['k.eaf'],
    });
    const [doc] = build.documents;
    expect(doc.body).toBe('ko lotupa seri\npa mi');
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'ko',
      'lotupa',
      'seri',
      'pa',
      'mi',
    ]);
    // The text tier is kept as a field of the sentence, and so are the ids.
    expect(doc.sentences[0].fields).toEqual({
      ref: 'k01',
      tx: 'ko lotupa, seri.',
      ft: 'one two three',
    });
    expect(build.schema.fields.map((f) => f.name)).toEqual(['ref', 'tx', 'ft']);
  });

  it('never places the words on the ids, even when a person chooses them as the text', () => {
    const { s, ref } = mapped();
    const build = sessionBuild(setTextFrom(s, ref, TEXT_FROM.TIER), { media });
    expect(build.documents[0].body).toBe('ko lotupa seri\npa mi');
    expect(build.textFrom[ref]).toMatchObject({
      value: TEXT_FROM.TIER,
      sentences: 2,
      fromWords: 2,
    });
  });

  it('gives a sentence with no words its own value as its text', () => {
    let s = adoptBatch(emptySession(), [readEaf(idTopFile({ wordsUnder: 'first' }), 'k.eaf')]);
    const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
    s = setRole(s, key('ref'), ROLES.UTTERANCE);
    s = setRole(s, key('tx'), ROLES.SENTENCE_FIELD);
    s = setRole(s, key('wd'), ROLES.WORD);
    s = setTextFrom(s, key('ref'), TEXT_FROM.WORDS);
    const [doc] = sessionBuild(s, { media }).documents;
    expect(doc.body).toBe('ko lotupa seri\nk02');
    expect(doc.sentences).toHaveLength(2);
    // Its value is its text, and not a field as well.
    expect(doc.sentences[1].fields).toEqual({ tx: 'pa mi.', ft: 'four five' });
  });

  it('gives a sentence whose only word is blank its own value and no words', () => {
    const blank = idTopFile().replace('>pa<', '><').replace('>mi<', '><');
    let s = adoptBatch(emptySession(), [readEaf(blank, 'k.eaf')]);
    const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
    s = setRole(s, key('ref'), ROLES.UTTERANCE);
    s = setRole(s, key('wd'), ROLES.WORD);
    s = setTextFrom(s, key('ref'), TEXT_FROM.WORDS);
    const [doc] = sessionBuild(s, { media }).documents;
    expect(doc.body).toBe('ko lotupa seri\nk02');
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['ko', 'lotupa', 'seri']);
    expect(doc.words.every((w) => w.sentenceIndex === 0)).toBe(true);
  });

  it('keeps one field where a field tier has the name of the sentence tier, and says so', () => {
    const { s, ref } = mapped();
    const tx = s.comparison.nodes.find((n) => n.baseName === 'tx').key;
    const build = sessionBuild(setName(s, tx, 'ref'), { media });
    expect(build.schema.fields.map((f) => f.name)).toEqual(['ref', 'ft']);
    // The same field: the field tier's value is imported, and the sentence
    // tier's it replaces is counted.
    expect(build.documents[0].sentences[0].fields.ref).toBe('ko lotupa, seri.');
    expect(english(build.documents[0].warnings)).toContainEqual(
      expect.stringMatching(
        /^2 sentences have values both in the sentence tier and in the field tier “ref”/,
      ),
    );
    expect(build.textFrom[ref].value).toBe(TEXT_FROM.WORDS);
  });

  it('counts a word as found only where the text has it as a whole word', () => {
    // Ids that hold every letter of one-letter words.
    const ids = idTopFile()
      .replace('>k01<', '>abc_x_001<')
      .replace('>k02<', '>abc_x_002<')
      .replace('>ko<', '>a<')
      .replace('>lotupa<', '>b<')
      .replace('>seri<', '>c<')
      .replace('>pa<', '>x<')
      .replace('>mi<', '>a<');
    let s = adoptBatch(emptySession(), [readEaf(ids, 'k.eaf')]);
    const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
    s = setRole(s, key('ref'), ROLES.UTTERANCE);
    s = setRole(s, key('wd'), ROLES.WORD);
    const read = buildElanBatch(s.comparison, s.roles).stats.textRead;
    expect(read[key('ref')]).toEqual({ words: 5, found: 0 });
    expect(sessionBuild(s, { media }).textFrom[key('ref')].suggested).toBe(TEXT_FROM.WORDS);
  });

  it('finds the words of a text written without spaces, which stays the text', () => {
    // Made-up words in two scripts written without spaces between words.
    for (const [text, words] of [
      ['我们去学校', ['我们', '去', '学校']],
      ['ฉันไปโรงเรียน', ['ฉัน', 'ไป', 'โรงเรียน']],
    ]) {
      const xml = eafXml({
        types: { ref: null, wd: 'Included_In' },
        tiers: [
          { id: 'ref', type: 'ref', anns: [['r1', text, 0, 3000]] },
          {
            id: 'wd',
            type: 'wd',
            parent: 'ref',
            anns: words.map((w, i) => [`w${i}`, w, i * 1000, (i + 1) * 1000]),
          },
        ],
      });
      let s = adoptBatch(emptySession(), [readEaf(xml, 'z.eaf')]);
      const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
      s = setRole(s, key('ref'), ROLES.UTTERANCE);
      s = setRole(s, key('wd'), ROLES.WORD);
      const build = sessionBuild(s, { media });
      expect(build.textFrom[key('ref')].suggested).toBe(TEXT_FROM.TIER);
      expect(build.documents[0].body).toBe(text);
    }
  });

  it('builds once for a name typed, the suggestion read once for the files and roles', () => {
    const { s, ref } = mapped();
    const tx = s.comparison.nodes.find((n) => n.baseName === 'tx').key;
    sessionBuild(s, { media });
    const named = sessionBuild(setName(s, tx, 'tx2'), { media });
    // The second build reads nothing as it stands: no count of the text read.
    expect(named.stats.textRead).toEqual({});
    expect(named.textFrom[ref].suggested).toBe(TEXT_FROM.WORDS);
  });

  it('asks nothing where no tier is the words', () => {
    let { s } = mapped();
    const wd = s.comparison.nodes.find((n) => n.baseName === 'wd').key;
    s = setRole(s, wd, ROLES.OFF);
    expect(sessionBuild(s, { media }).textFrom).toEqual({});
  });

  it('asks nothing of a sentence tier with no words below it', () => {
    const pauses = idTopFile().replace(
      '</ANNOTATION_DOCUMENT>',
      '<TIER TIER_ID="pause" LINGUISTIC_TYPE_REF="ref"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="p1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>#</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER></ANNOTATION_DOCUMENT>',
    );
    let s = adoptBatch(emptySession(), [readEaf(pauses, 'k.eaf')]);
    const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
    s = setRole(s, key('ref'), ROLES.UTTERANCE);
    s = setRole(s, key('pause'), ROLES.UTTERANCE);
    s = setRole(s, key('wd'), ROLES.WORD);
    expect(Object.keys(sessionBuild(s, { media }).textFrom)).toEqual([key('ref')]);
  });
});

describe('a time segment with an unaligned side', () => {
  it('spaces an unaligned slot between the times beside it, as ELAN shows it, not at 0 s', () => {
    // As ELAN writes a subdivision: the segments share their utterance's
    // slots, and the slot between two segments may have no time.
    const ann = (id, value, s1, s2) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const slots = [
      ['ts1', 0],
      ['ts2', 1000],
      ['ts3', 2000],
      ['ts4', 3000],
      ['ts5', null],
      ['ts6', 5000],
    ];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}"${v === null ? '' : ` TIME_VALUE="${v}"`}/>`).join('')}</TIME_ORDER>
<TIER TIER_ID="u" LINGUISTIC_TYPE_REF="u">${ann('u1', 'ko lo', 'ts1', 'ts3')}${ann('u2', 'pa mi', 'ts4', 'ts6')}</TIER>
<TIER TIER_ID="seg" LINGUISTIC_TYPE_REF="seg" PARENT_REF="u">${ann('s1', 'ko', 'ts1', 'ts2')}${ann('s2', 'lo', 'ts2', 'ts3')}${ann('s3', 'pa', 'ts4', 'ts5')}${ann('s4', 'mi', 'ts5', 'ts6')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="seg" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    const parsed = [readEaf(xml, 'seg.eaf')];
    const { nodes } = compareSchemas(parsed);
    const key = (name) => nodes.find((n) => n.baseName === name).key;
    const roles = { [key('u')]: ROLES.UTTERANCE, [key('seg')]: ROLES.ALIGNMENT };
    const [doc] = buildElanDocuments(parsed, nodes, roles).documents;
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 1],
      [1, 2],
      [3, 4],
      [4, 5],
    ]);
    expect(doc.warnings.some((w) => /overlaps/.test(w))).toBe(false);
  });
});

describe('a sentence tier that holds the text the words divide', () => {
  it('reads its own values, as before', () => {
    const file = toolboxFile('Ana', [
      {
        id: 'u1',
        text: 'ko lotupa',
        begin: 0,
        end: 1000,
        words: [
          { id: 'w1', form: 'ko' },
          { id: 'w2', form: 'lotupa', previous: 'w1' },
        ],
      },
    ]);
    const s = adoptBatch(emptySession(), [readEaf(file, 't.eaf')]);
    const build = sessionBuild(s, { media: { byFile: new Map(), tracks: new Map() } });
    expect(Object.values(build.textFrom).map((t) => t.suggested)).toEqual([TEXT_FROM.TIER]);
    expect(build.documents[0].body).toBe('ko lotupa');
  });
});

describe('reading back our own export', () => {
  const PLACEHOLDERS_DROPPED =
    "The file's times are all still the placeholders a Plaid export gave it, so no time alignment is imported.";
  const SPACED = '1 word holds a space: it is one word, as its tier has it.';

  const word = (id, begin, content, gloss, morphemes = []) => ({
    id,
    begin,
    end: begin + content.length,
    content,
    metadata: {},
    orthographies: {},
    annotations: gloss ? { Gloss: { value: gloss } } : {},
    vocabItem: null,
    morphemes,
  });
  const roundTrip = (body, tokens, { morphFields = [] } = {}) => {
    const xml = buildEafDocument(
      {
        document: { id: 'd1', name: 'Doc', mediaUrl: null, metadata: {} },
        body,
        sortedSentences: [makeSentence({ begin: 0, end: body.length, tokens })],
        alignmentTokens: [],
      },
      {
        orthographies: [],
        wordFields: ['Gloss'],
        morphFields,
        sentFields: [],
        segmentMorphemes: true,
      },
      { exportedAt: '2026-01-01T00:00:00Z' },
    );
    const { build } = buildFrom([[xml, 'doc.eaf']]);
    const doc = build.documents[0];
    return {
      doc,
      words: doc.words.map((w) => [doc.body.slice(w.begin, w.end), Object.values(w.fields)[0]]),
    };
  };

  describe('placeholder times', () => {
    // Two sentences and no time: the export gives them 0 to 2 s and 2 to 4 s.
    const exported = () => {
      const body = 'ko lo\npa mi';
      return buildEafDocument(
        {
          document: { id: 'd1', name: 'Doc', mediaUrl: null, metadata: {} },
          body,
          sortedSentences: [
            makeSentence({ begin: 0, end: 5, tokens: [word('w1', 0, 'ko'), word('w2', 3, 'lo')] }),
            makeSentence({ begin: 6, end: 11, tokens: [word('w3', 6, 'pa'), word('w4', 9, 'mi')] }),
          ],
          alignmentTokens: [],
        },
        { orthographies: [], wordFields: [], morphFields: [], sentFields: [] },
        { exportedAt: '2026-01-01T00:00:00Z' },
      );
    };
    const read = (xml) => buildFrom([[xml, 'doc.eaf']]).build.documents[0];
    const timesOf = (doc) => doc.alignments.map((a) => [a.timeBegin, a.timeEnd]);

    it('drops the times of a file whose times are all still the export’s', () => {
      const xml = exported();
      expect(xml).toContain('TIME_VALUE="4000"');
      const doc = read(xml);
      expect(doc.alignments).toEqual([]);
      expect(english(doc.warnings ?? [])).toEqual([PLACEHOLDERS_DROPPED]);
    });

    it('keeps every time once one edge is moved in ELAN', () => {
      const doc = read(exported().replace('TIME_VALUE="4000"', 'TIME_VALUE="3750"'));
      expect(timesOf(doc)).toEqual([
        [0, 2],
        [2, 3.75],
      ]);
      expect(english(doc.warnings ?? [])).not.toContain(PLACEHOLDERS_DROPPED);
    });

    it('keeps every time once a sentence is added in ELAN', () => {
      // A third sentence after the others, as ELAN writes one: two new slots.
      const xml = exported()
        .replace(
          '</TIME_ORDER>',
          '<TIME_SLOT TIME_SLOT_ID="tsx1" TIME_VALUE="4300"/><TIME_SLOT TIME_SLOT_ID="tsx2" TIME_VALUE="5100"/></TIME_ORDER>',
        )
        .replace(
          /(<TIER [^>]*TIER_ID="Sentence"[^>]*>)/,
          '$1<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="ax1" TIME_SLOT_REF1="tsx1" TIME_SLOT_REF2="tsx2"><ANNOTATION_VALUE>se ri</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
        );
      const doc = read(xml);
      expect(doc.body).toBe('ko lo\npa mi\nse ri');
      expect(timesOf(doc)).toEqual([
        [0, 2],
        [2, 4],
        [4.3, 5.1],
      ]);
      expect(english(doc.warnings ?? [])).not.toContain(PLACEHOLDERS_DROPPED);
    });

    it('drops the times still once a sentence is deleted in ELAN, its slots kept or not', () => {
      const deleted = exported().replace(
        /<ANNOTATION>\s*<ALIGNABLE_ANNOTATION[^>]*TIME_SLOT_REF1="ts1"[\s\S]*?<\/ANNOTATION>/,
        '',
      );
      expect(deleted).not.toContain('>ko lo<');
      for (const xml of [deleted, deleted.replace(/<TIME_SLOT TIME_SLOT_ID="ts1"[^>]*\/>/, '')]) {
        // The sentence's words stay behind, which the import says too.
        const doc = read(xml);
        expect(doc.alignments).toEqual([]);
        expect(english(doc.warnings ?? [])).toContain(PLACEHOLDERS_DROPPED);
      }
    });

    it('drops the times of a file shifted by exactly one span, and keeps those of one shifted by 1 s', () => {
      const shift = (ms) =>
        exported().replace(/TIME_VALUE="(\d+)"/g, (_, v) => `TIME_VALUE="${Number(v) + ms}"`);
      expect(read(shift(2000)).alignments).toEqual([]);
      expect(timesOf(read(shift(1000)))).toEqual([
        [1, 3],
        [3, 5],
      ]);
    });
  });

  it('reads the sentence tier as the text by default, and the words alike either way', () => {
    const body = 'perros, gatos.';
    const xml = buildEafDocument(
      {
        document: { id: 'd1', name: 'Doc', mediaUrl: null, metadata: {} },
        body,
        sortedSentences: [
          makeSentence({
            begin: 0,
            end: body.length,
            tokens: [word('w1', 0, 'perros', 'dogs'), word('w2', 8, 'gatos', 'cats')],
          }),
        ],
        alignmentTokens: [],
      },
      { orthographies: [], wordFields: ['Gloss'], morphFields: [], sentFields: [] },
      { exportedAt: '2026-01-01T00:00:00Z' },
    );
    const media = { byFile: new Map(), tracks: new Map() };
    const s = adoptBatch(emptySession(), [readEaf(xml, 'doc.eaf')]);
    const own = sessionBuild(s, { media });
    const [[key, from]] = Object.entries(own.textFrom);
    expect(from.value).toBe(TEXT_FROM.TIER);
    const at = (doc) => doc.words.map((w) => doc.body.slice(w.begin, w.end));
    expect(own.documents[0].body).toBe(body);
    expect(at(own.documents[0])).toEqual(['perros', 'gatos']);
    expect(own.schema.fields.filter((f) => f.scope === 'Sentence')).toEqual([]);
    // From the words, the words are the same, the punctuation only in the
    // sentence tier's own values, which become a field of its name.
    const words = sessionBuild(setTextFrom(s, key, TEXT_FROM.WORDS), { media });
    const [doc] = words.documents;
    expect(doc.body).toBe('perros gatos');
    expect(at(doc)).toEqual(['perros', 'gatos']);
    expect(Object.values(doc.sentences[0].fields)).toEqual([body]);
  });

  it('keeps the names of fields that share a name on words and morphemes', () => {
    const morph = (id, begin, content, gloss) => ({
      id,
      begin,
      end: begin + content.length,
      content,
      metadata: { form: content },
      annotations: { Gloss: { value: gloss }, POS: { value: 'n' } },
      vocabItem: null,
    });
    const tokens = [
      {
        ...word('w1', 0, 'perros', 'dogs', [
          morph('m1', 0, 'perro', 'dog'),
          morph('m2', 5, 's', 'PL'),
        ]),
        annotations: { Gloss: { value: 'dogs' }, POS: { value: 'NOUN' } },
      },
    ];
    const xml = buildEafDocument(
      {
        document: { id: 'd1', name: 'Doc', mediaUrl: null, metadata: { Genre: 'story' } },
        body: 'perros',
        sortedSentences: [makeSentence({ begin: 0, end: 6, tokens })],
        alignmentTokens: [],
      },
      {
        orthographies: [],
        wordFields: ['Gloss', 'POS'],
        morphFields: ['Gloss', 'POS'],
        sentFields: [],
        segmentMorphemes: true,
      },
      { exportedAt: '2026-01-01T00:00:00Z' },
    );
    const { build } = buildFrom([[xml, 'doc.eaf']]);
    expect(build.schema.fields.map((f) => `${f.scope}:${f.name}`)).toEqual([
      'Word:Gloss',
      'Word:POS',
      'Morpheme:Gloss',
      'Morpheme:POS',
    ]);
    const doc = build.documents[0];
    expect(doc.words[0].fields).toEqual({ Gloss: 'dogs', POS: 'NOUN' });
    expect(doc.words[0].morphemes.map((m) => m.fields)).toEqual([
      { Gloss: 'dog', POS: 'n' },
      { Gloss: 'PL', POS: 'n' },
    ]);
    // The tier-to-field record is the file's own, not the document's metadata.
    expect(doc.metadata).toEqual({ Genre: 'story' });
  });

  it('names the morpheme tier "<name> (morpheme)" and reads it back to the morpheme field without the record', () => {
    const morph = (id, begin, content, gloss) => ({
      id,
      begin,
      end: begin + content.length,
      content,
      metadata: { form: content },
      annotations: { Gloss: { value: gloss }, POS: { value: 'n' } },
      vocabItem: null,
    });
    const tokens = [
      {
        ...word('w1', 0, 'perros', 'dogs', [
          morph('m1', 0, 'perro', 'dog'),
          morph('m2', 5, 's', 'PL'),
        ]),
        annotations: { Gloss: { value: 'dogs' }, POS: { value: 'NOUN' } },
      },
    ];
    const xml = buildEafDocument(
      {
        document: { id: 'd1', name: 'Doc', mediaUrl: null, metadata: { Genre: 'story' } },
        body: 'perros',
        sortedSentences: [makeSentence({ begin: 0, end: 6, tokens })],
        alignmentTokens: [],
      },
      {
        orthographies: [],
        wordFields: ['Gloss', 'POS'],
        morphFields: ['Gloss', 'POS'],
        sentFields: [],
        segmentMorphemes: true,
      },
      { exportedAt: '2026-01-01T00:00:00Z' },
    );
    expect(xml).toContain('TIER_ID="Gloss (morpheme)"');
    expect(xml).toContain('TIER_ID="POS (morpheme)"');
    const bare = xml.replace(/<PROPERTY NAME="plaid-igt:fieldNames">[^<]*<\/PROPERTY>\s*/, '');
    expect(bare).not.toContain('plaid-igt:fieldNames');
    const { build } = buildFrom([[bare, 'doc.eaf']]);
    expect(build.schema.fields.map((f) => `${f.scope}:${f.name}`)).toEqual([
      'Word:Gloss',
      'Word:POS',
      'Morpheme:Gloss',
      'Morpheme:POS',
    ]);
    expect(build.documents[0].words[0].morphemes.map((m) => m.fields)).toEqual([
      { Gloss: 'dog', POS: 'n' },
      { Gloss: 'PL', POS: 'n' },
    ]);
  });

  it('reads a tier by its own name when the file says nothing of its field', () => {
    const xml = eafXml({
      types: { u: null, g: 'Symbolic_Association' },
      properties: { [ELAN_FIELD_NAMES_PROPERTY]: '{"Other":"Gloss"}' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] },
        { id: 'Gloss (morpheme)', type: 'g', parent: 'T', anns: [['g1', 'hi', 'a1', null]] },
      ],
    });
    const parsed = readEaf(xml, 'x.eaf');
    expect(parsed.tiers.map((t) => t.baseName)).toEqual(['T', 'Gloss (morpheme)']);
  });

  it('ignores a field-name record that is not an object of names', () => {
    for (const bad of ['not json', '["Gloss"]', '{"T":3}']) {
      const xml = eafXml({
        types: { u: null },
        properties: { [ELAN_FIELD_NAMES_PROPERTY]: bad },
        tiers: [{ id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] }],
      });
      expect(readEaf(xml, 'x.eaf').tiers[0].baseName).toBe('T');
    }
  });

  it('keeps a word that holds a space whole, and every value on its own word', () => {
    const body = 'in West Bengal now';
    const { doc, words } = roundTrip(body, [
      word('w1', 0, 'in', 'in'),
      word('w2', 3, 'West Bengal', 'state_name'),
      word('w3', 15, 'now', 'now'),
    ]);
    expect(words).toEqual([
      ['in', 'in'],
      ['West Bengal', 'state_name'],
      ['now', 'now'],
    ]);
    // The document has no times, so the export gave it placeholder times,
    // and the word with a space is counted.
    expect(english(doc.warnings ?? [])).toEqual([SPACED, PLACEHOLDERS_DROPPED]);
  });

  it('keeps a word whole whatever whitespace it holds, a tab, a line break or a no-break space', () => {
    for (const gap of ['\t', '\n', '\u00a0']) {
      const body = `in West${gap}Bengal now`;
      const { doc, words } = roundTrip(body, [
        word('w1', 0, 'in', 'in'),
        word('w2', 3, `West${gap}Bengal`, 'state_name'),
        word('w3', 15, 'now', 'now'),
      ]);
      expect(words.map(([text, gloss]) => [text.replace(/\s/g, ' '), gloss])).toEqual([
        ['in', 'in'],
        ['West Bengal', 'state_name'],
        ['now', 'now'],
      ]);
      // The document has no times, so the export gave it placeholder times.
      expect(english(doc.warnings ?? [])).toEqual([SPACED, PLACEHOLDERS_DROPPED]);
    }
  });

  it('reads a truncated word ("go-") back unanalyzed, and a stored "se=" back as "se", a proclitic', () => {
    // An unanalyzed word reaches the export with the morpheme the app derives
    // for it, which spells the word.
    const derived = (id, content) => [{ id, content, virtual: true, metadata: {} }];
    const body = 'go- going seko';
    const { doc } = roundTrip(body, [
      word('w1', 0, 'go-', 'start', derived('v1', 'go-')),
      word('w2', 4, 'going', 'go', derived('v2', 'going')),
      word('w3', 10, 'seko', 'and.this', [
        { id: 'm1', content: 'se', metadata: { form: 'se=' } },
        { id: 'm2', content: 'ko', metadata: { form: 'ko' } },
      ]),
    ]);
    expect(doc.words.map((w) => [doc.body.slice(w.begin, w.end), w.morphemes])).toEqual([
      ['go-', []],
      ['going', []],
      [
        'seko',
        [
          { form: 'se', morphType: 'proclitic', fields: {} },
          { form: 'ko', morphType: null, fields: {} },
        ],
      ],
    ]);
  });

  it('keeps a word that holds a space when punctuation follows it without one', () => {
    const { words } = roundTrip('dè nugue.', [
      word('w1', 0, 'dè nugue', 'a'),
      word('w2', 8, '.', 'b'),
    ]);
    expect(words).toEqual([
      ['dè nugue', 'a'],
      ['.', 'b'],
    ]);
  });

  it('leaves a word nobody segmented with no morpheme of its own', () => {
    // The export writes such a word's morph as the word again (its virtual
    // morpheme). That is no analysis, and reading it as one gave every
    // unanalyzed word a morpheme with no values.
    const virtual = (id, content) => ({
      id: `virtual:${id}`,
      content,
      metadata: {},
      annotations: {},
      virtual: true,
    });
    const real = { id: 'm1', content: 'casa', metadata: { form: 'casa' }, annotations: {} };
    const glossed = {
      id: 'm2',
      content: 'sol',
      metadata: { form: 'sol' },
      annotations: { Gloss: { value: 'sun' } },
    };
    const { doc } = roundTrip(
      'perro casa sol',
      [
        word('w1', 0, 'perro', null, [virtual('w1', 'perro')]),
        word('w2', 6, 'casa', null, [real]),
        word('w3', 11, 'sol', null, [glossed]),
      ],
      { morphFields: ['Gloss'] },
    );
    expect(doc.words[0].morphemes).toEqual([]);
    // A stored morpheme equal to its word with nothing on it reads the same.
    expect(doc.words[1].morphemes).toEqual([]);
    expect(doc.words[2].morphemes).toHaveLength(1);
  });
});

describe('field order', () => {
  it("keeps the file's tier order, parents before children", () => {
    const xml = eafXml({
      types: { u: null, a: 'Symbolic_Association', wd: 'Symbolic_Subdivision' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'uno dos', 0, 1000]] },
        { id: 'Translation', type: 'a', parent: 'T', anns: [['t1', 'one two', 'a1', null]] },
        { id: 'wd', type: 'wd', parent: 'T', anns: [['w1', 'uno', 'a1', null]] },
        { id: 'Speaker', type: 'a', parent: 'T', anns: [['s1', 'Ana', 'a1', null]] },
        { id: 'Audio', type: 'a', parent: 'T', anns: [['x1', 'a.wav', 'a1', null]] },
      ],
    });
    const { build, nodes } = buildFrom([[xml, 'x.eaf']]);
    expect(nodes.map((n) => n.baseName)).toEqual(['T', 'Translation', 'wd', 'Speaker', 'Audio']);
    expect(build.schema.fields.filter((f) => f.scope === 'Sentence').map((f) => f.name)).toEqual([
      'Translation',
      'Speaker',
      'Audio',
    ]);
  });
});

// Speaker tiers named by prefix with no PARTICIPANT (`W-Spch`, `K-Spch`) used
// to come in as segments with no speaker, and their cross-talk as an overlap
// the next open reported as a broken document (REV-MEDIA-4). The tier names
// the speaker, and an overlap that is still not cross-talk loses the later
// segment's time, with a warning.
describe('speakers of tiers with no participant', () => {
  const build = (tiers) => {
    const parsed = [readEaf(eafXml({ types: { u: null }, tiers }), 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = Object.fromEntries(nodes.map((n) => [n.key, ROLES.UTTERANCE]));
    return buildElanDocuments(parsed, nodes, roles).documents[0];
  };
  const spans = (doc) => doc.alignments.map((a) => [a.timeBegin, a.timeEnd, a.speaker]);

  it('takes the speaker from the tier name, so their overlap is cross-talk', () => {
    const doc = build([
      { id: 'W-Spch', type: 'u', anns: [['w1', 'kai pele', 4000, 6500]] },
      { id: 'K-Spch', type: 'u', anns: [['k1', 'dunu kata', 6200, 9000]] },
    ]);
    expect(spans(doc)).toEqual([
      [4, 6.5, 'W'],
      [6.2, 9, 'K'],
    ]);
    expect(doc.warnings.join(' ')).not.toMatch(/overlaps/);
  });

  it('takes the whole tier name when the names share no part', () => {
    const doc = build([
      { id: 'Ana', type: 'u', anns: [['a1', 'kai', 0, 2000]] },
      { id: 'Bo', type: 'u', anns: [['b1', 'pele', 1000, 3000]] },
    ]);
    expect(spans(doc)).toEqual([
      [0, 2, 'Ana'],
      [1, 3, 'Bo'],
    ]);
  });

  it('drops the later time of an overlap with one voice, and says so', () => {
    const doc = build([
      { id: 'A1', type: 'u', participant: 'Ana', anns: [['a1', 'kai', 0, 2000]] },
      { id: 'A2', type: 'u', participant: 'Ana', anns: [['a2', 'pele', 1500, 3000]] },
    ]);
    expect(doc.body).toBe('kai\npele');
    expect(spans(doc)).toEqual([[0, 2, 'Ana']]);
    expect(doc.warnings).toContain(
      'Utterance 2 overlaps utterance 1 in time with the same speaker. Its time is not imported.',
    );
  });

  // What this app's own export writes for segments with no speaker beside
  // the speakers' tier sets: the plain tier is nobody's, not a speaker
  // called "Sentence".
  it('names no speaker for a plain tier beside the same tier per participant', () => {
    const doc = build([
      { id: 'Sentence@Ana', type: 'u', participant: 'Ana', anns: [['a1', 'ma bo', 0, 2000]] },
      { id: 'Sentence@Ben', type: 'u', participant: 'Ben', anns: [['b1', 'oi', 1000, 3000]] },
      { id: 'Sentence', type: 'u', anns: [['s1', 'tu ri', 4000, 5000]] },
    ]);
    expect(spans(doc)).toEqual([
      [0, 2, 'Ana'],
      [1, 3, 'Ben'],
      [4, 5, null],
    ]);
  });

  it('names no speaker for the plain tier beside one participant tier', () => {
    const doc = build([
      { id: 'Sentence@Ana', type: 'u', participant: 'Ana', anns: [['a1', 'ma bo', 0, 2000]] },
      { id: 'Sentence', type: 'u', anns: [['s1', 'tu ri', 4000, 5000]] },
    ]);
    expect(spans(doc)).toEqual([
      [0, 2, 'Ana'],
      [4, 5, null],
    ]);
  });

  it('drops a time that ends before or where it starts, and says so', () => {
    const doc = build([
      {
        id: 'Spch',
        type: 'u',
        anns: [
          ['s1', 'kai', 3000, 1000],
          ['s2', 'pele', 4000, 4000],
          ['s3', 'tu', 5000, 6000],
        ],
      },
    ]);
    expect(doc.body).toBe('kai\npele\ntu');
    expect(spans(doc)).toEqual([[5, 6, null]]);
    expect(doc.warnings).toEqual([
      'Utterance 1 has a time that ends before it starts. That time is not imported.',
      'Utterance 2 has a time that ends where it starts. That time is not imported.',
    ]);
  });

  it('keeps the utterance time where every one of its time segments is empty', () => {
    const parsed = [
      readEaf(
        eafXml({
          types: { u: null, seg: 'Included_In' },
          tiers: [
            { id: 'Spch', type: 'u', anns: [['s1', 'one two', 0, 2000]] },
            {
              id: 'Seg',
              type: 'seg',
              parent: 'Spch',
              anns: [
                ['g1', 'one', 500, 500],
                ['g2', 'two', 1000, 1000],
              ],
            },
          ],
        }),
        'x.eaf',
      ),
    ];
    const { nodes } = compareSchemas(parsed);
    const roles = Object.fromEntries(
      nodes.map((n) => [n.key, n.baseName === 'Seg' ? ROLES.ALIGNMENT : ROLES.UTTERANCE]),
    );
    const doc = buildElanDocuments(parsed, nodes, roles).documents[0];
    expect(spans(doc)).toEqual([[0, 2, null]]);
    expect(doc.warnings).toEqual([
      'Utterance 1: 2 of its time segments end before or where they start, or start before 0. Their times are not imported.',
    ]);
  });

  it('keeps one tier with no participant unlabelled, and drops an overlap in it', () => {
    const doc = build([
      {
        id: 'Spch',
        type: 'u',
        anns: [
          ['s1', 'kai', 0, 2000],
          ['s2', 'pele', 1500, 3000],
        ],
      },
    ]);
    expect(spans(doc)).toEqual([[0, 2, null]]);
    expect(doc.warnings).toContain(
      'Utterance 2 overlaps utterance 1 in time with no speaker to tell them apart. Its time is not imported.',
    );
  });
});

// A tone mark that is a word of its own right after "ka" keeps "ka" and the
// mark apart in the stored text (Luke, 2026-10-09). The file is read
// composed, so the utterance is read decomposed to find its words, and the
// body is composed with the words' edges: only that character stays
// decomposed, and the text is created with those edges, as the server keeps it.
describe('a word that begins inside a character', () => {
  const file = (text, words) =>
    toolboxFile('Ana', [
      {
        id: 'a1',
        text,
        begin: 0,
        end: 1000,
        words: words.map(([form, gloss], i) => ({
          id: `w${i + 1}`,
          form,
          previous: i ? `w${i}` : null,
          morphs: [{ id: `m${i + 1}`, form, gloss }],
        })),
      },
    ]);

  it('places the mark on its own letter, the rest composed', () => {
    const { build } = buildFrom([
      [
        file('ka\u0301 ma cafe\u0301', [
          ['ka', 'go'],
          ['\u0301', 'H'],
          ['ma', 'there'],
          ['caf\u00e9', 'coffee'],
        ]),
        'tone.eaf',
      ],
    ]);
    const [doc] = build.documents;
    expect(doc.body).toBe('ka\u0301 ma caf\u00e9');
    const chars = [...doc.body];
    expect(doc.words.map((w) => chars.slice(w.begin, w.end).join(''))).toEqual([
      'ka',
      '\u0301',
      'ma',
      'caf\u00e9',
    ]);
    expect(doc.words.map((w) => w.morphemes.map((m) => m.fields))).toEqual([
      [{ ge: 'go' }],
      [{ ge: 'H' }],
      [{ ge: 'there' }],
      [{ ge: 'coffee' }],
    ]);
    expect(doc.tokenEdges).toContain(2);
    expect(doc.alignments.map((a) => [a.begin, a.end])).toEqual([[0, 11]]);
    expect(doc.warnings).toEqual([]);
  });

  it('reads an utterance whose words are all there composed, as before', () => {
    const { build } = buildFrom([
      [
        file('k\u00e1 ma', [
          ['k\u00e1', 'go'],
          ['ma', 'there'],
        ]),
        'plain.eaf',
      ],
    ]);
    const [doc] = build.documents;
    expect(doc.body).toBe('k\u00e1 ma');
    expect(doc.tokenEdges).toBeNull();
  });
});

// A file naming several recordings, one per speaker: each is matched, the
// chosen ones ride on the document as tracks to be mixed into one recording
// with a channel each, with its TIME_ORIGIN cut from the track's start and the
// participant named exactly like the file as its speaker.
describe('several recordings on one file', () => {
  const twoSpeakers = (media) =>
    eafXml({
      types: { u: null },
      tiers: [
        { id: 'Ana', type: 'u', participant: 'Ana', anns: [['a1', 'hola', 0, 500]] },
        { id: 'Ben', type: 'u', participant: 'Ben', anns: [['b1', 'ciao', 600, 900]] },
      ],
      media,
    });

  it('reads TIME_ORIGIN and EXTRACTED_FROM off each descriptor', () => {
    const eaf = readEaf(
      twoSpeakers([
        { url: 'session.mp4' },
        { url: 'ana.wav', timeOrigin: 1500, extractedFrom: 'session.mp4' },
        { url: 'ben.wav' },
      ]),
      'x.eaf',
    );
    expect(eaf.media.map((d) => [d.url, d.timeOrigin, d.extractedFrom])).toEqual([
      ['session.mp4', null, ''],
      ['ana.wav', 1500, 'session.mp4'],
      ['ben.wav', null, ''],
    ]);
    // The one taken out of another is not a recording of its own.
    expect(mediaDescriptors(eaf).map((d) => d.name)).toEqual(['session.mp4', 'ben.wav']);
  });

  it('matches every descriptor and lists the tracks, chosen or not', () => {
    const eaf = readEaf(
      twoSpeakers([{ url: 'ana.wav' }, { url: 'ben.wav', timeOrigin: 250 }, { url: 'cam.mp4' }]),
      'x.eaf',
    );
    const ana = { name: 'ana.wav' };
    const ben = { name: 'ben.mp3' };
    const { byFile, tracks, missing, unmatched } = matchMediaFiles([eaf], [ana, ben]);
    expect(tracks.get('x.eaf')).toEqual([
      { name: 'ana.wav', mimeType: 'audio/x-wav', timeOrigin: null, file: ana },
      { name: 'ben.wav', mimeType: 'audio/x-wav', timeOrigin: 250, file: ben },
      { name: 'cam.mp4', mimeType: 'audio/x-wav', timeOrigin: null, file: null },
    ]);
    expect(byFile.get('x.eaf')).toBe(ana);
    expect(missing).toEqual(['cam.mp4']);
    expect(unmatched).toEqual([]);
  });

  it('a speaker is the participant named exactly like the file, else none', () => {
    expect(trackSpeaker('Ana.wav', ['Ana', 'Ben'])).toBe('Ana');
    expect(trackSpeaker('ana.WAV', ['Ana', 'Ben'])).toBe('Ana');
    expect(trackSpeaker('ana-left.wav', ['Ana', 'Ben'])).toBe('');
    expect(trackSpeaker('ana.wav', ['Ana', 'ana'])).toBe('');
    expect(trackSpeaker('track1.wav', ['Ana'])).toBe('');
  });

  it('two or more chosen become tracks with offsets and speakers, and no mediaFile', () => {
    const eaf = readEaf(
      twoSpeakers([{ url: 'ana.wav' }, { url: 'ben.wav', timeOrigin: 1500 }]),
      'x.eaf',
    );
    const ana = { name: 'ana.wav' };
    const ben = { name: 'ben.wav' };
    const media = matchMediaFiles([eaf], [ana, ben]);
    const { build } = buildFrom(
      [[twoSpeakers([{ url: 'ana.wav' }, { url: 'ben.wav', timeOrigin: 1500 }]), 'x.eaf']],
      {},
      {
        mediaByFile: media.byFile,
        mediaTracks: media.tracks,
      },
    );
    const [doc] = build.documents;
    expect(doc.mediaFile).toBeNull();
    expect(doc.mediaTracks).toEqual([
      { file: ana, name: 'ana.wav', offset: 0, speaker: 'Ana' },
      { file: ben, name: 'ben.wav', offset: -1.5, speaker: 'Ben' },
    ]);
    // The times are on the mix's clock, which is ELAN's timeline.
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 0.5],
      [0.6, 0.9],
    ]);
    expect(doc.metadata['Media file']).toBe('ana.wav');
    expect(doc.warnings).toEqual([]);
    expect(build.warnings.join(' ')).not.toMatch(/without media/);
  });

  it('with only some chosen the document says which are missing and takes what there is', () => {
    const xml = twoSpeakers([{ url: 'ana.wav' }, { url: 'ben.wav' }, { url: 'cy.wav' }]);
    const eaf = readEaf(xml, 'x.eaf');
    const ana = { name: 'ana.wav' };
    const ben = { name: 'ben.wav' };
    const two = matchMediaFiles([eaf], [ana, ben]);
    const { build: mixed } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: two.byFile, mediaTracks: two.tracks },
    );
    expect(mixed.documents[0].mediaTracks.map((t) => t.name)).toEqual(['ana.wav', 'ben.wav']);
    expect(mixed.documents[0].warnings).toEqual([
      '1 of the 3 recordings the file names was not chosen (cy.wav). The others are mixed into its recording.',
    ]);
    const one = matchMediaFiles([eaf], [ben]);
    const { build: single } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: one.byFile, mediaTracks: one.tracks },
    );
    expect(single.documents[0].mediaTracks).toBeNull();
    expect(single.documents[0].mediaFile).toBe(ben);
    expect(single.documents[0].warnings[0]).toMatch(
      /2 of the 3 recordings .* Its recording is the one chosen\./,
    );
    // REV-MIX-C-3: the Media file field named the file's first recording
    // whatever was chosen, and the ELAN export shipped ben's under ana's name.
    expect(single.documents[0].metadata['Media file']).toBe('ben.wav');
    const { build: none } = buildFrom([[xml, 'x.eaf']]);
    expect(none.documents[0].metadata['Media file']).toBe('ana.wav');
  });

  // In ELAN a TIME_ORIGIN is the stretch of the file before the timeline
  // starts: timeline time t plays the file at t + origin.
  it('a TIME_ORIGIN on a recording mixed in skips that much of its start', () => {
    const xml = twoSpeakers([{ url: 'ana.wav' }, { url: 'ben.wav', timeOrigin: 1500 }]);
    const ana = { name: 'ana.wav' };
    const ben = { name: 'ben.wav' };
    const media = matchMediaFiles([readEaf(xml, 'x.eaf')], [ana, ben]);
    const { build } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: media.byFile, mediaTracks: media.tracks },
    );
    expect(build.documents[0].mediaTracks.map((t) => t.offset)).toEqual([0, -1.5]);
  });

  it('a TIME_ORIGIN on the one recording moves the times onto that file', () => {
    const xml = twoSpeakers([{ url: 'rec.wav', timeOrigin: 1500 }]);
    const rec = { name: 'rec.wav' };
    const media = matchMediaFiles([readEaf(xml, 'x.eaf')], [rec]);
    const { build } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: media.byFile, mediaTracks: media.tracks },
    );
    expect(build.documents[0].mediaFile).toBe(rec);
    expect(build.documents[0].alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [1.5, 2],
      [2.1, 2.4],
    ]);
    // Not chosen, the times still index the file it names.
    const none = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: new Map(), mediaTracks: matchMediaFiles([readEaf(xml, 'x.eaf')], []).tracks },
    );
    expect(none.build.documents[0].alignments[0].timeBegin).toBe(1.5);
  });

  // Mixing is for one file per speaker. With a video among them the video is
  // the recording, as before mixing, and the rest are not used.
  it('with a video chosen nothing is mixed, and the first chosen is the recording', () => {
    const xml = twoSpeakers([{ url: 'cam.mp4', mimeType: 'video/mp4' }, { url: 'ben.wav' }]);
    const eaf = readEaf(xml, 'x.eaf');
    expect(mediaDescriptors(eaf).map((d) => d.mimeType)).toEqual(['video/mp4', 'audio/x-wav']);
    const cam = { name: 'cam.mp4' };
    const ben = { name: 'ben.wav' };
    const media = matchMediaFiles([eaf], [cam, ben]);
    expect(media.unmatched).toEqual([]);
    const { build } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: media.byFile, mediaTracks: media.tracks },
    );
    const [doc] = build.documents;
    expect(doc.mediaTracks).toBeNull();
    expect(doc.mediaFile).toBe(cam);
    expect(doc.warnings).toEqual(['Its recording is cam.mp4. Not used: ben.wav.']);
    // The MIME type decides, not the name.
    const named = twoSpeakers([{ url: 'a.mp4' }, { url: 'b.wav', mimeType: 'video/quicktime' }]);
    const a = { name: 'a.mp4' };
    const b = { name: 'b.wav' };
    const byType = matchMediaFiles([readEaf(named, 'x.eaf')], [a, b]);
    const { build: second } = buildFrom(
      [[named, 'x.eaf']],
      {},
      { mediaByFile: byType.byFile, mediaTracks: byType.tracks },
    );
    expect(second.documents[0].mediaTracks).toBeNull();
    expect(second.documents[0].mediaFile).toBe(a);
  });

  it("one descriptor is today's path: one file, no tracks", () => {
    const xml = twoSpeakers('rec.wav');
    const rec = { name: 'rec.wav' };
    const media = matchMediaFiles([readEaf(xml, 'x.eaf')], [rec]);
    const { build } = buildFrom(
      [[xml, 'x.eaf']],
      {},
      { mediaByFile: media.byFile, mediaTracks: media.tracks },
    );
    expect(build.documents[0].mediaFile).toBe(rec);
    expect(build.documents[0].mediaTracks).toBeNull();
  });
});

// ---- gaps two outside studies pointed at (2026-12-07) ----------------------

// An .eaf written slot by slot, for the shapes eafXml cannot make: time slots
// two annotations share, slots with no value, a HEADER in other units. `slots`
// is [[id, ms|null]] in TIME_ORDER, an alignable ann is [id, value, slot1,
// slot2] and a reference one is {id, value, ref, previous}.
function slotEaf({ slots, tiers, types, units = null }) {
  const ann = (a) =>
    Array.isArray(a)
      ? `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${a[0]}" TIME_SLOT_REF1="${a[2]}" TIME_SLOT_REF2="${a[3]}"><ANNOTATION_VALUE>${a[1]}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`
      : `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${a.id}" ANNOTATION_REF="${a.ref}"${a.previous ? ` PREVIOUS_ANNOTATION="${a.previous}"` : ''}><ANNOTATION_VALUE>${a.value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const tierXml = tiers
    .map(
      (t) =>
        `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="${t.type}"${t.parent ? ` PARENT_REF="${t.parent}"` : ''}>${t.anns.map(ann).join('')}</TIER>`,
    )
    .join('');
  const typeXml = Object.entries(types)
    .map(
      ([id, constraint]) =>
        `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" TIME_ALIGNABLE="${constraint === null || constraint === 'Included_In' || constraint === 'Time_Subdivision'}"${constraint ? ` CONSTRAINTS="${constraint}"` : ''}/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="3.0" FORMAT="3.0">
<HEADER${units ? ` TIME_UNITS="${units}"` : ''}/>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}"${v === null ? '' : ` TIME_VALUE="${v}"`}/>`).join('')}</TIME_ORDER>
${tierXml}${typeXml}
</ANNOTATION_DOCUMENT>`;
}

const wordsOf = (doc) => doc.words.map((w) => doc.body.slice(w.begin, w.end));

describe('a dependent tier listed before its parent tier', () => {
  const tiers = [
    { id: 'T', type: 'u', anns: [['a1', 'los perros', 0, 1000]] },
    {
      id: 'W',
      type: 'wd',
      parent: 'T',
      anns: [
        ['w1', 'los', 'a1', null],
        ['w2', 'perros', 'a1', 'w1'],
      ],
    },
    {
      id: 'G',
      type: 'ge',
      parent: 'W',
      anns: [
        ['g1', 'DET', 'w1', null],
        ['g2', 'dog.PL', 'w2', null],
      ],
    },
    { id: 'ft', type: 'ge', parent: 'T', anns: [['f1', 'the dogs', 'a1', null]] },
  ];
  const types = { u: null, wd: 'Symbolic_Subdivision', ge: 'Symbolic_Association' };

  it('imports the same as with the parent first', () => {
    const before = buildFrom([[eafXml({ types, tiers }), 'x.eaf']]).build;
    const after = buildFrom([[eafXml({ types, tiers: [...tiers].reverse() }), 'x.eaf']]).build;
    expect(wordsOf(after.documents[0])).toEqual(['los', 'perros']);
    expect(after.documents[0].words.map((w) => w.fields)).toEqual([{ G: 'DET' }, { G: 'dog.PL' }]);
    expect(after.documents[0].sentences[0].fields).toEqual({ ft: 'the dogs' });
    const strip = ({ body, sentences, words, alignments, warnings }) => ({
      body,
      sentences,
      words,
      alignments,
      warnings,
    });
    expect(strip(after.documents[0])).toEqual(strip(before.documents[0]));
  });
});

// The EAF format description (MPI, "EAF Annotation Format 3.0 and ELAN",
// section 2.5): on a Time_Subdivision tier "the first and last child
// annotations share a time slot with the parent annotation", and the slots
// between are chained, with no TIME_VALUE until someone aligns them.
describe('Time_Subdivision words on time slots with no value', () => {
  const xml = slotEaf({
    types: { u: null, wd: 'Time_Subdivision', ge: 'Symbolic_Association' },
    slots: [
      ['ts1', 0],
      ['ts2', null],
      ['ts3', null],
      ['ts4', 1500],
      ['ts5', 2000],
      ['ts6', null],
      ['ts7', 3000],
    ],
    tiers: [
      {
        id: 'T',
        type: 'u',
        anns: [
          ['a1', 'los perros corren', 'ts1', 'ts4'],
          ['a2', 'hola amigo', 'ts5', 'ts7'],
        ],
      },
      {
        id: 'W',
        type: 'wd',
        parent: 'T',
        anns: [
          ['w1', 'los', 'ts1', 'ts2'],
          ['w2', 'perros', 'ts2', 'ts3'],
          ['w3', 'corren', 'ts3', 'ts4'],
          ['w4', 'hola', 'ts5', 'ts6'],
          ['w5', 'amigo', 'ts6', 'ts7'],
        ],
      },
      {
        id: 'G',
        type: 'ge',
        parent: 'W',
        anns: [
          { id: 'g1', value: 'DET', ref: 'w1' },
          { id: 'g3', value: 'run', ref: 'w3' },
          { id: 'g5', value: 'friend', ref: 'w5' },
        ],
      },
    ],
  });

  it('places each word in the utterance whose slots enclose its own, in slot order', () => {
    const { build, nodes, roles } = buildFrom([[xml, 'x.eaf']]);
    expect(roles[nodes.find((n) => n.baseName === 'W').key]).toBe(ROLES.WORD);
    const doc = build.documents[0];
    expect(doc.body).toBe('los perros corren\nhola amigo');
    expect(wordsOf(doc)).toEqual(['los', 'perros', 'corren', 'hola', 'amigo']);
    expect(doc.words.map((w) => w.sentenceIndex)).toEqual([0, 0, 0, 1, 1]);
    expect(doc.words.map((w) => w.fields.G ?? null)).toEqual(['DET', null, 'run', null, 'friend']);
    expect(doc.warnings).toEqual([]);
  });

  it('places them in an utterance that has no time either', () => {
    const unaligned = xml.replace('TIME_VALUE="0"', '').replace('TIME_VALUE="1500"', '');
    const doc = buildFrom([[unaligned, 'x.eaf']]).build.documents[0];
    expect(doc.body).toBe('los perros corren\nhola amigo');
    expect(wordsOf(doc)).toEqual(['los', 'perros', 'corren', 'hola', 'amigo']);
  });
});

// Three tiers of the same shape: an utterance tier T, a Time_Subdivision word
// tier W under it and a gloss tier G under the words. `words` is
// [[id, value, slot1, slot2]], glossed "g-" plus the value.
const subdivided = (slots, utterances, words) =>
  slotEaf({
    types: { u: null, wd: 'Time_Subdivision', ge: 'Symbolic_Association' },
    slots,
    tiers: [
      { id: 'T', type: 'u', anns: utterances },
      { id: 'W', type: 'wd', parent: 'T', anns: words },
      {
        id: 'G',
        type: 'ge',
        parent: 'W',
        anns: words.map(([id, value]) => ({ id: `g${id}`, value: `g-${value}`, ref: id })),
      },
    ],
  });

describe('the rules that place a time-aligned child', () => {
  it('places words listed out of order in the file in slot order', () => {
    const xml = subdivided(
      [
        ['ts1', 0],
        ['ts2', null],
        ['ts3', 700],
        ['ts4', 1500],
      ],
      [['a1', 'los perros corren', 'ts1', 'ts4']],
      [
        ['w3', 'corren', 'ts3', 'ts4'],
        ['w1', 'los', 'ts1', 'ts2'],
        ['w2', 'perros', 'ts2', 'ts3'],
      ],
    );
    const doc = buildFrom([[xml, 'x.eaf']]).build.documents[0];
    expect(wordsOf(doc)).toEqual(['los', 'perros', 'corren']);
    expect(doc.words.map((w) => w.fields.G)).toEqual(['g-los', 'g-perros', 'g-corren']);
    expect(doc.warnings).toEqual([]);
  });

  it('places a child whose end slot is past its parent in no parent, and says so', () => {
    const xml = subdivided(
      [
        ['t1', 0],
        ['x1', null],
        ['t2', 1000],
        ['t3', 1000],
        ['t4', 2000],
      ],
      [
        ['a1', 'aa bb', 't1', 't2'],
        ['a2', 'cc', 't3', 't4'],
      ],
      [
        ['w1', 'aa', 't1', 'x1'],
        ['w2', 'bb', 'x1', 't4'],
        ['w3', 'cc', 't3', 't4'],
      ],
    );
    const doc = buildFrom([[xml, 'x.eaf']]).build.documents[0];
    expect(wordsOf(doc)).toEqual(['aa', 'cc']);
    expect(doc.words.map((w) => w.fields.G)).toEqual(['g-aa', 'g-cc']);
    expect(doc.warnings).toContain('W: skipped 1 annotation that lies in no annotation of T.');
  });

  it('places the words of a subdivision whose inner slots are listed last by their shared slots', () => {
    // The inner slots listed after everything else, as ELAN's FLEx import
    // writes them: the order of TIME_ORDER cannot place the words, so each
    // goes where its chain of shared slots starts, and the last word of the
    // first utterance, which runs from a late slot back to its parent's end,
    // lies in that utterance only.
    const xml = subdivided(
      [
        ['t1', 0],
        ['t2', 1000],
        ['t3', 1000],
        ['t4', 2000],
        ['x1', null],
        ['x2', null],
        ['y1', null],
      ],
      [
        ['a1', 'aa bb cc', 't1', 't2'],
        ['a2', 'cc ee', 't3', 't4'],
      ],
      [
        ['w1', 'aa', 't1', 'x1'],
        ['w2', 'bb', 'x1', 'x2'],
        ['w3', 'cc', 'x2', 't2'],
        ['w4', 'cc', 't3', 'y1'],
        ['w5', 'ee', 'y1', 't4'],
      ],
    );
    const doc = buildFrom([[xml, 'x.eaf']]).build.documents[0];
    expect(wordsOf(doc)).toEqual(['aa', 'bb', 'cc', 'cc', 'ee']);
    expect(doc.sentences.map((s) => doc.body.slice(s.begin, s.end).trim())).toEqual([
      'aa bb cc',
      'cc ee',
    ]);
    expect(doc.warnings).toEqual([]);
  });

  it('places a child whose middle is on the boundary of two parents in the later one only', () => {
    const xml = eafXml({
      types: { u: null, seg: 'Included_In' },
      tiers: [
        {
          id: 'Spch',
          type: 'u',
          anns: [
            ['s1', 'one', 0, 1000],
            ['s2', 'two', 1000, 2000],
          ],
        },
        {
          id: 'Seg',
          type: 'seg',
          parent: 'Spch',
          anns: [
            ['g1', 'one', 0, 900],
            ['g2', 'two', 900, 1100],
          ],
        },
      ],
    });
    const parsed = [readEaf(xml, 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = Object.fromEntries(
      nodes.map((n) => [n.key, n.baseName === 'Seg' ? ROLES.ALIGNMENT : ROLES.UTTERANCE]),
    );
    const doc = buildElanDocuments(parsed, nodes, roles).documents[0];
    expect(doc.alignments.map((a) => [a.begin, a.timeBegin, a.timeEnd])).toEqual([
      [0, 0, 0.9],
      [4, 0.9, 1.1],
    ]);
    expect(doc.warnings).toEqual([]);
  });
});

// An utterance tier T and an Included_In word tier W, mapped as the words.
const includedWords = (xml) => {
  const parsed = [readEaf(xml, 'x.eaf')];
  const { nodes } = compareSchemas(parsed);
  const roles = Object.fromEntries(
    nodes.map((n) => [n.key, n.baseName === 'W' ? ROLES.WORD : ROLES.UTTERANCE]),
  );
  return buildElanDocuments(parsed, nodes, roles).documents[0];
};
const included = (slots, utterances, words) =>
  slotEaf({
    types: { u: null, wd: 'Included_In' },
    slots,
    tiers: [
      { id: 'T', type: 'u', anns: utterances },
      { id: 'W', type: 'wd', parent: 'T', anns: words },
    ],
  });

describe('finding the parent of a time-aligned child', () => {
  it('finds the longer of two parents that start together', () => {
    const doc = includedWords(
      included(
        [
          ['t1', 1000],
          ['t2', 2000],
          ['t3', 1000],
          ['t4', 1000],
          ['c1', 1200],
          ['c2', 1800],
        ],
        [
          ['b', 'bee', 't1', 't2'],
          ['z', 'zed', 't3', 't4'],
        ],
        [['w1', 'bee', 'c1', 'c2']],
      ),
    );
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['bee']);
    expect(doc.warnings.some((w) => /lies in no annotation/.test(w))).toBe(false);
  });

  it('places a child that starts a little before its parent by its midpoint', () => {
    const doc = includedWords(
      included(
        [
          ['t1', 0],
          ['t2', 900],
          ['c1', 950],
          ['t3', 1000],
          ['c2', 1300],
          ['t4', 2000],
        ],
        [
          ['a', 'aa', 't1', 't2'],
          ['b', 'bb', 't3', 't4'],
        ],
        [['w1', 'bb', 'c1', 'c2']],
      ),
    );
    expect(doc.words.map((w) => [doc.body.slice(w.begin, w.end), w.sentenceIndex])).toEqual([
      ['bb', 1],
    ]);
    expect(doc.warnings).toEqual([]);
  });

  it('finds parents listed out of time order in the file', () => {
    const doc = includedWords(
      included(
        [
          ['t5', 2000],
          ['t6', 2900],
          ['t3', 1000],
          ['t4', 1900],
          ['t1', 0],
          ['t2', 900],
          ['c1', 1200],
          ['c2', 1600],
        ],
        [
          ['c', 'cc', 't5', 't6'],
          ['b', 'bb', 't3', 't4'],
          ['a', 'aa', 't1', 't2'],
        ],
        [['w1', 'bb', 'c1', 'c2']],
      ),
    );
    expect(doc.body).toBe('aa\nbb\ncc');
    expect(doc.words.map((w) => [doc.body.slice(w.begin, w.end), w.sentenceIndex])).toEqual([
      ['bb', 1],
    ]);
    expect(doc.warnings).toEqual([]);
  });

  it('finds parents with no times listed out of slot order in the file', () => {
    const doc = includedWords(
      included(
        [
          ['s1', null],
          ['s2', null],
          ['s3', null],
          ['c1', null],
          ['c2', null],
          ['s4', null],
          ['s5', null],
          ['s6', null],
        ],
        [
          ['c', 'cc', 's5', 's6'],
          ['b', 'bb', 's3', 's4'],
          ['a', 'aa', 's1', 's2'],
        ],
        [['w1', 'bb', 'c1', 'c2']],
      ),
    );
    expect(doc.body).toBe('aa\nbb\ncc');
    expect(doc.words.map((w) => [doc.body.slice(w.begin, w.end), w.sentenceIndex])).toEqual([
      ['bb', 1],
    ]);
    expect(doc.warnings).toEqual([]);
  });
});

describe('losses the import names', () => {
  it('counts what hangs under an empty utterance', () => {
    const xml = eafXml({
      types: { u: null, wd: 'Symbolic_Subdivision', ft: 'Symbolic_Association' },
      tiers: [
        {
          id: 'T',
          type: 'u',
          anns: [
            ['a1', 'uno', 0, 500],
            ['a2', '', 500, 900],
          ],
        },
        {
          id: 'W',
          type: 'wd',
          parent: 'T',
          anns: [
            ['w1', 'uno', 'a1', null],
            ['w2', 'dos', 'a2', null],
            ['w3', 'tres', 'a2', 'w2'],
          ],
        },
        { id: 'ft', type: 'ft', parent: 'T', anns: [['f2', 'two three', 'a2', null]] },
      ],
    });
    const doc = buildFrom([[xml, 'x.eaf']]).build.documents[0];
    expect(doc.body).toBe('uno');
    expect(doc.warnings).toEqual([
      'Skipped 1 empty annotation on the tier "T" in x.eaf.',
      'Skipped 3 annotations under empty annotations on the tier "T" in x.eaf.',
    ]);
  });

  it('places a time-aligned child by its midpoint, so one ending past its parent is kept', () => {
    const xml = eafXml({
      types: { u: null, seg: 'Included_In' },
      tiers: [
        {
          id: 'Spch',
          type: 'u',
          anns: [
            ['s1', 'one two', 0, 2000],
            ['s2', 'three', 3000, 4000],
          ],
        },
        {
          id: 'Seg',
          type: 'seg',
          parent: 'Spch',
          anns: [
            ['g1', 'one', 0, 1000],
            ['g2', 'two', 1000, 2010],
            ['g3', 'three', 2990, 4000],
            ['g4', 'stray', 2200, 2800],
          ],
        },
      ],
    });
    const parsed = [readEaf(xml, 'x.eaf')];
    const { nodes } = compareSchemas(parsed);
    const roles = Object.fromEntries(
      nodes.map((n) => [n.key, n.baseName === 'Seg' ? ROLES.ALIGNMENT : ROLES.UTTERANCE]),
    );
    const doc = buildElanDocuments(parsed, nodes, roles).documents[0];
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 1],
      [1, 2.01],
      [2.99, 4],
    ]);
    expect(doc.warnings).toEqual(['Seg: skipped 1 annotation that lies in no annotation of Spch.']);
  });

  it('counts a reference to an annotation the file does not have', () => {
    const xml = eafXml({
      types: { u: null, ft: 'Symbolic_Association' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'hola', 0, 500]] },
        {
          id: 'ft',
          type: 'ft',
          parent: 'T',
          anns: [
            ['f1', 'hello', 'a1', null],
            ['f2', 'lost', 'a9', null],
            ['f3', 'lost too', 'a8', null],
          ],
        },
      ],
    });
    const doc = buildFrom([[xml, 'x.eaf']]).build.documents[0];
    expect(doc.sentences[0].fields).toEqual({ ft: 'hello' });
    expect(doc.warnings).toEqual([
      'ft: skipped 2 annotations that refer to an annotation the file does not have.',
    ]);
  });
});

describe('TIME_UNITS', () => {
  const file = (units) =>
    slotEaf({
      types: { u: null },
      units,
      slots: [
        ['ts1', 0],
        ['ts2', 25],
      ],
      tiers: [{ id: 'T', type: 'u', anns: [['a1', 'hola', 'ts1', 'ts2']] }],
    });

  it('reads milliseconds, written or by default', () => {
    expect(readEaf(file('milliseconds'), 'x.eaf').tiers[0].annotations[0].endMs).toBe(25);
    expect(readEaf(file(null), 'x.eaf').tiers[0].annotations[0].endMs).toBe(25);
  });

  it('reads milliseconds in any case and with spaces around, and an empty value', () => {
    for (const units of ['Milliseconds', ' milliseconds ', 'MILLISECONDS', '']) {
      const xml = file(null).replace('<HEADER/>', `<HEADER TIME_UNITS="${units}"/>`);
      expect(readEaf(xml, 'x.eaf').tiers[0].annotations[0].endMs).toBe(25);
    }
  });

  it('refuses a file timed in video frames', () => {
    expect(() => readEaf(file('PAL-frames'), 'x.eaf')).toThrow(EafError);
    expect(() => readEaf(file('NTSC-frames'), 'x.eaf')).toThrow(
      'x.eaf gives its times in NTSC-frames. Only a file timed in milliseconds can be imported.',
    );
  });
});

describe('a tier whose linguistic type is not declared', () => {
  it('is read as a tier of its own and imported when mapped', () => {
    const xml = eafXml({
      types: { u: null, wd: 'Symbolic_Subdivision' },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'los perros', 0, 1000]] },
        {
          id: 'W',
          type: 'wd',
          parent: 'T',
          anns: [
            ['w1', 'los', 'a1', null],
            ['w2', 'perros', 'a1', 'w1'],
          ],
        },
        {
          id: 'G',
          type: 'nowhere',
          parent: 'W',
          anns: [
            ['g1', 'DET', 'w1', null],
            ['g2', 'dog.PL', 'w2', null],
          ],
        },
        { id: 'ft', type: 'nowhere', parent: 'T', anns: [['f1', 'the dogs', 'a1', null]] },
      ],
    });
    const { build, nodes, roles } = buildFrom([[xml, 'x.eaf']]);
    const roleOf = (name) => roles[nodes.find((n) => n.baseName === name).key];
    expect(roleOf('G')).toBe(ROLES.WORD_FIELD);
    expect(roleOf('ft')).toBe(ROLES.SENTENCE_FIELD);
    const doc = build.documents[0];
    expect(doc.words.map((w) => w.fields)).toEqual([{ G: 'DET' }, { G: 'dog.PL' }]);
    expect(doc.sentences[0].fields).toEqual({ ft: 'the dogs' });
    expect(doc.warnings).toEqual([]);
  });

  it('names the time-aligned annotations it cannot place under the parent tier', () => {
    const xml = eafXml({
      types: { u: null },
      tiers: [
        { id: 'T', type: 'u', anns: [['a1', 'los perros', 0, 1000]] },
        {
          id: 'S',
          type: 'nowhere',
          parent: 'T',
          anns: [
            ['s1', 'los', 0, 400],
            ['s2', 'perros', 400, 1000],
          ],
        },
      ],
    });
    const { build, nodes, roles } = buildFrom([[xml, 'x.eaf']]);
    expect(roles[nodes.find((n) => n.baseName === 'S').key]).toBe(ROLES.SENTENCE_FIELD);
    const doc = build.documents[0];
    expect(doc.sentences[0].fields).toEqual({});
    expect(doc.warnings).toEqual([
      'S: skipped 2 annotations. Its tier type nowhere is not declared in the file.',
    ]);
  });
});
