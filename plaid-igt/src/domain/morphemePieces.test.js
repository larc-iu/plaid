import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PIECE_GAPS_KEY, pieceGapsOf } from '@ui/domain/pieces.js';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc } from './test-helpers.js';
import { piecesInOrder } from './wordPieces.js';
import { extractAnalysis } from './analysisMemory.js';

// Every writer of the app that adds or takes away a morpheme of a word that
// holds one in several pieces (ge_t around sag), and what it stores: the
// forms, the gap lists and the order, all in one batch.

const project = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: {} };
const LEXICON = {
  id: 'v1',
  name: 'Lexicon',
  items: [
    { id: 'i-ge', form: 'ge_t', metadata: { morphType: 'circumfix', gloss: 'PTCP' } },
    { id: 'i-sag', form: 'sag', metadata: { morphType: 'stem', gloss: 'say' } },
  ],
  vocabLinks: [],
};

const morph = (id, precedence, form, gaps = null, more = {}) => ({
  id,
  text: 'text-1',
  begin: 0,
  end: 6,
  precedence,
  metadata: { form, ...(gaps ? { [PIECE_GAPS_KEY]: gaps } : {}), ...more },
});
const GESAGT = () => [morph('m-ge', 1, 'ge_t', [1]), morph('m-sag', 2, 'sag')];

function setup(morphemes, { links = [], glosses = {}, body = 'gesagt', words, client } = {}) {
  const raw = buildRawDoc({
    body,
    words: words ?? [{ id: 'w-1', begin: 0, end: 6 }],
    morphemes,
  });
  const gloss = raw.textLayers[0].tokenLayers[2].spanLayers[0];
  gloss.spans = Object.entries(glosses).map(([id, value], i) => ({
    id: `sp-${i}`,
    tokens: [id],
    value,
    metadata: {},
  }));
  const fake = client ?? makeFakeClient();
  const doc = makeIgtDoc({
    raw,
    project,
    client: fake,
    vocabularies: {
      v1: {
        ...structuredClone(LEXICON),
        vocabLinks: links.map(([token, item], i) => ({
          id: `l-${i}`,
          tokens: [token],
          vocabItem: { id: item, form: LEXICON.items.find((x) => x.id === item).form },
          metadata: {},
        })),
      },
    },
  });
  return { doc, client: fake };
}

const word = (doc, i = 0) => doc.sentences[0].tokens[i];
// The word as stored: "form[gaps]" in stored order.
const stored = (doc, i = 0) =>
  word(doc, i).morphemes.map(
    (m) =>
      `${m.metadata.form ?? ''}${JSON.stringify(pieceGapsOf(m.metadata) ?? '').replace('""', '')}`,
  );
const said = (doc, i = 0) => piecesInOrder(word(doc, i).morphemes).map((p) => p.text);
const batches = (client) =>
  client.calls.filter((c) => c.kind === 'batch.submit' || c.kind === 'batch');

beforeEach(() => resetIds());

