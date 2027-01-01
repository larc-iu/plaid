// A link to a proclitic entry takes the enclitic type off the piece right
// after the one it links, where only the typed "=" put it there (Luke
// 2027-01-01): in ruk=freg the "=" is ruk's.
import { beforeEach, describe, expect, it } from 'vitest';
import { applyMetadataOps } from '@larc-iu/plaid-client';
import { buildFlextextDocument } from '../../export/flextext.js';
import { FLEXTEXT_OPTIONS } from '../../export/testFixtures.js';
import { analysisSignature, extractAnalysis } from '../analysisMemory.js';
import { buildRawDoc, makeIgtDoc, resetIds } from '../test-helpers.js';

const ITEMS = [
  { id: 'i-ruk', form: 'ruk', metadata: { morphType: 'proclitic' } },
  { id: 'i-sense', form: 'ruk', metadata: { parent: 'i-ruk' } },
  { id: 'i-stem', form: 'ruk', metadata: { morphType: 'stem' } },
  { id: 'i-bare', form: 'ruk', metadata: {} },
  { id: 'i-freg', form: 'freg', metadata: { morphType: 'stem' } },
  { id: 'i-freg2', form: 'freg', metadata: {} },
  { id: 'i-encl', form: 'freg', metadata: { morphType: 'enclitic' } },
];

const open = (body = 'rukfreg rukfreg') => {
  const words = [];
  for (const m of body.matchAll(/\S+/g))
    words.push({ id: `w-${words.length + 1}`, begin: m.index, end: m.index + m[0].length });
  return makeIgtDoc({
    raw: buildRawDoc({ body, words, morphemes: [] }),
    project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
    vocabularies: { v1: { id: 'v1', name: 'Lexicon', items: ITEMS, vocabLinks: [] } },
  });
};
const pieces = (doc, w = 0) => doc.sentences[0].tokens[w].morphemes;
const split = async (doc, forms, w = 0, joiners = forms.slice(1).map(() => '=')) => {
  await doc.splitMorphemeMulti(pieces(doc, w)[0].id, forms, { joiners });
};
const own = (doc, w = 0) => pieces(doc, w).map((m) => m.metadata.morphType ?? null);
const goBy = (doc, w = 0) => pieces(doc, w).map((m) => m.morphType ?? null);
const batches = (doc) => doc.client.calls.filter((c) => c.kind === 'batch.submit').length;

const ENCLITIC = {
  form: 'freg',
  equalsBefore: true,
  morphType: 'enclitic',
  morphTypeFromEquals: 'enclitic',
};
const PLAIN = { form: 'freg', equalsBefore: true };

beforeEach(resetIds);

