import { describe, it, expect } from 'vitest';
import {
  buildEafDocument as buildEafDocumentSaid,
  elanLossSummary as elanLossSummarySaid,
  defaultElanOptions,
  placeholderTimesWarning,
} from './elan.js';
import {
  containedAlignments,
  containedIn,
  sentenceTiming,
  sentenceSpeaker,
} from '../domain/sentenceSegments.js';
import {
  readElanFieldNames,
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
} from '../domain/elanFieldNames.js';
import { readEaf } from '../import/elan/readEaf.js';
import { baseOf, tierName } from '../import/elan/settings.js';
import { readMorphForm } from '../import/elan/buildDocuments.js';
import {
  makeFixtureDoc,
  makeLongAlignedDoc,
  makeSentence,
  makeAlignmentToken,
} from './testFixtures.js';
import { english } from '../../../test/english.js';

// The field each tier read back fills: its row's name less the "@", or
// the field our own record of field names gives that, as the import's
// presets name a field (settings.js withPresets), by tier id.
const fieldsBack = (xml) => {
  const file = readEaf(xml, 'x.eaf');
  const record = readElanFieldNames(file.properties[ELAN_FIELD_NAMES_PROPERTY]);
  return new Map(
    file.tiers.map((t) => {
      const base = baseOf(tierName(t).name);
      return [t.id, record.get(base) ?? base];
    }),
  );
};

// What these give is read in English (test/english.js).
const buildEafDocument = (...args) => english(buildEafDocumentSaid(...args));
const elanLossSummary = (...args) => english(elanLossSummarySaid(...args));

const CONTEXT = { exportedAt: '2026-08-31T12:00:00.000Z' };

const OPTIONS = {
  orthographies: ['Translit'],
  wordFields: ['POS'],
  morphFields: ['Gloss'],
  sentFields: ['Translation', 'Note'],
  segmentMorphemes: true,
  affixMarkers: true,
  perSpeaker: true,
};

const parse = (xml) => {
  const dom = new DOMParser().parseFromString(xml, 'text/xml');
  expect(dom.querySelector('parsererror')).toBeNull();
  return dom;
};

const build = (doc, options = OPTIONS, context = CONTEXT) =>
  parse(buildEafDocument(doc, options, context));

// happy-dom's CSS selector parser rejects underscores in tag names, and every
// EAF element name has one, so the tree is addressed by tag rather than query.
const all = (node, tag) => [...node.getElementsByTagName(tag)];
const one = (node, tag) => node.getElementsByTagName(tag)[0] ?? null;
const withAttr = (node, tag, name, value) =>
  all(node, tag).find((n) => n.getAttribute(name) === value) ?? null;

const tierNamed = (dom, id) => withAttr(dom, 'TIER', 'TIER_ID', id);
const valuesOf = (tier) => all(tier, 'ANNOTATION_VALUE').map((n) => n.textContent);
const annotationIds = (dom) =>
  [...all(dom, 'ALIGNABLE_ANNOTATION'), ...all(dom, 'REF_ANNOTATION')].map((n) =>
    n.getAttribute('ANNOTATION_ID'),
  );

// A two-sentence document sharing one body, for the timing/speaker cases.
// "uno dos" [0,7) and "tres" [8,12).
const twoSentenceDoc = (alignmentTokens = []) => {
  const tok = (id, begin, end, content) => ({
    id,
    begin,
    end,
    content,
    metadata: {},
    orthographies: {},
    annotations: {},
    vocabItem: null,
    morphemes: [],
  });
  return {
    document: { id: 'd2', name: 'Two', mediaUrl: null, metadata: {} },
    body: 'uno dos tres',
    sortedSentences: [
      makeSentence({ begin: 0, end: 7, tokens: [tok('t1', 0, 3, 'uno'), tok('t2', 4, 7, 'dos')] }),
      makeSentence({ begin: 8, end: 12, tokens: [tok('t3', 8, 12, 'tres')] }),
    ],
    alignmentTokens,
  };
};

// Three one-word sentences, "uno" [0,3), "dos" [4,7) and "tres" [8,12).
const threeSentenceDoc = (alignmentTokens = []) => {
  const doc = twoSentenceDoc(alignmentTokens);
  const [first, second] = doc.sortedSentences;
  const [uno, dos] = first.tokens;
  return {
    ...doc,
    sortedSentences: [
      makeSentence({ begin: 0, end: 3, tokens: [uno] }),
      makeSentence({ begin: 4, end: 7, tokens: [dos] }),
      second,
    ],
  };
};

// Each sentence annotation's [begin, end] TIME_VALUEs on a tier, null where
// a slot has none.
const sentenceSpans = (dom, tierId = 'Sentence') => {
  const slot = (id) => withAttr(dom, 'TIME_SLOT', 'TIME_SLOT_ID', id).getAttribute('TIME_VALUE');
  return all(tierNamed(dom, tierId), 'ALIGNABLE_ANNOTATION').map((a) => [
    slot(a.getAttribute('TIME_SLOT_REF1')),
    slot(a.getAttribute('TIME_SLOT_REF2')),
  ]);
};

