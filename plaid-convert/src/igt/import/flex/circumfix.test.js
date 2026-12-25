// A circumfix in a FieldWorks project: one entry "ge-...-t", two morphs that
// link to it. Joined in Plaid when a word has exactly the entry's pieces.
import { describe, expect, it } from 'vitest';
import { backup, entry, planned, ref, uni } from '../../../../test/flexBackup.js';
import { buildFlextextDocument } from '../../export/flextext.js';
import { FLEXTEXT_OPTIONS, makeSentence } from '../../export/testFixtures.js';
import { formatMessage } from '../../../messages.js';
import { buildFlexDocuments } from './choices.js';
import { parseFlextextFiles } from './flextextParser.js';

const gloss = (text) => `<Gloss>${uni({ en: text })}</Gloss>`;
const form = (text) => `<Form><AStr ws="qaa"><Run ws="qaa">${text}</Run></AStr></Form>`;
const bundle = (text, sense) => `${form(text)}<Sense>${ref(sense)}</Sense>`;
const RTS = [
  entry(
    'ge',
    { qaa: 'ge- ... -t' },
    { g1: gloss('PTCP'), g2: gloss('COLL') },
    { type: 'circumfix' },
  ),
  entry('sag', { qaa: 'sag' }, { say1: gloss('say') }, { type: 'stem' }),
  entry('pre', { qaa: 'ge-' }, { pre1: gloss('PFX') }, { type: 'prefix' }),
];
const GE = bundle('ge-', 'g1');
const T = bundle('-t', 'g1');
const SAG = bundle('sag', 'say1');
const read = (...bundles) => planned(backup({ rts: RTS, words: [{ form: 'gesagt', bundles }] }));

describe('a circumfix in a backup', () => {
  it('is one entry with "_" between its pieces, FieldWorks’ spelling kept', () => {
    const { items } = read(GE, SAG, T);
    const { form: headword, metadata } = items.find((i) => i.form === 'ge_t');
    expect([headword, metadata.lexemeForm, metadata.morphType]).toEqual([
      'ge_t',
      'ge- ... -t',
      'circumfix',
    ]);
  });

  it('is one morpheme where a word has both its pieces', () => {
    const { morphemes, values, linked, items } = read(GE, SAG, T);
    expect(morphemes).toEqual([{ form: 'ge_t', pieceGaps: [1] }, { form: 'sag' }]);
    expect(values('Morpheme', 'Gloss')).toEqual(['PTCP', 'say']);
    expect(linked.map((id) => items.find((i) => i.id === id).metadata.flexSense)).toEqual([
      'g1',
      'say1',
    ]);
  });

  it('has a gap of 0 where nothing is between them', () => {
    expect(read(GE, T).morphemes).toEqual([{ form: 'ge_t', pieceGaps: [0] }]);
  });

  it('keeps the first piece’s sense where the two name different ones', () => {
    expect(read(GE, SAG, bundle('-t', 'g2')).values('Morpheme', 'Gloss')).toEqual(['PTCP', 'say']);
  });

  it('says in the document’s warnings that the other piece’s sense is left out', () => {
    const warningsOf = (...words) =>
      buildFlexDocuments(
        'fwbackup',
        backup({ rts: RTS, words: words.map((bundles) => ({ form: 'gesagt', bundles })) }),
      ).documents[0].warnings.map((w) => formatMessage(w));
    const other = [GE, SAG, bundle('-t', 'g2')];
    expect(warningsOf(other)).toEqual([
      '1 circumfix has pieces that differ in sense, gloss or category. The first piece’s are imported and the others’ left out: gesagt',
    ]);
    expect(warningsOf(other, [GE, SAG, T], other)).toEqual([
      '2 circumfixes have pieces that differ in sense, gloss or category. The first piece’s are imported and the others’ left out: gesagt',
    ]);
    // Nothing is left out where the pieces agree, or are not joined.
    expect(warningsOf([GE, SAG, T], [GE, bundle('-t', 'g2'), T])).toEqual([]);
  });

  it('stays separate at any other count', () => {
    const separate = (forms) => forms.map((f) => ({ form: f }));
    expect(read(GE, SAG).morphemes).toEqual(separate(['ge', 'sag']));
    expect(read(GE, SAG, T, T).morphemes).toEqual(separate(['ge', 'sag', 't', 't']));
    expect(read(GE, GE, SAG, T, T).morphemes).toEqual(separate(['ge', 'ge', 'sag', 't', 't']));
  });

  it('stays separate where a piece holds a "_" of its own, or names another entry', () => {
    expect(read(bundle('g_e-', 'g1'), SAG, T).morphemes).toHaveLength(3);
    expect(read(bundle('ge-', 'pre1'), SAG, T).morphemes).toHaveLength(3);
  });

  it('leaves an entry of another type as it is, whatever its form holds', () => {
    const rts = [entry('x', { qaa: 'ne ... pas' }, { x1: gloss('NEG') }, { type: 'phrase' })];
    const { items, morphemes } = planned(
      backup({
        rts,
        words: [{ form: 'nepas', bundles: [bundle('ne', 'x1'), bundle('pas', 'x1')] }],
      }),
    );
    expect(items[0].form).toBe('ne ... pas');
    expect(morphemes).toHaveLength(2);
  });
});

