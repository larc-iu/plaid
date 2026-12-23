import { afterEach, describe, expect, it } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { PIECE_GAPS_KEY } from '@ui/domain/pieces.js';
import { interlinearFields } from '@/domain/interlinearFields.js';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import { extractAnalysis } from '@/domain/analysisMemory.js';
import { sentenceChanges } from '@/domain/historyChanges.js';
import { withMorphemeHits } from '@/components/vocabularies/vocabConcordance.js';
import { AnalysisCard } from '@/components/projects/bulk/AnalysisCard.jsx';
import {
  analysisLabel,
  buildChange,
  buildReplacer,
  collectFieldRows,
  collectRespellRows,
} from '@/components/projects/bulk/bulkPlan.js';
import { readingOf } from '@/components/projects/notes/noteLinks.js';
import { InterlinearSentence } from './InterlinearSentence.jsx';

// Everything outside the Analyze grid that prints a word's morphemes prints
// one in several pieces as it is said: ge-sag-t, PTCP-say-PTCP.

let view;
afterEach(() => view?.unmount());

const RAW = (over = {}) => {
  const raw = buildRawDoc({
    body: 'gesagt',
    words: [{ id: 'w-1', begin: 0, end: 6 }],
    morphemes: [
      {
        id: 'm-1',
        text: 'text-1',
        begin: 0,
        end: 6,
        precedence: 1,
        metadata: { form: 'ge_t', [PIECE_GAPS_KEY]: [1] },
      },
      { id: 'm-2', text: 'text-1', begin: 0, end: 6, precedence: 2, metadata: { form: 'sag' } },
    ],
    ...over,
  });
  const gloss = raw.textLayers[0].tokenLayers[2].spanLayers[0];
  gloss.spans = [
    { id: 'sp-1', tokens: ['m-1'], value: 'PTCP', metadata: {} },
    { id: 'sp-2', tokens: ['m-2'], value: 'say', metadata: {} },
  ];
  return raw;
};
const docOf = () => makeIgtDoc({ raw: RAW() });
const wordOf = (doc) => doc.sentences[0].tokens[0];