describe('buildEafDocument', () => {
  it('produces a well-formed EAF 2.8 document', () => {
    const dom = build(makeFixtureDoc());
    const root = dom.documentElement;
    expect(root.tagName).toBe('ANNOTATION_DOCUMENT');
    expect(root.getAttribute('VERSION')).toBe('2.8');
    expect(root.getAttribute('FORMAT')).toBe('2.8');
    expect(root.getAttribute('DATE')).toBe(CONTEXT.exportedAt);
    expect(root.getAttribute('AUTHOR')).toBe('plaid-igt');
    expect(root.getAttribute('xsi:noNamespaceSchemaLocation')).toBe(
      'http://www.mpi.nl/tools/elan/EAFv2.8.xsd',
    );
    expect(one(dom, 'HEADER').getAttribute('TIME_UNITS')).toBe('milliseconds');
  });

  it('writes all four stereotypes and the linguistic types, as ELAN does', () => {
    const dom = build(makeFixtureDoc());
    expect(all(dom, 'CONSTRAINT').map((c) => c.getAttribute('STEREOTYPE'))).toEqual([
      'Time_Subdivision',
      'Symbolic_Subdivision',
      'Symbolic_Association',
      'Included_In',
    ]);
    const types = all(dom, 'LINGUISTIC_TYPE');
    const byId = Object.fromEntries(types.map((t) => [t.getAttribute('LINGUISTIC_TYPE_ID'), t]));
    expect(byId.Sentence.getAttribute('TIME_ALIGNABLE')).toBe('true');
    expect(byId.Sentence.getAttribute('CONSTRAINTS')).toBeNull();
    expect(byId.Segment.getAttribute('CONSTRAINTS')).toBe('Included_In');
    expect(byId.Word.getAttribute('CONSTRAINTS')).toBe('Symbolic_Subdivision');
    expect(byId.Word.getAttribute('TIME_ALIGNABLE')).toBe('false');
    expect(byId.Annotation.getAttribute('CONSTRAINTS')).toBe('Symbolic_Association');
  });

  it('builds the sentence > word > morph tier tree with the right parents', () => {
    const dom = build(makeFixtureDoc());
    expect(tierNamed(dom, 'Sentence').getAttribute('PARENT_REF')).toBeNull();
    expect(tierNamed(dom, 'Word').getAttribute('PARENT_REF')).toBe('Sentence');
    expect(tierNamed(dom, 'Word').getAttribute('LINGUISTIC_TYPE_REF')).toBe('Word');
    expect(tierNamed(dom, 'Morph').getAttribute('PARENT_REF')).toBe('Word');
    expect(tierNamed(dom, 'POS').getAttribute('PARENT_REF')).toBe('Word');
    expect(tierNamed(dom, 'Translit').getAttribute('PARENT_REF')).toBe('Word');
    expect(tierNamed(dom, 'Gloss').getAttribute('PARENT_REF')).toBe('Morph');
    expect(tierNamed(dom, 'Translation').getAttribute('PARENT_REF')).toBe('Sentence');
  });

  it('carries the sentence text, the words, and the morphemes with affix markers', () => {
    const dom = build(makeFixtureDoc());
    expect(valuesOf(tierNamed(dom, 'Sentence'))).toEqual(['perros corren.']);
    // Punctuation is not a word: ELAN has no equivalent of FLEx's punct item.
    expect(valuesOf(tierNamed(dom, 'Word'))).toEqual(['perros', 'corren']);
    // "s" is an enclitic, so the joint is "=" rather than "-".
    expect(valuesOf(tierNamed(dom, 'Morph'))).toEqual(['perro', '=s']);
    expect(valuesOf(tierNamed(dom, 'Gloss'))).toEqual(['dog', 'PL']);
    expect(valuesOf(tierNamed(dom, 'POS'))).toEqual(['NOUN', 'VERB']);
  });

  it('writes each joint on the side of the bound form, so the import reads the clitics back', () => {
    // "sin": the proclitic "s" and the stem "in". "melarikan": the prefix
    // "me", the stem "lari", the suffix "kan".
    const morph = (id, form, morphType) => ({
      id,
      content: form,
      metadata: { form, morphType },
      morphType,
      annotations: {},
      vocabItem: null,
    });
    const doc = twoSentenceDoc();
    doc.sortedSentences[0].tokens[0].morphemes = [
      morph('a', 's', 'proclitic'),
      morph('b', 'in', 'stem'),
    ];
    doc.sortedSentences[0].tokens[1].morphemes = [
      morph('c', 'me', 'prefix'),
      morph('d', 'lari', 'stem'),
      morph('e', 'kan', 'suffix'),
    ];
    const dom = build(doc);
    const forms = valuesOf(tierNamed(dom, 'Morph'));
    expect(forms).toEqual(['s=', 'in', 'me-', 'lari', '-kan']);
    // As the import reads them: the proclitic typed, the stem not an enclitic.
    expect(forms.map((f) => readMorphForm(f))).toEqual([
      { form: 's', morphType: 'proclitic' },
      { form: 'in', morphType: null },
      { form: 'me', morphType: null },
      { form: 'lari', morphType: null },
      { form: 'kan', morphType: null },
    ]);
  });

  it('omits affix markers when asked, for exact-form searching', () => {
    const dom = build(makeFixtureDoc(), { ...OPTIONS, affixMarkers: false });
    expect(valuesOf(tierNamed(dom, 'Morph'))).toEqual(['perro', 's']);
  });

  it('drops the Morph tier and its fields when segmentation is off', () => {
    const dom = build(makeFixtureDoc(), { ...OPTIONS, segmentMorphemes: false });
    expect(tierNamed(dom, 'Morph')).toBeNull();
    expect(tierNamed(dom, 'Gloss')).toBeNull();
    expect(tierNamed(dom, 'Word')).not.toBeNull();
  });

  it('chains symbolic subdivisions with PREVIOUS_ANNOTATION', () => {
    const dom = build(makeFixtureDoc());
    const refs = all(tierNamed(dom, 'Word'), 'REF_ANNOTATION');
    expect(refs[0].getAttribute('PREVIOUS_ANNOTATION')).toBeNull();
    expect(refs[1].getAttribute('PREVIOUS_ANNOTATION')).toBe(refs[0].getAttribute('ANNOTATION_ID'));
    // Both words hang off the one sentence annotation.
    const sentenceId = one(dom, 'ALIGNABLE_ANNOTATION').getAttribute('ANNOTATION_ID');
    expect(refs.map((r) => r.getAttribute('ANNOTATION_REF'))).toEqual([sentenceId, sentenceId]);
  });

  it('omits an association annotation where the value is empty, and keeps its tier', () => {
    const dom = build(makeFixtureDoc());
    // "corren" has an empty Translit and the sentence has an empty Note. The
    // Note tier is still written, so every document of an export has one shape.
    expect(valuesOf(tierNamed(dom, 'Translit'))).toEqual(['perros-translit']);
    expect(valuesOf(tierNamed(dom, 'Note'))).toEqual([]);
    expect(valuesOf(tierNamed(dom, 'Translation'))).toEqual(['The dogs run.']);
  });

  it('escapes XML specials', () => {
    const xml = buildEafDocument(makeFixtureDoc(), OPTIONS, CONTEXT);
    expect(xml).toContain('Test &amp; Doc');
    expect(withAttr(parse(xml), 'PROPERTY', 'NAME', 'documentName').textContent).toBe('Test & Doc');
  });

  it('carries document metadata as HEADER properties', () => {
    const dom = build(makeFixtureDoc());
    const props = Object.fromEntries(
      all(dom, 'PROPERTY').map((p) => [p.getAttribute('NAME'), p.textContent]),
    );
    expect(props.Source).toBe('Field notes');
    expect(props.Genre).toBe('narrative');
  });

  it("leaves out the reserved plaid metadata, a document's text direction (R4-5-3)", () => {
    const doc = makeFixtureDoc();
    doc.metadata = { ...doc.metadata, plaid: { textDirection: 'rtl' } };
    const names = all(build(doc), 'PROPERTY').map((p) => p.getAttribute('NAME'));
    expect(names).not.toContain('plaid');
    expect(names).toContain('Source');
  });
});