describe('a circumfix in a .flextext', () => {
  const morphemesOf = (morphemes, options = FLEXTEXT_OPTIONS) => {
    const token = {
      id: 'w',
      begin: 0,
      end: 6,
      content: 'gesagt',
      metadata: {},
      annotations: {},
      orthographies: {},
      morphemes,
    };
    const doc = {
      document: { id: 'd', name: 'D', mediaUrl: null, metadata: {} },
      body: 'gesagt',
      sortedSentences: [makeSentence({ begin: 0, end: 6, tokens: [token] })],
      alignmentTokens: [],
    };
    const xml = buildFlextextDocument([doc], options);
    const build = buildFlexDocuments('flextext', parseFlextextFiles([{ name: 'a.flextext', xml }]));
    return build.documents[0].words[0].morphemes.map((m) => [
      Object.values(m.forms)[0],
      m.pieceGaps ?? null,
      m.morphType,
      m.gloss?.en ?? null,
    ]);
  };
  const morpheme = (form, glossed, { gaps, type = null, entry: item = null } = {}) => ({
    content: form,
    metadata: { form, ...(gaps && { pieceGaps: gaps }) },
    morphType: type,
    annotations: { Gloss: { value: glossed } },
    vocabItem: item,
  });
  const item = { id: 'e', form: 'ge_t', metadata: { morphType: 'circumfix' } };
  const linked = morpheme('ge_t', 'PTCP', { gaps: [1], type: 'circumfix', entry: item });

  it('comes back from our own export the morpheme it was', () => {
    expect(morphemesOf([linked, morpheme('sag', 'say')])).toEqual([
      ['ge_t', [1], 'circumfix', 'PTCP'],
      ['sag', null, null, 'say'],
    ]);
  });

  it('comes back so in three pieces around two others', () => {
    const three = { id: 'k', form: 'k_t_b', metadata: { morphType: 'circumfix' } };
    expect(
      morphemesOf([
        morpheme('k_t_b', 'write', { gaps: [1, 1], type: 'circumfix', entry: three }),
        morpheme('a', 'X'),
        morpheme('i', 'Y'),
      ]).map((m) => m.slice(0, 2)),
    ).toEqual([
      ['k_t_b', [1, 1]],
      ['a', null],
      ['i', null],
    ]);
  });

  it('comes back as separate morphemes without the entry’s form', () => {
    const forms = (options, ...ms) => morphemesOf(ms, options).map(([f]) => f);
    const loose = morpheme('ge_t', 'PTCP', { gaps: [1] });
    expect(forms(FLEXTEXT_OPTIONS, loose, morpheme('sag', 'say'))).toEqual(['ge', 'sag', 't']);
    expect(
      forms({ ...FLEXTEXT_OPTIONS, citationForms: false }, linked, morpheme('sag', 'say')),
    ).toEqual(['ge', 'sag', 't']);
  });
});