describe('a gap keeps step with what stands in it', () => {
  it('splitting the enclosed stem makes the gap one longer', async () => {
    const { doc } = setup(GESAGT());
    expect(await doc.splitMorpheme('m-sag', 'sa', 'g')).toBe(true);
    expect(stored(doc)).toEqual(['ge_t[2]', 'sa', 'g']);
    expect(said(doc)).toEqual(['ge', 'sa', 'g', 't']);
  });

  it('a "-" at the end of a piece before the last adds inside the gap', async () => {
    const { doc } = setup(GESAGT());
    await doc.splitMorphemeMulti('m-ge', ['ge', ''], { joiners: ['-'], piece: 0 });
    expect(stored(doc)).toEqual(['ge_t[2]', '', 'sag']);
  });

  it('a "-" at the end of the last piece adds after the whole', async () => {
    const { doc } = setup(GESAGT());
    await doc.splitMorphemeMulti('m-ge', ['t', 'e'], { joiners: ['-'], piece: 1 });
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag', 'e']);
    expect(said(doc)).toEqual(['ge', 'sag', 't', 'e']);
  });

  it('deleting the enclosed stem leaves a gap of 0, and one put back makes it 1', async () => {
    const { doc } = setup(GESAGT(), { links: [['m-ge', 'i-ge']], glosses: { 'm-ge': 'PTCP' } });
    expect(await doc.deleteMorpheme('m-sag')).toBe(true);
    expect(stored(doc)).toEqual(['ge_t[0]']);
    expect(word(doc).morphemes[0].vocabItem.id).toBe('i-ge');
    expect(word(doc).morphemes[0].annotations.Gloss.value).toBe('PTCP');
    await doc.splitMorphemeMulti('m-ge', ['ge', 'sag'], { piece: 0 });
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
  });

  it('deleting a morpheme in pieces takes every piece', async () => {
    const { doc } = setup([
      morph('m-x', 1, 'x'),
      morph('m-ge', 2, 'ge_t', [1]),
      morph('m-sag', 3, 'sag'),
    ]);
    await doc.deleteMorpheme('m-ge');
    expect(stored(doc)).toEqual(['x', 'sag']);
  });

  it('merging the stem into the piece before it joins that piece', async () => {
    const { doc } = setup(GESAGT());
    await doc.mergeMorphemes('m-sag', 'sag');
    expect(stored(doc)).toEqual(['gesag_t[0]']);
  });

  it('merging what follows the whole joins the last piece', async () => {
    const { doc } = setup([...GESAGT(), morph('m-e', 3, 'e')]);
    await doc.mergeMorphemes('m-e', 'e');
    expect(stored(doc)).toEqual(['ge_te[1]', 'sag']);
  });

  it('a morpheme in pieces merges into the one before it, pieces and all', async () => {
    const { doc } = setup([
      morph('m-x', 1, 'x'),
      morph('m-ge', 2, 'ge_t', [1]),
      morph('m-sag', 3, 'sag'),
    ]);
    await doc.mergeMorphemes('m-ge', 'ge');
    expect(stored(doc)).toEqual(['xge_t[1]', 'sag']);
  });

  it('one that starts in the gap of another is not merged', async () => {
    const { doc } = setup([morph('m-k', 1, 'k_t_b', [1, 1]), morph('m-a', 2, 'a_a', [1])], {
      body: 'katabx',
    });
    doc.onError = vi.fn();
    expect(await doc.mergeMorphemes('m-a', 'a')).toBe(false);
    expect(doc.onError).toHaveBeenCalledWith(
      '“a_a” starts between the pieces of another morpheme and cannot be merged',
    );
    expect(stored(doc)).toEqual(['k_t_b[1,1]', 'a_a[1]']);
  });

  it('a "_" of its own keeps a morpheme out of a piece', async () => {
    const { doc } = setup([morph('m-ge', 1, 'ge_t', [1]), morph('m-sag', 2, 'sa_g')]);
    expect(await doc.mergeMorphemes('m-sag')).toBe(false);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sa_g']);
  });

  it('a morpheme appended stands after the last piece', async () => {
    const { doc } = setup(GESAGT());
    await doc.createMorphemes('w-1', ['e']);
    expect(said(doc)).toEqual(['ge', 'sag', 't', 'e']);
  });

  it('is one batch, in which no two morphemes ever stand at one place', async () => {
    const { doc, client } = setup([...GESAGT(), morph('m-e', 3, 'e')]);
    await doc.splitMorpheme('m-sag', 'sa', 'g');
    const kinds = client.calls.map((c) => c.kind).filter((k) => k.startsWith('tokens.'));
    expect(kinds).toEqual([
      'tokens.patchMetadata',
      'tokens.patchMetadata',
      'tokens.update',
      'tokens.create',
    ]);
    expect(batches(client).length).toBeLessThanOrEqual(1);
  });
});

describe('the text of one piece', () => {
  it('is stored in the whole form', async () => {
    const { doc } = setup(GESAGT());
    await doc.updateMorphemeForm('m-ge', 'et', { piece: 1 });
    expect(stored(doc)).toEqual(['ge_et[1]', 'sag']);
    await doc.updateMorphemeForm('m-ge', 'gi', { piece: 0 });
    expect(stored(doc)).toEqual(['gi_et[1]', 'sag']);
  });

  it('may be typed with the "_" that faces its gap', async () => {
    const { doc } = setup(GESAGT());
    await doc.updateMorphemeForm('m-ge', '_et', { piece: 1 });
    await doc.updateMorphemeForm('m-ge', 'gi_', { piece: 0 });
    expect(stored(doc)).toEqual(['gi_et[1]', 'sag']);
  });

  it('is refused with any other "_", which is not dropped unsaid', async () => {
    const { doc, client } = setup(GESAGT());
    const said = vi.spyOn(doc, 'refuse');
    for (const [text, piece] of [
      ['t_x', 1],
      ['t_', 1],
      ['g_e', 0],
      ['_ge', 0],
    ]) {
      expect(await doc.updateMorphemeForm('m-ge', text, { piece })).toBe(false);
      expect(said).toHaveBeenLastCalledWith('A piece of “ge_t” cannot hold “_”');
    }
    expect(await doc.splitMorphemeMulti('m-ge', ['t_x', 'e'], { joiners: ['-'], piece: 1 })).toBe(
      false,
    );
    expect(said).toHaveBeenCalledTimes(5);
    expect(client.calls ?? []).toEqual([]);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
  });

  it('emptied stays a piece', async () => {
    const { doc } = setup(GESAGT());
    await doc.updateMorphemeForm('m-ge', '', { piece: 1 });
    expect(stored(doc)).toEqual(['ge_[1]', 'sag']);
    await doc.updateMorphemeForm('m-sag', '');
    expect(said(doc)).toEqual(['ge', '', '']);
  });
});