describe('linking a piece to a proclitic entry', () => {
  it('clears the enclitic "=" made of the piece after it, in the link’s batch', async () => {
    const doc = open();
    await split(doc, ['ruk', 'freg']);
    const [ruk, freg] = pieces(doc);
    expect(freg.metadata).toEqual(ENCLITIC);
    const before = batches(doc);
    expect(await doc.linkVocab(ruk.id, 'i-ruk')).toBe(true);
    expect(batches(doc)).toBe(before + 1);
    expect(pieces(doc)[1].metadata).toEqual(PLAIN);
    expect(goBy(doc)).toEqual(['proclitic', null]);
    // What is sent leaves what is shown.
    const sent = doc.client.calls.filter((c) => c.kind === 'tokens.bulkUpdate').at(-1).args[0];
    expect(sent.map((x) => x.id)).toEqual([pieces(doc)[1].id]);
    expect(applyMetadataOps(ENCLITIC, sent[0].metadata)).toEqual(PLAIN);
  });

  it('writes the clitic’s type and "=" on ruk alone in a FLEx export', async () => {
    const morphs = (doc) => {
      const xml = buildFlextextDocument([doc], FLEXTEXT_OPTIONS);
      const word = new DOMParser().parseFromString(xml, 'text/xml').querySelector('word');
      return [...word.querySelectorAll('morph')].map((m) => [
        m.getAttribute('type'),
        m.querySelector('item[type="txt"]').textContent,
      ]);
    };
    const doc = open();
    await split(doc, ['ruk', 'freg']);
    expect(morphs(doc)).toEqual([
      [null, 'ruk'],
      ['enclitic', '=freg'],
    ]);
    await doc.linkVocab(pieces(doc)[0].id, 'i-ruk');
    expect(morphs(doc)).toEqual([
      ['proclitic', 'ruk='],
      [null, 'freg'],
    ]);
  });

  it('does so from every way a link is made', async () => {
    const ways = {
      sense: (doc, id) => doc.linkVocab(id, 'i-sense'),
      many: (doc, id) => doc.linkVocabMany([id], 'i-ruk'),
      pair: (doc, id) => doc.setMorphemePair(id, { itemId: 'i-ruk' }),
      create: (doc, id) => doc.createAndLinkVocabItem(id, 'v1', 'ruk=', {}),
      accept: (doc, id) =>
        doc.confirmWordAnalysis('w-1', [], { links: [{ targetId: id, vocabItemId: 'i-ruk' }] }),
    };
    for (const [name, link] of Object.entries(ways)) {
      resetIds();
      const doc = open();
      await split(doc, ['ruk', 'freg']);
      expect(await link(doc, pieces(doc)[0].id), name).toBe(true);
      expect(goBy(doc), name).toEqual(['proclitic', null]);
      expect(pieces(doc)[1].metadata, name).toEqual(PLAIN);
    }
  });

  it('keeps an enclitic a person chose', async () => {
    const doc = open();
    await split(doc, ['ruk', 'freg']);
    await doc.setMorphemeType(pieces(doc)[1].id, 'stem');
    await doc.setMorphemeType(pieces(doc)[1].id, 'enclitic');
    await doc.linkVocab(pieces(doc)[0].id, 'i-ruk');
    expect(own(doc)).toEqual([null, 'enclitic']);
  });

  it('keeps the type the second piece’s own entry gives, and clears "=" ’s over an untyped one', async () => {
    for (const [entry, type] of [
      ['i-encl', 'enclitic'],
      ['i-freg', 'stem'],
      ['i-freg2', null],
    ]) {
      resetIds();
      const doc = open();
      await split(doc, ['ruk', 'freg']);
      await doc.linkVocab(pieces(doc)[1].id, entry);
      await doc.linkVocab(pieces(doc)[0].id, 'i-ruk');
      expect(goBy(doc), entry).toEqual(['proclitic', type]);
      expect(pieces(doc)[1].vocabItem.id).toBe(entry);
    }
  });

  it('accepts both pieces’ links in one write, naming the second piece once', async () => {
    const doc = open();
    await split(doc, ['ruk', 'freg']);
    const [ruk, freg] = pieces(doc);
    await doc.confirmWordAnalysis('w-1', [], {
      links: [
        { targetId: ruk.id, vocabItemId: 'i-ruk' },
        { targetId: freg.id, vocabItemId: 'i-freg' },
      ],
    });
    expect(goBy(doc)).toEqual(['proclitic', 'stem']);
    const sent = doc.client.calls.filter((c) => c.kind === 'tokens.bulkUpdate').at(-1).args[0];
    expect(sent).toHaveLength(1);
  });

  it('touches only the piece right after the linked one', async () => {
    const at = async (k) => {
      resetIds();
      const doc = open('abc');
      await split(doc, ['a', 'b', 'c']);
      expect(own(doc)).toEqual(['proclitic', null, 'enclitic']);
      await doc.linkVocab(pieces(doc)[k].id, 'i-ruk');
      return goBy(doc);
    };
    expect(await at(0)).toEqual(['proclitic', null, 'enclitic']);
    expect(await at(1)).toEqual(['proclitic', 'proclitic', null]);
  });

  it('leaves the enclitic under an entry of another type or none', async () => {
    for (const entry of ['i-stem', 'i-bare', 'i-encl']) {
      resetIds();
      const doc = open();
      await split(doc, ['ruk', 'freg']);
      await doc.linkVocab(pieces(doc)[0].id, entry);
      expect(own(doc), entry).toEqual([null, 'enclitic']);
    }
  });

  it('stays cleared through an unlink, and through a later split and merge while linked', async () => {
    const doc = open();
    await split(doc, ['ruk', 'freg']);
    await doc.linkVocab(pieces(doc)[0].id, 'i-ruk');
    await doc.splitMorphemeMulti(pieces(doc)[1].id, ['fre', 'g'], { joiners: ['-'] });
    await doc.mergeMorphemes(pieces(doc)[2].id);
    expect(pieces(doc)[1].metadata).toEqual(PLAIN);
    await doc.unlinkVocab(pieces(doc)[0].id);
    expect(own(doc)).toEqual(['proclitic', null]);
  });
});

it('a copied analysis writes no enclitic after a slot it links to a proclitic', async () => {
  for (const copy of ['applyAnalysisToWords', 'bulkReplaceAnalyses']) {
    resetIds();
    const doc = open();
    await split(doc, ['ruk', 'freg']);
    const analysis = extractAnalysis(doc.sentences[0].tokens[0]);
    expect(analysis.morphemes[1].morphType).toBe('enclitic');
    analysis.morphemes[0].vocabItemId = 'i-ruk';
    if (copy === 'applyAnalysisToWords') await doc.applyAnalysisToWords(['w-2'], analysis);
    else await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis }]);
    expect(pieces(doc, 1)[1].metadata, copy).toEqual(PLAIN);
    expect(goBy(doc, 1), copy).toEqual(['proclitic', null]);
  }
});

it('a word linked while its "=" enclitic was stored counts as the same analysis as one linked since', async () => {
  const doc = open();
  for (const w of [0, 1]) {
    await split(doc, ['ruk', 'freg'], w);
    await doc.linkVocab(pieces(doc, w)[0].id, 'i-ruk');
  }
  // As an import leaves it: the pieces typed by the "=" alone, then linked.
  const freg = pieces(doc)[1].id;
  doc._applyRawPatch((next, info) => {
    info.morphemeTokenLayer.tokens.find((m) => m.id === freg).metadata = ENCLITIC;
  });
  expect(goBy(doc)).toEqual(['proclitic', 'enclitic']);
  const [before, since] = [0, 1].map((w) => extractAnalysis(doc.sentences[0].tokens[w]));
  expect(analysisSignature(before)).toBe(analysisSignature(since));
  expect(before.morphemes[1]).toMatchObject({ morphType: null, goesBy: null });
  // One a person chose is their own, and another analysis.
  await doc.setMorphemeType(freg, 'stem');
  await doc.setMorphemeType(freg, 'enclitic');
  const chosen = extractAnalysis(doc.sentences[0].tokens[0]);
  expect(analysisSignature(chosen)).not.toBe(analysisSignature(since));
});