describe('a morpheme in several pieces', () => {
  it('has a column for each piece in a search hit, all marked', async () => {
    const doc = docOf();
    const matched = new Map([
      ['m-1', { elements: [0], fields: new Map([['Gloss', [0]]]), entries: new Map() }],
    ]);
    view = await renderComponent(
      <InterlinearSentence
        sentence={doc.sentences[0]}
        fields={interlinearFields(doc.layerInfo)}
        dir="ltr"
        matched={matched}
      />,
    );
    const columns = [...view.container.querySelectorAll('[data-morpheme]')];
    expect(columns.map((c) => c.dataset.morpheme)).toEqual(['m-1', 'm-2', 'm-1']);
    const rows = [0, 1].map((i) => columns.map((c) => c.children[i].textContent).join(''));
    expect(rows).toEqual(['ge-sag-t', 'PTCP-say-PTCP']);
    expect(columns.map((c) => !!c.querySelector('.bg-highlight'))).toEqual([true, false, true]);
  });

  it('is marked piece by piece in the concordance, its segmentation as said', () => {
    const doc = docOf();
    const row = { sentenceId: doc.sentences[0].id, marks: [{ begin: 0, end: 6 }] };
    const [out] = withMorphemeHits(doc, [row], new Set(['m-1']));
    expect(out.marks[0].inner).toEqual([
      { begin: 0, end: 2 },
      { begin: 5, end: 6 },
    ]);
    expect(out.stacks).toBe(undefined);
    expect(out.segmentations[0].parts.map((p) => p.form)).toEqual(['ge', 'sag', 't']);
  });

  it('has its gloss under each piece in the words of a note’s link', () => {
    const doc = docOf();
    const fields = { ...interlinearFields(doc.layerInfo), morphemes: true };
    const at = { row: { doc, sentence: doc.sentences[0], index: 0 }, word: wordOf(doc) };
    expect(readingOf(at, fields).gloss).toBe('PTCP-say-PTCP');
    expect(readingOf({ ...at, morpheme: wordOf(doc).morphemes[0] }, fields).text).toBe('ge_t');
  });

  it('is drawn on Bulk Edit’s card as the grid draws it, and named so', async () => {
    const analysis = extractAnalysis(wordOf(docOf()));
    view = await renderComponent(
      <AnalysisCard
        word="gesagt"
        analysis={analysis}
        rows={{ wordFields: [], morphFields: ['Gloss'], hasMorphemes: true, hasVocabs: false }}
      />,
    );
    const forms = [...view.container.querySelectorAll('.igt-morph-form input')].map((x) => x.value);
    expect(forms).toEqual(['ge', 'sag', 't']);
    expect(view.container.querySelectorAll('.igt-tie').length).toBe(3);
    expect(analysisLabel(analysis)).toBe('ge-sag-t · Gloss: PTCP-say-PTCP');
  });

  it('is one change in History, shown in the piece it is in', () => {
    const raw = RAW();
    const after = raw.textLayers[0].tokenLayers[2].tokens[0];
    const before = { ...after, metadata: { ...after.metadata, form: 'ge_d' } };
    const layer = raw.textLayers[0].tokenLayers[2].id;
    const { sentences } = sentenceChanges({ raw, vocabularies: {} }, [
      { kind: 'token', id: 'm-1', layer, before, after },
    ]);
    const cell = sentences[0].lines.find((l) => l.key === 'morphemes').cells[0];
    expect(cell.pieces.map((p) => [p.joiner, p.before, p.after, p.changed])).toEqual([
      ['', 'ge', 'ge', false],
      ['-', 'sag', 'sag', false],
      ['-', 'd', 't', true],
    ]);
    expect(sentences[0].kinds).toEqual({ morphemes: 1 });
  });

  it('made is one morpheme in History’s count', () => {
    const raw = RAW();
    const layer = raw.textLayers[0].tokenLayers[2].id;
    const after = raw.textLayers[0].tokenLayers[2].tokens[0];
    const { sentences } = sentenceChanges({ raw, vocabularies: {} }, [
      { kind: 'token', id: 'm-1', layer, before: null, after },
    ]);
    expect(sentences[0].kinds.morphemes).toBe(1);
  });
});

describe('Bulk Edit over a morpheme in several pieces', () => {
  const respell = (from, to, mode = 'contains') =>
    collectRespellRows(docOf(), buildReplacer(from, mode, to).apply)[0];

  it('respells each piece, and calls no such word misspelled', () => {
    const row = respell('t', 'd');
    expect([row.old, row.new, row.keepsForms]).toEqual(['gesagt', 'gesagd', undefined]);
    expect(row.morphemes.map((m) => [m.id, m.old, m.new])).toEqual([['m-1', 'ge_t', 'ge_d']]);
    expect(row.chain.map((c) => c.joiner + c.new)).toEqual(['ge', '-sag', '-d']);
  });

  it('keeps the forms of a word whose pieces it would add to', () => {
    // Or take one from: "gesag" would leave "ge_" with nothing after the gap.
    for (const row of [respell('t', '_t'), respell('t', '')]) {
      expect(row.morphemes).toEqual([]);
      expect(row.keepsForms).toBe(true);
    }
  });

  it('bars a form that would have another number of pieces', () => {
    const doc = docOf();
    const rows = (change) =>
      collectFieldRows(doc, { kind: 'morpheme' }, change, new Set(['m-1'])).map((r) => [
        r.old,
        r.new,
        r.invalid ?? null,
      ]);
    expect(rows(buildReplacer('t', 'contains', 'en'))).toEqual([['ge_t', 'ge_en', null]]);
    expect(rows(buildReplacer('_', 'contains', ''))).toEqual([['ge_t', 'get', 'pieces']]);
    expect(rows(buildReplacer('t', 'contains', ''))).toEqual([['ge_t', 'ge_', 'pieces']]);
    expect(rows(buildChange({ action: 'set', value: 'ge' }))).toEqual([['ge_t', 'ge', 'pieces']]);
  });
});