describe('a typed pair', () => {
  const typed = () => [morph('m-1', 1, 'ge_'), morph('m-2', 2, 'sag'), morph('m-3', 3, 't')];

  it('closes when its closing piece is typed', async () => {
    const { doc } = setup(typed(), { glosses: { 'm-1': 'PTCP' } });
    await doc.updateMorphemeForm('m-3', '_t');
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(word(doc).morphemes[0].annotations.Gloss.value).toBe('PTCP');
  });

  it('closes in a paste, in a word nobody has analyzed', async () => {
    const { doc } = setup([]);
    await doc.splitMorphemeMulti('virtual:w-1', ['ge_', 'sag', '_t'], { joiners: ['-', '-'] });
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
  });

  it('closes when "-" follows the closing piece', async () => {
    const { doc } = setup(typed());
    await doc.splitMorpheme('m-3', '_t', '');
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag', '']);
  });

  it('is not made of forms that were there', async () => {
    const { doc } = setup([morph('m-1', 1, 'ge_'), morph('m-2', 2, 'sag'), morph('m-3', 3, '_t')]);
    await doc.updateMorphemeForm('m-2', 'sah');
    expect(stored(doc)).toEqual(['ge_', 'sah', '_t']);
    await doc.updateMorphemeForm('m-1', 'gi_');
    expect(stored(doc)).toEqual(['gi_', 'sah', '_t']);
    await doc.splitMorpheme('m-3', '_t', 'e');
    expect(stored(doc)).toEqual(['gi_', 'sah', '_t', 'e']);
  });

  it('a "_" with no partner stays in the form', async () => {
    const { doc } = setup([morph('m-1', 1, 'ge'), morph('m-2', 2, 'sag')]);
    await doc.updateMorphemeForm('m-2', '_sag');
    expect(stored(doc)).toEqual(['ge', '_sag']);
  });

  it('is refused after a "=", and when it would lose a link', async () => {
    const eq = setup([
      morph('m-1', 1, 'ge_'),
      morph('m-2', 2, 'sag'),
      morph('m-3', 3, 't', null, { equalsBefore: true }),
    ]);
    eq.doc.onError = vi.fn();
    expect(await eq.doc.updateMorphemeForm('m-3', '_t')).toBe(false);
    expect(eq.doc.onError).toHaveBeenCalledWith('No “=” before a later piece of a morpheme');
    const linked = setup(typed(), { links: [['m-3', 'i-sag']] });
    expect(await linked.doc.updateMorphemeForm('m-3', '_t')).toBe(false);
    expect(stored(linked.doc)).toEqual(['ge_', 'sag', 't']);
  });
});

// joinTypedPieces knows only the forms it is given, so the list a word has
// already must come out of the pieces as they stand after the join.
describe('a second circumfix typed into a word that has one', () => {
  it('around it: both have their gaps', async () => {
    const { doc } = setup([
      morph('m-b', 1, 'be_'),
      morph('m-ge', 2, 'ge_t', [1]),
      morph('m-sag', 3, 'sag'),
      morph('m-n', 4, 'n'),
    ]);
    await doc.updateMorphemeForm('m-n', '_n');
    expect(stored(doc)).toEqual(['be_n[3]', 'ge_t[1]', 'sag']);
    expect(said(doc)).toEqual(['be', 'ge', 'sag', 't', 'n']);
  });

  it('inside its gap, typed or pasted: the outer gap is measured again', async () => {
    const { doc } = setup(GESAGT());
    await doc.splitMorphemeMulti('m-sag', ['a_', 'sag', '_b']);
    expect(stored(doc)).toEqual(['ge_t[3]', 'a_b[1]', 'sag']);
    expect(said(doc)).toEqual(['ge', 'a', 'sag', 'b', 't']);
  });

  it('across its edge: neither list is lost', async () => {
    const { doc } = setup([
      morph('m-b', 1, 'be_'),
      morph('m-ge', 2, 'ge_t', [2]),
      morph('m-sag', 3, 'sag'),
      morph('m-n', 4, 'n'),
    ]);
    await doc.updateMorphemeForm('m-n', '_n');
    expect(stored(doc)).toEqual(['be_n[2]', 'ge_t[2]', 'sag']);
    expect(said(doc)).toEqual(['be', 'ge', 'sag', 'n', 't']);
  });
});