describe('time alignment', () => {
  it('gives a sentence the span of the alignment tokens inside it, in milliseconds', () => {
    const dom = build(
      makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)] }),
    );
    const ann = one(dom, 'ALIGNABLE_ANNOTATION');
    const slotValue = (id) =>
      withAttr(dom, 'TIME_SLOT', 'TIME_SLOT_ID', id).getAttribute('TIME_VALUE');
    expect(slotValue(ann.getAttribute('TIME_SLOT_REF1'))).toBe('1250');
    expect(slotValue(ann.getAttribute('TIME_SLOT_REF2'))).toBe('3500');
  });

  it('spans several contained alignments and exposes them on an Included_In tier', () => {
    const doc = twoSentenceDoc([
      makeAlignmentToken('a1', 0, 3, 0.5, 1.0),
      makeAlignmentToken('a2', 4, 7, 1.0, 2.0),
      makeAlignmentToken('a3', 8, 12, 3.0, 4.0),
    ]);
    const dom = build(doc);
    const segments = tierNamed(dom, 'Segment');
    expect(segments.getAttribute('PARENT_REF')).toBe('Sentence');
    expect(segments.getAttribute('LINGUISTIC_TYPE_REF')).toBe('Segment');
    expect(valuesOf(segments)).toEqual(['uno', 'dos', 'tres']);

    // Sentence 1 spans a1..a2, sentence 2 is exactly a3.
    const slot = (id) => withAttr(dom, 'TIME_SLOT', 'TIME_SLOT_ID', id).getAttribute('TIME_VALUE');
    const sentenceAnns = all(tierNamed(dom, 'Sentence'), 'ALIGNABLE_ANNOTATION');
    expect(
      sentenceAnns.map((a) => [
        slot(a.getAttribute('TIME_SLOT_REF1')),
        slot(a.getAttribute('TIME_SLOT_REF2')),
      ]),
    ).toEqual([
      ['500', '2000'],
      ['3000', '4000'],
    ]);
  });

  it('writes no segment where one would only duplicate its parent', () => {
    const dom = build(twoSentenceDoc([makeAlignmentToken('a1', 0, 7, 0.5, 2.0)]));
    expect(valuesOf(tierNamed(dom, 'Segment'))).toEqual([]);
  });

  it("gives a straddling segment's time to neither sentence", () => {
    // One token straddling both sentences belongs to neither, so no sentence
    // has a time and both get placeholder times, not 500 to 4000.
    const dom = build(twoSentenceDoc([makeAlignmentToken('a1', 0, 12, 0.5, 4.0)]));
    expect(sentenceSpans(dom)).toEqual([
      ['0', '2000'],
      ['2000', '4000'],
    ]);
    // The document is still complete: every sentence and word is there.
    expect(valuesOf(tierNamed(dom, 'Sentence'))).toEqual(['uno dos', 'tres']);
  });

  it('leaves an unaligned sentence among aligned ones without a time', () => {
    const placed = [];
    const dom = build(twoSentenceDoc([makeAlignmentToken('a1', 0, 7, 0.5, 2.0)]), OPTIONS, {
      ...CONTEXT,
      onPlaceholderTimes: () => placed.push(1),
    });
    expect(sentenceSpans(dom)).toEqual([
      ['500', '2000'],
      [null, null],
    ]);
    expect(placed).toEqual([]);
    expect(withAttr(dom, 'PROPERTY', 'NAME', ELAN_PLACEHOLDER_TIMES_PROPERTY)).toBeNull();
  });

  it('says how many segments it left out for crossing a sentence break', () => {
    const warnings = [];
    buildEafDocument(
      twoSentenceDoc([
        makeAlignmentToken('a1', 0, 3, 0.5, 1.0),
        makeAlignmentToken('a2', 4, 12, 1.0, 4.0),
      ]),
      OPTIONS,
      { ...CONTEXT, onWarning: (m) => warnings.push(m) },
    );
    expect(english(warnings)).toEqual(['1 segment crosses a sentence break and was left out.']);
    const none = [];
    buildEafDocument(twoSentenceDoc([makeAlignmentToken('a1', 0, 7, 0.5, 2.0)]), OPTIONS, {
      ...CONTEXT,
      onWarning: (m) => none.push(m),
    });
    expect(none).toEqual([]);
  });

  it('gives a document with no time placeholder times, and marks the file', () => {
    const dom = build(makeFixtureDoc());
    const slots = all(dom, 'TIME_SLOT');
    expect(slots.map((s) => s.getAttribute('TIME_VALUE'))).toEqual(['0', '2000']);
    expect(all(dom, 'ALIGNABLE_ANNOTATION')).toHaveLength(1);
    expect(withAttr(dom, 'PROPERTY', 'NAME', ELAN_PLACEHOLDER_TIMES_PROPERTY).textContent).toBe(
      'true',
    );
  });

  it('gives each sentence 2 seconds in text order, and says so once', () => {
    const placed = [];
    const dom = build(threeSentenceDoc(), OPTIONS, {
      ...CONTEXT,
      onPlaceholderTimes: () => placed.push(1),
    });
    expect(sentenceSpans(dom)).toEqual([
      ['0', '2000'],
      ['2000', '4000'],
      ['4000', '6000'],
    ]);
    expect(placed).toHaveLength(1);
    // Nothing to put on the Segment tier: there are no segments.
    expect(valuesOf(tierNamed(dom, 'Segment'))).toEqual([]);
    expectBaseConstraints(dom);
  });

  it('warns of the documents given placeholder times in one sentence with their count', () => {
    expect(english(placeholderTimesWarning(1))).toBe(
      '1 document has no times. Its sentences were given placeholder times of 2 seconds each.',
    );
    expect(english(placeholderTimesWarning(3))).toBe(
      '3 documents have no times. Their sentences were given placeholder times of 2 seconds each.',
    );
  });

  it('gives a document with no sentences no times and no mark', () => {
    const placed = [];
    const doc = { ...twoSentenceDoc(), body: '', sortedSentences: [] };
    const dom = build(doc, OPTIONS, { ...CONTEXT, onPlaceholderTimes: () => placed.push(1) });
    expect(all(dom, 'TIME_SLOT')).toEqual([]);
    expect(withAttr(dom, 'PROPERTY', 'NAME', ELAN_PLACEHOLDER_TIMES_PROPERTY)).toBeNull();
    expect(placed).toEqual([]);
  });

  it('keeps both base constraints with placeholder times on per-speaker tiers', () => {
    // Speakers come from segments whose times are unusable, so no sentence
    // has a time and the speakers' tiers share the placeholder sequence.
    const doc = threeSentenceDoc([
      { id: 's1', begin: 0, end: 3, metadata: { speaker: 'Ana' } },
      { id: 's2', begin: 4, end: 7, metadata: { speaker: 'Bo' } },
      { id: 's3', begin: 8, end: 12, metadata: { speaker: 'Ana' } },
    ]);
    for (const perSpeaker of [true, false]) {
      const dom = build(doc, { ...OPTIONS, perSpeaker });
      expectBaseConstraints(dom);
      if (perSpeaker) {
        expect(sentenceSpans(dom, 'Sentence@Ana')).toEqual([
          ['0', '2000'],
          ['4000', '6000'],
        ]);
        expect(sentenceSpans(dom, 'Sentence@Bo')).toEqual([['2000', '4000']]);
      } else {
        expect(sentenceSpans(dom)).toHaveLength(3);
      }
    }
  });

  it('marks a document of sentences with no word, so its empty Word tier reads back as no words', () => {
    const words = twoSentenceDoc();
    expect(withAttr(build(words, OPTIONS), 'PROPERTY', 'NAME', ELAN_NO_WORDS_PROPERTY)).toBeNull();
    expect(readEaf(buildEafDocument(words, OPTIONS, CONTEXT), 'a.eaf').noWords).toBe(false);
    const none = {
      ...words,
      sortedSentences: words.sortedSentences.map((s) =>
        makeSentence({ begin: s.begin, end: s.end, tokens: [] }),
      ),
    };
    expect(
      withAttr(build(none, OPTIONS), 'PROPERTY', 'NAME', ELAN_NO_WORDS_PROPERTY).textContent,
    ).toBe('true');
    expect(readEaf(buildEafDocument(none, OPTIONS, CONTEXT), 'b.eaf').noWords).toBe(true);
  });

  it('reads placeholder times back as no times, and real times as they are', () => {
    const placeholder = readEaf(buildEafDocument(threeSentenceDoc(), OPTIONS, CONTEXT), 'a.eaf');
    const sentences = placeholder.tiers.find((t) => t.id === 'Sentence').annotations;
    expect(sentences.map((a) => [a.beginMs, a.endMs])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
    // Their order in TIME_ORDER is still there.
    expect(sentences.map((a) => a.slotIndex)).toEqual([0, 2, 4]);
    expect(placeholder.placeholderTimes).toBe(true);
    const aligned = readEaf(
      buildEafDocument(
        twoSentenceDoc([makeAlignmentToken('a1', 0, 7, 0.5, 2.0)]),
        OPTIONS,
        CONTEXT,
      ),
      'b.eaf',
    );
    expect(aligned.placeholderTimes).toBe(false);
    expect(
      aligned.tiers.find((t) => t.id === 'Sentence').annotations.map((a) => [a.beginMs, a.endMs]),
    ).toEqual([
      [500, 2000],
      [null, null],
    ]);
  });

  it('gives placeholder times to a document whose only times are unusable', () => {
    const dom = build(
      twoSentenceDoc([
        { id: 'bad', begin: 0, end: 7, metadata: { timeBegin: 2, timeEnd: 1 } },
        { id: 'none', begin: 8, end: 12, metadata: {} },
      ]),
    );
    expect(sentenceSpans(dom)).toEqual([
      ['0', '2000'],
      ['2000', '4000'],
    ]);
  });

  it('emits TIME_ORDER in non-decreasing order', () => {
    const dom = build(
      twoSentenceDoc([
        makeAlignmentToken('a1', 0, 3, 0.5, 1.0),
        makeAlignmentToken('a2', 4, 7, 1.0, 2.0),
        makeAlignmentToken('a3', 8, 12, 3.0, 4.0),
      ]),
    );
    const values = all(dom, 'TIME_SLOT')
      .map((s) => s.getAttribute('TIME_VALUE'))
      .filter((v) => v !== null)
      .map(Number);
    expect(values).toEqual([...values].sort((a, b) => a - b));
  });
});

