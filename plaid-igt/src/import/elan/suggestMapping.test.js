import { describe, expect, it } from 'vitest';
import { adoptBatch, emptySession } from './session';
import { readEaf } from './readEaf';
import { ROLES } from './schema';
import { ROLE_CHOICES } from './roleChoices';
import {
  mappingRequest,
  readSuggestion,
  SAMPLE_CHARS,
  SAMPLE_SIZE,
  WHY_CHARS,
} from './suggestMapping';

// What Suggest a mapping gives the assistant, and how its answer is held to
// the tier table's own choices.

const values = Array.from({ length: 8 }, (_, i) => (i === 1 ? ' ' : `v${i}`));
const long = 'x'.repeat(SAMPLE_CHARS + 10);
const EAF = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${values
  .map(
    (_, i) =>
      `<TIME_SLOT TIME_SLOT_ID="s${i}a" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="s${i}b" TIME_VALUE="${i * 1000 + 900}"/>`,
  )
  .join('')}</TIME_ORDER>
<TIER TIER_ID="tx@Ana" PARTICIPANT="Ana" ANNOTATOR="Bea" LINGUISTIC_TYPE_REF="utt">${values
  .map(
    (v, i) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${i}" TIME_SLOT_REF1="s${i}a" TIME_SLOT_REF2="s${i}b"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
  )
  .join('')}</TIER>
<TIER TIER_ID="ft@Ana" PARTICIPANT="Ana" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx@Ana"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="f0" ANNOTATION_REF="a0"><ANNOTATION_VALUE>${long}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

const session = () => adoptBatch(emptySession(), [readEaf(EAF, 'a.eaf')]);
const FIELDS = { Sentence: ['Translation'], Word: ['Gloss'], Morpheme: [] };

describe('mappingRequest', () => {
  it('gives each row its name, type, parent, people, count and first values', () => {
    const s = session();
    const { data, ids } = mappingRequest({
      files: s.files,
      nodes: s.comparison.nodes,
      fields: FIELDS,
    });
    expect([...ids.keys()]).toEqual(['t1', 't2']);
    expect(ids.get('t1')).toBe(s.comparison.nodes[0].key);
    expect(data.tiers).toEqual([
      {
        id: 't1',
        name: 'tx',
        type: 'utt',
        constraint: null,
        parent: null,
        participants: ['Ana'],
        annotators: ['Bea'],
        annotations: 8,
        // The first SAMPLE_SIZE that hold any text.
        sample: ['v0', 'v2', 'v3', 'v4', 'v5'],
      },
      {
        id: 't2',
        name: 'ft',
        type: 'free',
        constraint: 'Symbolic_Association',
        parent: 't1',
        participants: ['Ana'],
        annotators: [],
        annotations: 1,
        sample: [`${'x'.repeat(SAMPLE_CHARS)}…`],
      },
    ]);
    expect(data.tiers[0].sample).toHaveLength(SAMPLE_SIZE);
    expect(data.fields).toEqual(FIELDS);
  });

  it('offers exactly the table’s choices, and only the table’s rows', () => {
    const s = session();
    const { data, schema } = mappingRequest({ files: s.files, nodes: s.comparison.nodes });
    expect(data.roles.map((r) => r.value)).toEqual(ROLE_CHOICES.map(([value]) => value));
    expect(data.roles[0]).toEqual({ value: ROLES.OFF, label: 'Don’t import' });
    const row = schema.properties.rows.items.properties;
    expect(row.tier.enum).toEqual(['t1', 't2']);
    expect(row.role.enum).toEqual(ROLE_CHOICES.map(([value]) => value));
    expect(schema.required).toEqual(['rows', 'why']);
    // No project: no field to name.
    expect(data.fields).toEqual({ Sentence: [], Word: [], Morpheme: [] });
  });
});

describe('readSuggestion', () => {
  const ids = new Map([
    ['t1', 'K1'],
    ['t2', 'K2'],
    ['t3', 'K3'],
  ]);

  it('keeps the rows the table offers, the first for each tier, and the project’s fields', () => {
    const got = readSuggestion(
      {
        rows: [
          { tier: 't1', role: 'utterance', field: 'Translation' },
          { tier: 't2', role: 'sentenceField', field: 'Translation' },
          { tier: 't3', role: 'wordField', field: 'Translation' },
          { tier: 't2', role: 'off' },
          { tier: 't4', role: 'word' },
          { tier: 't1', role: 'speaker' },
          'row',
          { role: 'off' },
        ],
        why: '  ft is the translation.  ',
      },
      { ids, fields: FIELDS },
    );
    expect(got).toEqual({
      roles: { K1: 'utterance', K2: 'sentenceField', K3: 'wordField' },
      // A field only where the role has a scope and the project has it there.
      names: { K2: 'Translation' },
      why: 'ft is the translation.',
    });
  });

  it('is no answer when no row is left or the answer has no rows', () => {
    expect(readSuggestion({ rows: [{ tier: 't9', role: 'off' }], why: 'x' }, { ids })).toBe(null);
    expect(readSuggestion({ rows: 'all', why: 'x' }, { ids })).toBe(null);
    expect(readSuggestion(null, { ids })).toBe(null);
  });

  it('cuts a long reason and reads a missing one as none', () => {
    const got = readSuggestion(
      { rows: [{ tier: 't1', role: 'off' }], why: 'y'.repeat(WHY_CHARS + 5) },
      { ids },
    );
    expect(got.why).toBe(`${'y'.repeat(WHY_CHARS)}…`);
    expect(readSuggestion({ rows: [{ tier: 't1', role: 'off' }] }, { ids }).why).toBe('');
  });
});