describe('Continues at and Separate', () => {
  it('joins two morphemes, and a third', async () => {
    const { doc } = setup(
      [
        morph('m-k', 1, 'k'),
        morph('m-a', 2, 'a'),
        morph('m-t', 3, 't'),
        morph('m-a2', 4, 'a'),
        morph('m-b', 5, 'b'),
      ],
      { body: 'katabx', glosses: { 'm-k': 'write', 'm-t': 'lost' } },
    );
    await doc.continueMorphemeAt('m-k', 'm-t');
    expect(stored(doc)).toEqual(['k_t[1]', 'a', 'a', 'b']);
    await doc.continueMorphemeAt('m-k', 'm-b');
    await doc.continueMorphemeAt('m-a', 'm-a2');
    expect(stored(doc)).toEqual(['k_t_b[1,1]', 'a_a[1]']);
    expect(said(doc)).toEqual(['k', 'a', 't', 'a', 'b']);
    expect(word(doc).morphemes[0].annotations.Gloss.value).toBe('write');
    await doc.separateMorpheme('m-k');
    expect(stored(doc)).toEqual(['k', 'a_a[1]', 't', 'b']);
    expect(said(doc)).toEqual(['k', 'a', 't', 'a', 'b']);
  });

  it('a form with a "_" of its own is not joined', async () => {
    const { doc } = setup([morph('m-1', 1, 'g_e'), morph('m-2', 2, 'sag'), morph('m-3', 3, 't')]);
    expect(await doc.continueMorphemeAt('m-1', 'm-3')).toBe(false);
    expect(stored(doc)).toEqual(['g_e', 'sag', 't']);
  });

  it('separated, the first keeps the link and the values', async () => {
    const { doc } = setup(GESAGT(), { links: [['m-ge', 'i-ge']], glosses: { 'm-ge': 'PTCP' } });
    await doc.separateMorpheme('m-ge');
    expect(stored(doc)).toEqual(['ge', 'sag', 't']);
    const [ge, , te] = word(doc).morphemes;
    expect([ge.vocabItem.id, ge.annotations.Gloss.value]).toEqual(['i-ge', 'PTCP']);
    expect([te.vocabItem, te.annotations.Gloss]).toEqual([null, null]);
  });
});

describe('picking an entry in several pieces', () => {
  const three = () => [morph('m-1', 1, 'Ge'), morph('m-2', 2, 'sag'), morph('m-3', 3, 't')];

  it('joins the pieces that are all there, letter case aside, and links in one batch', async () => {
    const { doc, client } = setup(three());
    expect(doc.piecesPickedWith('m-1', 'ge_t')).toEqual(['m-3']);
    await doc.setMorphemePair('m-1', {
      field: 'Gloss',
      value: 'PTCP',
      itemId: 'i-ge',
      joins: ['m-3'],
    });
    expect(stored(doc)).toEqual(['Ge_t[1]', 'sag']);
    expect(word(doc).morphemes[0].vocabItem.id).toBe('i-ge');
    expect(word(doc).morphemes[0].annotations.Gloss.value).toBe('PTCP');
    expect(client.calls.filter((c) => c.kind === 'vocabLinks.create').length).toBe(1);
  });

  it('joins nothing when they are not, or stand side by side', () => {
    expect(setup(three()).doc.piecesPickedWith('m-1', 'ge_en')).toEqual([]);
    expect(setup(three()).doc.piecesPickedWith('m-2', 'ge_t')).toEqual([]);
    expect(setup(three()).doc.piecesPickedWith('m-1', 'ge')).toEqual([]);
    expect(
      setup([morph('m-1', 1, 'ge'), morph('m-2', 2, 't')]).doc.piecesPickedWith('m-1', 'ge_t'),
    ).toEqual([]);
  });
});