// The EAF 2.8 spec states two constraints in prose that its schema cannot
// express, so neither xmllint nor a third-party parser catches a violation:
//   - Annotations on the same tier cannot (time-wise) overlap
//   - A mix of alignable and reference annotations on the same tier is not allowed
const expectBaseConstraints = (dom) => {
  for (const tier of all(dom, 'TIER')) {
    const kinds = new Set(
      all(tier, 'ANNOTATION').map((a) =>
        a.getElementsByTagName('ALIGNABLE_ANNOTATION').length ? 'alignable' : 'ref',
      ),
    );
    expect(kinds.size, `tier ${tier.getAttribute('TIER_ID')} mixes annotation kinds`).toBeLessThan(
      2,
    );
    const slot = (id) =>
      Number(withAttr(dom, 'TIME_SLOT', 'TIME_SLOT_ID', id)?.getAttribute('TIME_VALUE'));
    const timed = all(tier, 'ALIGNABLE_ANNOTATION')
      .map((a) => ({
        begin: slot(a.getAttribute('TIME_SLOT_REF1')),
        end: slot(a.getAttribute('TIME_SLOT_REF2')),
      }))
      .filter((x) => Number.isFinite(x.begin) && Number.isFinite(x.end))
      .sort((a, b) => a.begin - b.begin);
    for (let i = 1; i < timed.length; i++) {
      expect(
        timed[i].begin,
        `tier ${tier.getAttribute('TIER_ID')} has time-overlapping annotations`,
      ).toBeGreaterThanOrEqual(timed[i - 1].end);
    }
  }
};

describe("EAF's base constraints", () => {
  // Two people talking over each other. With the tiers not split by speaker
  // their sentences land on the SAME tier, which is where the overlap bites.
  const overlappingSpeech = () =>
    twoSentenceDoc([
      makeAlignmentToken('a1', 0, 7, 1.0, 5.0, 'Ana'),
      makeAlignmentToken('a2', 8, 12, 3.0, 7.0, 'Bo'),
    ]);

  it('holds for an ordinary document', () => {
    expectBaseConstraints(
      build(makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1, 3)] })),
    );
    expectBaseConstraints(build(overlappingSpeech()));
  });

  it('writes an overlapping sentence without times rather than an illegal file', () => {
    const warnings = [];
    const dom = parse(
      buildEafDocument(
        overlappingSpeech(),
        { ...OPTIONS, perSpeaker: false },
        {
          ...CONTEXT,
          onWarning: (m) => warnings.push(m),
        },
      ),
    );
    expectBaseConstraints(dom);
    // Both sentences are still there; only the later one's time is given up.
    expect(valuesOf(tierNamed(dom, 'Sentence'))).toEqual(['uno dos', 'tres']);
    const values = all(dom, 'TIME_SLOT').map((t) => t.getAttribute('TIME_VALUE'));
    expect(values.filter((v) => v !== null)).toEqual(['1000', '5000']);
    expect(english(warnings[0])).toMatch(/overlap in time/);
  });

  it('keeps both alignments when the tiers are split by speaker', () => {
    const warnings = [];
    const dom = parse(
      buildEafDocument(
        overlappingSpeech(),
        { ...OPTIONS, perSpeaker: true },
        {
          ...CONTEXT,
          onWarning: (m) => warnings.push(m),
        },
      ),
    );
    expectBaseConstraints(dom);
    expect(warnings).toEqual([]);
    const slot = (id) => withAttr(dom, 'TIME_SLOT', 'TIME_SLOT_ID', id).getAttribute('TIME_VALUE');
    const ann = (tier) => all(tierNamed(dom, tier), 'ALIGNABLE_ANNOTATION')[0];
    expect(slot(ann('Sentence@Ana').getAttribute('TIME_SLOT_REF1'))).toBe('1000');
    expect(slot(ann('Sentence@Bo').getAttribute('TIME_SLOT_REF1'))).toBe('3000');
  });
});

describe('times that do not follow the text', () => {
  const run = (alignment, perSpeaker = false) => {
    const warnings = [];
    const dom = parse(
      buildEafDocument(
        twoSentenceDoc(alignment),
        { ...OPTIONS, perSpeaker },
        { ...CONTEXT, onWarning: (m) => warnings.push(english(m)) },
      ),
    );
    expectBaseConstraints(dom);
    const slots = all(dom, 'TIME_SLOT')
      .map((s) => s.getAttribute('TIME_VALUE'))
      .filter((v) => v !== null)
      .map(Number);
    expect(slots).toEqual([...slots].sort((a, b) => a - b));
    return { dom, warnings };
  };
  const spans = (dom, tier) => {
    const slot = (id) => withAttr(dom, 'TIME_SLOT', 'TIME_SLOT_ID', id).getAttribute('TIME_VALUE');
    return all(tierNamed(dom, tier), 'ALIGNABLE_ANNOTATION').map((a) => [
      slot(a.getAttribute('TIME_SLOT_REF1')),
      slot(a.getAttribute('TIME_SLOT_REF2')),
    ]);
  };

  it('keeps the time of a sentence that is only earlier than the one before it', () => {
    const { dom, warnings } = run([
      makeAlignmentToken('a1', 0, 7, 5, 6),
      makeAlignmentToken('a2', 8, 12, 1, 2),
    ]);
    expect(warnings).toEqual([]);
    expect(spans(dom, 'Sentence')).toEqual([
      ['5000', '6000'],
      ['1000', '2000'],
    ]);
  });

  it('checks the sentences of a document with one speaker', () => {
    const { dom, warnings } = run(
      [
        makeAlignmentToken('a1', 0, 3, 1, 2, 'Ana'),
        makeAlignmentToken('a2', 4, 7, 5, 6, 'Ana'),
        makeAlignmentToken('a3', 8, 12, 3, 4, 'Ana'),
      ],
      true,
    );
    expect(spans(dom, 'Sentence@Ana')).toEqual([
      ['1000', '6000'],
      [null, null],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^1 sentence overlap/);
  });

  it('puts a sentence with no time after a long one that another speaker interrupts', () => {
    const doc = threeSentenceDoc([
      makeAlignmentToken('a1', 0, 3, 0, 5, 'Ana'),
      makeAlignmentToken('a2', 4, 7, 1, 2, 'Bo'),
    ]);
    const dom = build(doc, { ...OPTIONS, perSpeaker: true });
    expect(all(dom, 'TIME_SLOT').map((s) => s.getAttribute('TIME_VALUE'))).toEqual([
      '0',
      '1000',
      '2000',
      '5000',
      null,
      null,
    ]);
  });

  it.each([false, true])(
    'leaves out a segment overlapping another in its sentence (per speaker: %s)',
    (perSpeaker) => {
      const { dom, warnings } = run(
        [
          makeAlignmentToken('a1', 0, 3, 0, 3, 'Ana'),
          makeAlignmentToken('a2', 4, 7, 1, 4, 'Bo'),
          makeAlignmentToken('a3', 8, 12, 5, 6, 'Ana'),
        ],
        perSpeaker,
      );
      const segments = all(dom, 'TIER')
        .map((t) => t.getAttribute('TIER_ID'))
        .filter((id) => id.startsWith('Segment'));
      expect(segments.flatMap((id) => spans(dom, id)).sort()).toEqual([
        ['0', '3000'],
        ['5000', '6000'],
      ]);
      expect(warnings).toEqual([
        '1 segment overlapping another inside one sentence was left out of the Segment tier.',
      ]);
    },
  );
});

describe('referential integrity', () => {
  const doc = twoSentenceDoc([
    makeAlignmentToken('a1', 0, 3, 0.5, 1.0),
    makeAlignmentToken('a2', 4, 7, 1.0, 2.0),
    makeAlignmentToken('a3', 8, 12, 3.0, 4.0),
  ]);

  it('mints unique NCName annotation ids and resolves every reference', () => {
    const dom = build(doc);
    const ids = annotationIds(dom);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z_][\w.-]*$/);

    const known = new Set(ids);
    for (const ref of all(dom, 'REF_ANNOTATION')) {
      expect(known.has(ref.getAttribute('ANNOTATION_REF'))).toBe(true);
      const prev = ref.getAttribute('PREVIOUS_ANNOTATION');
      if (prev) expect(known.has(prev)).toBe(true);
    }
    const slots = new Set(all(dom, 'TIME_SLOT').map((s) => s.getAttribute('TIME_SLOT_ID')));
    for (const ann of all(dom, 'ALIGNABLE_ANNOTATION')) {
      expect(slots.has(ann.getAttribute('TIME_SLOT_REF1'))).toBe(true);
      expect(slots.has(ann.getAttribute('TIME_SLOT_REF2'))).toBe(true);
    }
  });

  it('keeps TIER_IDs unique when a field collides with a structural tier', () => {
    // A sentence field literally named "Word" keeps that name, because the name
    // is the project's own field key and comes back as one. The structural Word
    // tier takes the suffix instead.
    const collide = twoSentenceDoc();
    collide.sortedSentences[0].annotations = { Word: { value: 'clash' } };
    const dom = build(collide, { ...OPTIONS, wordFields: [], sentFields: ['Word'] });
    const ids = all(dom, 'TIER').map((t) => t.getAttribute('TIER_ID'));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('Word');
    expect(ids).toContain('Word-2');
    expect(valuesOf(tierNamed(dom, 'Word'))).toEqual(['clash']);
    expect(tierNamed(dom, 'Word').getAttribute('PARENT_REF')).toBe('Sentence');
    // Every PARENT_REF names a tier that exists.
    const known = new Set(ids);
    for (const t of all(dom, 'TIER').filter((x) => x.getAttribute('PARENT_REF'))) {
      expect(known.has(t.getAttribute('PARENT_REF'))).toBe(true);
    }
  });

  it('references a linguistic type that is declared', () => {
    const dom = build(doc);
    const declared = new Set(
      all(dom, 'LINGUISTIC_TYPE').map((t) => t.getAttribute('LINGUISTIC_TYPE_ID')),
    );
    for (const t of all(dom, 'TIER')) {
      expect(declared.has(t.getAttribute('LINGUISTIC_TYPE_REF'))).toBe(true);
    }
  });
});