describe('a copied analysis', () => {
  const twice = (second) =>
    setup([...GESAGT(), ...second], {
      body: 'gesagt gesagt',
      words: [
        { id: 'w-1', begin: 0, end: 6 },
        { id: 'w-2', begin: 7, end: 13 },
      ],
      links: [['m-ge', 'i-ge']],
    });

  it('has the gap list, in what is shown and what is sent', async () => {
    const { doc, client } = twice([]);
    const analysis = extractAnalysis(word(doc, 0));
    await doc.applyAnalysisToWords(['w-2'], analysis);
    expect(stored(doc, 1)).toEqual(['ge_t[1]', 'sag']);
    const sent = client.calls
      .filter((c) => c.kind === 'tokens.create')
      .map((c) => c.args[5]?.[PIECE_GAPS_KEY]);
    expect(sent).toEqual([[1]]);
  });

  it('replaced by one in one piece has none left', async () => {
    const { doc } = twice([
      { ...morph('m-3', 1, 'ge_t', [1]), begin: 7, end: 13 },
      { ...morph('m-4', 2, 'sag'), begin: 7, end: 13 },
    ]);
    const analysis = {
      word: { vocabItemId: null, fields: {} },
      morphemes: ['ge', 'sagt'].map((form) => ({
        form,
        morphType: null,
        vocabItemId: null,
        fields: {},
      })),
    };
    await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis }]);
    expect(stored(doc, 1)).toEqual(['ge', 'sagt']);
  });

  it('discarded in part, the gap that is left is measured again', async () => {
    const machine = { prov: 'inferred', provSource: 'x' };
    const { doc } = setup([
      morph('m-ge', 1, 'ge_t', [2]),
      morph('m-sa', 2, 'sa', null, machine),
      morph('m-g', 3, 'g'),
    ]);
    await doc.discardWordAnalysis('w-1');
    expect(stored(doc)).toEqual(['ge_t[1]', 'g']);
  });

  it('discarded whole, no gap list is left on the word’s morpheme', async () => {
    const machine = { prov: 'inferred', provSource: 'x' };
    const { doc } = setup([
      morph('m-ge', 1, 'ge_t', [1], machine),
      morph('m-sag', 2, 'sag', null, machine),
    ]);
    await doc.discardWordAnalysis('w-1');
    expect(word(doc).morphemes.map((m) => m.metadata)).toEqual([{}]);
  });
});

// Every edit moves the pieces on screen as a plain list of texts would move,
// whatever arrangement it meets.
describe('any edit of any arrangement', () => {
  const rng = (seed) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

  it('leaves the word as said with that one change', async () => {
    for (let seed = 1; seed <= 250; seed++) {
      const rand = rng(seed * 7919);
      const pick = (n) => Math.floor(rand() * n);
      const n = 2 + pick(5);
      const keys = Array.from({ length: n }, () => pick(3));
      const texts = keys.map((_, i) => 'abcdefgh'[i]);
      const order = [...new Set(keys)];
      const rows = order.map((k, i) => {
        const at = keys.flatMap((x, j) => (x === k ? [j] : []));
        const gaps = at.slice(1).map((j, m) => j - at[m] - 1);
        return morph(`m-${k}`, i + 1, at.map((j) => texts[j]).join('_'), gaps.length ? gaps : null);
      });
      const { doc } = setup(rows);
      expect(said(doc)).toEqual(texts);
      const at = pick(n);
      const id = `m-${keys[at]}`;
      const piece = keys.slice(0, at).filter((k) => k === keys[at]).length;
      const own = keys.filter((k) => k === keys[at]).length;
      if (rand() < 0.5) {
        await doc.splitMorphemeMulti(id, [texts[at], 'X', 'Y'], { piece });
        expect(said(doc)).toEqual([...texts.slice(0, at + 1), 'X', 'Y', ...texts.slice(at + 1)]);
      } else if (order.length > 1) {
        await doc.deleteMorpheme(id);
        expect(said(doc)).toEqual(texts.filter((_, i) => keys[i] !== keys[at]));
        expect(own).toBeGreaterThan(0);
      }
      const ms = word(doc).morphemes;
      expect(ms.map((m) => m.precedence)).toEqual(ms.map((_, i) => i + 1));
      for (const m of ms) {
        expect((m.metadata.form.match(/_/g) || []).length).toBe(
          pieceGapsOf(m.metadata)?.length ?? 0,
        );
      }
    }
  });
});