describe('tier name collisions', () => {
  // TIER_ID carries an xsd:key, so a field named after a structural tier has to
  // be resolved somehow. The user's field name is the project's own schema and
  // survives a round trip as a key; ours is a label. So ours yields.
  const collidingDoc = () => {
    const doc = makeFixtureDoc({});
    for (const s of doc.sortedSentences) {
      for (const w of s.tokens) {
        if (w.annotations?.POS) w.annotations = { Word: w.annotations.POS };
        for (const m of w.morphemes || []) {
          if (m.annotations?.Gloss) m.annotations = { Morph: m.annotations.Gloss };
        }
      }
    }
    return doc;
  };

  it('keeps the field name and renames the structural tier', () => {
    const dom = build(collidingDoc(), {
      ...OPTIONS,
      orthographies: [],
      wordFields: ['Word'],
      morphFields: ['Morph'],
      sentFields: [],
      perSpeaker: false,
    });
    // The user's fields keep the names the project knows them by.
    expect(valuesOf(tierNamed(dom, 'Word'))).toEqual(['NOUN', 'VERB']);
    expect(valuesOf(tierNamed(dom, 'Morph'))).toEqual(['dog', 'PL']);
    // The structural tiers took the suffix instead, and still carry the forms.
    expect(valuesOf(tierNamed(dom, 'Word-2'))).toEqual(['perros', 'corren']);
    expect(valuesOf(tierNamed(dom, 'Morph-2'))).toEqual(['perro', '=s']);
    // Every TIER_ID is still unique, which is what the xsd:key requires.
    const ids = all(dom, 'TIER').map((t) => t.getAttribute('TIER_ID'));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('fields that share a name across scopes', () => {
  // A FLEx import makes Gloss and POS on words AND on morphemes. Tier ids are
  // unique per file, so the second tier of a name is named for its scope, and
  // the HEADER says which field each such tier is.
  const sharedDoc = () => {
    const doc = makeFixtureDoc({});
    for (const s of doc.sortedSentences) {
      for (const w of s.tokens) {
        w.annotations = { ...w.annotations, Gloss: { value: `${w.content}-g` } };
      }
    }
    return doc;
  };
  const SHARED = {
    ...OPTIONS,
    orthographies: [],
    wordFields: ['POS', 'Gloss'],
    morphFields: ['Gloss'],
    sentFields: ['Translation'],
  };
  const fieldNamesOf = (dom) => {
    const prop = withAttr(dom, 'PROPERTY', 'NAME', ELAN_FIELD_NAMES_PROPERTY);
    return prop ? JSON.parse(prop.textContent) : null;
  };

  it('names the tier after the field and its scope, never with a number', () => {
    const dom = build(sharedDoc(), SHARED);
    const ids = all(dom, 'TIER').map((t) => t.getAttribute('TIER_ID'));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => /-\d+$/.test(id))).toBe(false);
    expect(valuesOf(tierNamed(dom, 'Gloss'))).toEqual(['perros-g', 'corren-g']);
    expect(valuesOf(tierNamed(dom, 'Gloss (morpheme)'))).toEqual(['dog', 'PL']);
    expect(tierNamed(dom, 'Gloss (morpheme)').getAttribute('PARENT_REF')).toBe('Morph');
    expect(fieldNamesOf(dom)).toEqual({ 'Gloss (morpheme)': 'Gloss' });
  });

  it('keeps a language tag at the end of the name', () => {
    const doc = makeFixtureDoc({});
    for (const s of doc.sortedSentences) {
      for (const w of s.tokens) {
        w.annotations = { 'Gloss (en)': { value: 'w' } };
        for (const m of w.morphemes) m.annotations = { 'Gloss (en)': { value: 'm' } };
      }
    }
    const dom = build(doc, { ...SHARED, wordFields: ['Gloss (en)'], morphFields: ['Gloss (en)'] });
    expect(valuesOf(tierNamed(dom, 'Gloss (en)'))).toEqual(['w', 'w']);
    expect(valuesOf(tierNamed(dom, 'Gloss (en) (morpheme)'))).toEqual(['m', 'm']);
    expect(fieldNamesOf(dom)).toEqual({ 'Gloss (en) (morpheme)': 'Gloss (en)' });
  });

  it('stays unique when a field is already called by the scoped name', () => {
    const doc = sharedDoc();
    for (const s of doc.sortedSentences) {
      for (const w of s.tokens) w.annotations['Gloss (morpheme)'] = { value: 'taken' };
    }
    const dom = build(doc, { ...SHARED, wordFields: ['Gloss', 'Gloss (morpheme)'] });
    const ids = all(dom, 'TIER').map((t) => t.getAttribute('TIER_ID'));
    expect(new Set(ids).size).toBe(ids.length);
    expect(valuesOf(tierNamed(dom, 'Gloss (morpheme)'))).toEqual(['taken', 'taken']);
    const renamed = Object.entries(fieldNamesOf(dom));
    expect(renamed).toHaveLength(1);
    const [tierId, field] = renamed[0];
    expect(field).toBe('Gloss');
    expect(valuesOf(tierNamed(dom, tierId))).toEqual(['dog', 'PL']);
  });

  it('suffixes the speaker after the scoped name, and the import reads it back', () => {
    const doc = sharedDoc();
    doc.alignmentTokens = [makeAlignmentToken('a1', 0, 14, 0.5, 2, 'Ana')];
    const xml = buildEafDocument(doc, { ...SHARED, perSpeaker: true }, CONTEXT);
    const dom = parse(xml);
    expect(valuesOf(tierNamed(dom, 'Gloss (morpheme)@Ana'))).toEqual(['dog', 'PL']);
    expect(fieldNamesOf(dom)).toEqual({ 'Gloss (morpheme)': 'Gloss' });
    expect(fieldsBack(xml).get('Gloss (morpheme)@Ana')).toBe('Gloss');
  });

  it('keeps a field name with "@" whole in a document with no speaker', () => {
    const doc = makeFixtureDoc({});
    for (const s of doc.sortedSentences) {
      for (const w of s.tokens) {
        w.annotations = { ...w.annotations, Gloss: { value: 'g' }, 'Gloss@en': { value: 'e' } };
        for (const m of w.morphemes) m.annotations = { 'Gloss@en': { value: 'm' } };
      }
    }
    const opts = {
      ...SHARED,
      perSpeaker: false,
      wordFields: ['Gloss', 'Gloss@en'],
      morphFields: ['Gloss@en'],
    };
    const xml = buildEafDocument(doc, opts, CONTEXT);
    const dom = parse(xml);
    expect(tierNamed(dom, 'Gloss@en').getAttribute('PARTICIPANT')).toBeNull();
    const byId = fieldsBack(xml);
    expect(byId.get('Gloss@en')).toBe('Gloss@en');
    expect(byId.get('Gloss@en (morpheme)')).toBe('Gloss@en');
    expect(byId.get('Gloss')).toBe('Gloss');
  });

  it('keeps a field name with "@" whole under a speaker', () => {
    const doc = makeFixtureDoc({});
    for (const s of doc.sortedSentences) {
      for (const w of s.tokens) w.annotations = { 'Gloss@en': { value: 'e' } };
    }
    doc.alignmentTokens = [makeAlignmentToken('a1', 0, 14, 0.5, 2, 'Ana')];
    const opts = { ...SHARED, perSpeaker: true, wordFields: ['Gloss@en'], morphFields: [] };
    const xml = buildEafDocument(doc, opts, CONTEXT);
    expect(fieldsBack(xml).get('Gloss@en@Ana')).toBe('Gloss@en');
  });

  it('writes no field-name record when every tier is named for its field', () => {
    expect(fieldNamesOf(build(makeFixtureDoc({}), OPTIONS))).toBeNull();
  });
});

describe('speakers', () => {
  const speakerDoc = () =>
    twoSentenceDoc([
      makeAlignmentToken('a1', 0, 7, 0.5, 2.0, 'Ana'),
      makeAlignmentToken('a2', 8, 12, 3.0, 4.0, 'Bo'),
    ]);

  it('splits one tier set per speaker, suffixed and tagged with PARTICIPANT', () => {
    const dom = build(speakerDoc());
    expect(tierNamed(dom, 'Sentence@Ana').getAttribute('PARTICIPANT')).toBe('Ana');
    expect(tierNamed(dom, 'Sentence@Bo').getAttribute('PARTICIPANT')).toBe('Bo');
    expect(valuesOf(tierNamed(dom, 'Sentence@Ana'))).toEqual(['uno dos']);
    expect(valuesOf(tierNamed(dom, 'Sentence@Bo'))).toEqual(['tres']);
    expect(tierNamed(dom, 'Word@Ana').getAttribute('PARENT_REF')).toBe('Sentence@Ana');
    expect(valuesOf(tierNamed(dom, 'Word@Bo'))).toEqual(['tres']);
    // Linguistic types are shared across speakers, not duplicated.
    expect(all(dom, 'LINGUISTIC_TYPE')).toHaveLength(5);
  });

  it('keeps one tier set when the split is switched off', () => {
    const dom = build(speakerDoc(), { ...OPTIONS, perSpeaker: false });
    expect(tierNamed(dom, 'Sentence@Ana')).toBeNull();
    expect(valuesOf(tierNamed(dom, 'Sentence'))).toEqual(['uno dos', 'tres']);
  });

  it('takes the speaker from the segments inside a sentence, not only a covering one', () => {
    // Sentence 1 holds TWO segments by Ana. The covering-token
    // rule finds nothing here, but the speaker is unambiguous.
    const dom = build(
      twoSentenceDoc([
        makeAlignmentToken('a1', 0, 3, 0.5, 1.0, 'Ana'),
        makeAlignmentToken('a2', 4, 7, 1.0, 2.0, 'Ana'),
        makeAlignmentToken('a3', 8, 12, 3.0, 4.0, 'Bo'),
      ]),
    );
    expect(valuesOf(tierNamed(dom, 'Sentence@Ana'))).toEqual(['uno dos']);
    expect(valuesOf(tierNamed(dom, 'Sentence@Bo'))).toEqual(['tres']);
    expect(tierNamed(dom, 'Sentence')).toBeNull();
  });

  it('files a sentence under no speaker when its segments disagree', () => {
    const dom = build(
      twoSentenceDoc([
        makeAlignmentToken('a1', 0, 3, 0.5, 1.0, 'Ana'),
        makeAlignmentToken('a2', 4, 7, 1.0, 2.0, 'Bo'),
        makeAlignmentToken('a3', 8, 12, 3.0, 4.0, 'Bo'),
      ]),
    );
    expect(valuesOf(tierNamed(dom, 'Sentence'))).toEqual(['uno dos']);
    expect(valuesOf(tierNamed(dom, 'Sentence@Bo'))).toEqual(['tres']);
  });

  it('keeps one tier set when no segment names a speaker', () => {
    const dom = build(twoSentenceDoc([makeAlignmentToken('a1', 0, 7, 0.5, 2.0)]));
    expect(tierNamed(dom, 'Sentence')).not.toBeNull();
    expect(tierNamed(dom, 'Sentence').getAttribute('PARTICIPANT')).toBeNull();
  });
});

describe('media', () => {
  it('omits the descriptor when the document has no media', () => {
    expect(one(build(makeFixtureDoc()), 'MEDIA_DESCRIPTOR')).toBeNull();
  });

  it('uses the caller-computed relative href and its mime type', () => {
    const dom = build(makeFixtureDoc({ mediaUrl: '/api/v1/documents/d1/media' }), OPTIONS, {
      ...CONTEXT,
      mediaHref: '../media/Test Doc.wav',
      mediaType: 'audio/vnd.wave',
    });
    const media = one(dom, 'MEDIA_DESCRIPTOR');
    expect(media.getAttribute('RELATIVE_MEDIA_URL')).toBe('../media/Test Doc.wav');
    expect(media.getAttribute('MEDIA_URL')).toBe('Test Doc.wav');
    expect(media.getAttribute('MIME_TYPE')).toBe('audio/vnd.wave');
  });

  it('falls back to a name from the document when there is no href', () => {
    const dom = build(makeFixtureDoc({ mediaUrl: '/api/v1/documents/d1/media' }));
    const media = one(dom, 'MEDIA_DESCRIPTOR');
    // The endpoint path carries no filename, so the document name stands in.
    expect(media.getAttribute('MEDIA_URL')).toBe('Test & Doc');
    expect(media.getAttribute('MIME_TYPE')).toBe('audio/x-wav');
  });

  it('guesses a mime type from the extension when none was served', () => {
    const dom = build(makeFixtureDoc({ mediaUrl: '/media/rec.mp4' }), OPTIONS, CONTEXT);
    expect(one(dom, 'MEDIA_DESCRIPTOR').getAttribute('MIME_TYPE')).toBe('video/mp4');
  });
});

describe('helpers', () => {
  it('containedAlignments takes only tokens wholly inside, in text order', () => {
    const sentence = { begin: 5, end: 15 };
    const tokens = [
      makeAlignmentToken('inside2', 10, 15, 2, 3),
      makeAlignmentToken('inside1', 5, 9, 1, 2),
      makeAlignmentToken('straddle', 3, 8, 0, 1),
      makeAlignmentToken('outside', 16, 20, 4, 5),
    ];
    expect(containedAlignments(sentence, tokens).map((t) => t.id)).toEqual(['inside1', 'inside2']);
  });

  it('containedIn gives each sentence what containedAlignments gives it', () => {
    const tokens = [
      makeAlignmentToken('b', 5, 9, 1, 2),
      makeAlignmentToken('late', 14, 15, 3, 4),
      makeAlignmentToken('a', 5, 5, 0, 1),
      makeAlignmentToken('straddle', 3, 8, 0, 1),
      makeAlignmentToken('wide', 5, 16, 0, 1),
      makeAlignmentToken('at end', 15, 15, 4, 5),
      makeAlignmentToken('outside', 16, 20, 4, 5),
    ];
    const inside = containedIn(tokens);
    for (const sentence of [
      { begin: 5, end: 15 },
      { begin: 0, end: 5 },
      { begin: 15, end: 20 },
      { begin: 0, end: 30 },
      { begin: 21, end: 30 },
    ]) {
      expect(inside(sentence)).toEqual(containedAlignments(sentence, tokens));
    }
    expect(inside({ begin: 5, end: 15 }).map((t) => t.id)).toEqual(['b', 'a', 'late', 'at end']);
  });

  it('times a document of 30,000 aligned sentences', () => {
    const text = buildEafDocument(
      makeLongAlignedDoc(30000),
      { ...OPTIONS, perSpeaker: true },
      CONTEXT,
    );
    expect(text.match(/<ALIGNABLE_ANNOTATION /g)).toHaveLength(30000);
    expect(text).toContain('TIME_VALUE="29999500"');
  });

  it('sentenceSpeaker falls back to a covering token when nothing is inside', () => {
    const sentence = { begin: 4, end: 7 };
    expect(sentenceSpeaker(sentence, [makeAlignmentToken('a', 0, 12, 1, 2, 'Ana')])).toBe('Ana');
    expect(sentenceSpeaker(sentence, [])).toBeNull();
    // A blank speaker on the one contained token is not a speaker.
    expect(sentenceSpeaker(sentence, [makeAlignmentToken('a', 4, 7, 1, 2, '  ')])).toBeNull();
  });

  it('sentenceTiming is null without a contained token', () => {
    expect(sentenceTiming({ begin: 0, end: 5 }, [])).toBeNull();
    expect(sentenceTiming({ begin: 0, end: 5 }, [makeAlignmentToken('a', 0, 9, 1, 2)])).toBeNull();
  });

  it('elanLossSummary names the tiers kept and dropped', () => {
    const layers = {
      orthographies: ['Translit'],
      wordFields: ['POS'],
      morphFields: ['Gloss'],
      sentFields: ['Translation', 'Note'],
      hasMorphemes: true,
    };
    const summary = elanLossSummary(layers, { ...OPTIONS, sentFields: ['Translation'] });
    expect(summary.tiers).toContain('Gloss (morpheme field)');
    expect(summary.dropped).toEqual(['Note (sentence field)']);
    expect(summary.morphemesDropped).toBe(false);

    const off = elanLossSummary(layers, { ...OPTIONS, segmentMorphemes: false });
    expect(off.dropped).toContain('Gloss (morpheme field)');
    expect(off.morphemesDropped).toBe(true);
  });

  it('defaultElanOptions selects everything discovered', () => {
    const options = defaultElanOptions({
      orthographies: ['IPA'],
      wordFields: ['POS'],
      morphFields: ['Gloss'],
      sentFields: ['Translation'],
      hasMorphemes: true,
      morphemesShown: true,
    });
    expect(options).toMatchObject({
      orthographies: ['IPA'],
      sentFields: ['Translation'],
      segmentMorphemes: true,
      perSpeaker: true,
    });
  });
});

describe('degenerate input', () => {
  it('serializes a document with no sentences', () => {
    const dom = build({
      document: { id: 'e', name: 'Empty', mediaUrl: null, metadata: {} },
      body: '',
      sortedSentences: [],
      alignmentTokens: [],
    });
    // The tier structure is there, holding nothing: a document with no
    // sentences is still one document of a corpus an import reads as a batch.
    expect(all(dom, 'ANNOTATION')).toHaveLength(0);
    expect(all(dom, 'TIME_SLOT')).toHaveLength(0);
    expect(tierNamed(dom, 'Sentence')).toBeTruthy();
    expect(tierNamed(dom, 'Word')).toBeTruthy();
    expect(all(dom, 'LINGUISTIC_TYPE')).toHaveLength(5);
  });

  it('tolerates a bare document object', () => {
    const dom = build({}, {}, CONTEXT);
    expect(dom.documentElement.tagName).toBe('ANNOTATION_DOCUMENT');
  });
});

describe('a long document', () => {
  // A tier's lines are five per annotation, so 40,000 words make a Word tier
  // longer than a spread's argument limit (about 120,000 in V8).
  it('writes a Word tier of 40,000 words', () => {
    const n = 40000;
    const tokens = Array.from({ length: n }, (_, i) => ({
      id: `t${i}`,
      begin: i * 3,
      end: i * 3 + 2,
      content: 'ka',
      metadata: {},
      orthographies: {},
      annotations: {},
      vocabItem: null,
      morphemes: [],
    }));
    const doc = {
      document: { id: 'd3', name: 'Long', mediaUrl: null, metadata: {} },
      body: 'ka '.repeat(n).trimEnd(),
      sortedSentences: [makeSentence({ begin: 0, end: n * 3 - 1, tokens })],
      alignmentTokens: [],
    };
    const xml = buildEafDocument(doc, { segmentMorphemes: false }, CONTEXT);
    expect(xml.match(/<REF_ANNOTATION /g)).toHaveLength(n);
  });
});

describe('a speaker whose name holds "@"', () => {
  const xmlOf = (...speakers) =>
    buildEafDocument(
      twoSentenceDoc([
        makeAlignmentToken('a1', 0, 7, 0.5, 2.0, speakers[0]),
        makeAlignmentToken('a2', 8, 12, 3.0, 4.0, speakers[1]),
      ]),
      OPTIONS,
      CONTEXT,
    );

  it('is written with brackets, and reads back as one tier set with one speaker', () => {
    const { tiers } = readEaf(xmlOf('ana@radio', 'Bo'), 'x.eaf');
    const names = tiers.map(tierName);
    expect(new Set(names.map((n) => n.speaker))).toEqual(new Set(['ana [radio]', 'Bo']));
    const rowsOf = (speaker) => names.filter((n) => n.speaker === speaker).map((n) => n.name);
    expect(rowsOf('ana [radio]')).toEqual(rowsOf('Bo'));
    expect(tiers.find((t) => t.id === 'Sentence@ana [radio]').participant).toBe('ana@radio');
  });

  it('keeps every tier name apart from that of a speaker named with brackets', () => {
    const { tiers } = readEaf(xmlOf('ana@radio', 'ana [radio]'), 'x.eaf');
    expect(new Set(tiers.map((t) => t.id)).size).toBe(tiers.length);
  });
});
