import { afterEach, describe, expect, it } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { interlinearFields } from '@/domain/interlinearFields.js';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import { InterlinearSentence } from './InterlinearSentence.jsx';

let view;
afterEach(() => view?.unmount());

// "cats, ran" in one sentence: cat-s glossed, ran a word nobody has divided.
const docOf = (over = {}, fill = {}) => {
  const raw = buildRawDoc({
    body: 'cats, ran',
    words: [
      { id: 'w-1', begin: 0, end: 4, metadata: { 'orthog:IPA': 'kæts' } },
      { id: 'w-2', begin: 6, end: 9 },
    ],
    morphemes: [
      { id: 'm-1', text: 'text-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'cat' } },
      { id: 'm-2', text: 'text-1', begin: 0, end: 4, precedence: 2, metadata: { form: 's' } },
    ],
    morphFields: ['Gloss', 'Class'],
    wordFields: ['POS', 'Tone'],
    sentFields: ['Note', 'Translation'],
    ...over,
  });
  const values = {
    'msl-0': { 'm-1': 'cat', 'm-2': 'PL' },
    'wsl-0': { 'w-1': 'N', 'w-2': 'V' },
    'ssl-0': { 's-1': 'fast' },
    'ssl-1': { 's-1': 'The cats ran.' },
    ...fill,
  };
  for (const layer of raw.textLayers[0].tokenLayers.flatMap((l) => l.spanLayers)) {
    layer.spans = Object.entries(values[layer.id] ?? {}).map(([token, value]) => ({
      id: `${layer.id}-${token}`,
      tokens: [token],
      value,
    }));
  }
  return makeIgtDoc({ raw });
};

const show = async (doc, matched) => {
  view = await renderComponent(
    <InterlinearSentence
      sentence={doc.sentences[0]}
      fields={interlinearFields(doc.layerInfo)}
      dir={doc.textDirection}
      matched={
        matched &&
        new Map(
          Object.entries(matched).map(([id, names]) => [
            id,
            { hit: true, elements: [0], fields: new Map(names.map((name) => [name, [0]])) },
          ]),
        )
      }
    />,
  );
  return view.container.firstElementChild;
};
// Each column as its lines, a line of morphemes as its cells.
const columns = (block) =>
  [...block.querySelector('[data-words]').children].map((column) =>
    [...column.children].map((line) =>
      line.classList.contains('flex')
        ? [...line.children].map((m) => [...m.children].map((cell) => cell.textContent))
        : line.textContent,
    ),
  );
const labels = (block) =>
  [...block.querySelector('[data-labels]').children].map((el) => el.textContent);
const sentenceFields = (block) =>
  [...block.querySelectorAll('[data-field]')].map((p) => [
    p.previousElementSibling.textContent,
    p.textContent,
  ]);
const highlighted = (block) =>
  [...block.querySelectorAll('.bg-highlight')].map((el) => el.textContent);

describe('a sentence as interlinear text', () => {
  it('has a column a word, its rows in the project’s order, and the sentence’s fields', async () => {
    const block = await show(docOf());
    expect(columns(block)).toEqual([
      [
        'cats,',
        'kæts',
        'N',
        [
          ['cat', 'cat'],
          ['-s', '-PL'],
        ],
      ],
      // A cell with no value keeps its line.
      ['ran', '', 'V', [['ran', '']]],
    ]);
    // Analyze's rows in Analyze's order, each named once.
    expect(labels(block)).toEqual(['Baseline', 'IPA', 'POS', 'Morphemes', 'Gloss']);
    expect(sentenceFields(block)).toEqual([
      ['Note', 'fast'],
      ['Translation', '‘The cats ran.’'],
    ]);
    expect(block.querySelector('[data-morpheme] .plaid-sc').textContent).toBe('PL');
    expect([...block.querySelectorAll('[title]')].map((el) => el.title)).not.toContain('Tone');
  });

  it('follows the order of the fields when it changes', async () => {
    const block = await show(
      docOf(
        { morphFields: ['Class', 'Gloss'], wordFields: ['Tone', 'POS'] },
        {
          'msl-0': { 'm-1': 'c1' },
          'msl-1': { 'm-1': 'cat' },
          'wsl-0': { 'w-2': 'H' },
          'wsl-1': { 'w-1': 'N' },
        },
      ),
    );
    expect(columns(block)).toEqual([
      [
        'cats,',
        'kæts',
        '',
        'N',
        [
          ['cat', 'c1', 'cat'],
          ['-s', '', ''],
        ],
      ],
      ['ran', '', 'H', '', [['ran', '', '']]],
    ]);
    expect(labels(block)).toEqual([
      'Baseline',
      'IPA',
      'Tone',
      'POS',
      'Morphemes',
      'Class',
      'Gloss',
    ]);
  });

  it('leaves out the morphemes of a sentence nobody has divided', async () => {
    const block = await show(docOf({ morphemes: [] }));
    expect(columns(block)).toEqual([
      ['cats,', 'kæts', 'N'],
      ['ran', '', 'V'],
    ]);
    expect(labels(block)).toEqual(['Baseline', 'IPA', 'POS']);
  });

  it('writes a clitic’s joint on its side', async () => {
    const of = (types) =>
      docOf({
        morphemes: ['ni', 'cat'].map((form, i) => ({
          id: `m-${i + 1}`,
          text: 'text-1',
          begin: 0,
          end: 4,
          precedence: i + 1,
          metadata: { form, morphType: types[i] },
        })),
      });
    expect(columns(await show(of(['proclitic', 'stem'])))[0][3]).toEqual([
      ['ni=', 'cat='],
      ['cat', 'PL'],
    ]);
    await view.unmount();
    expect(columns(await show(of(['stem', 'enclitic'])))[0][3]).toEqual([
      ['ni', 'cat'],
      ['=cat', '=PL'],
    ]);
  });

  it('marks a word, and the field asked of it', async () => {
    let block = await show(docOf(), { 'w-1': [] });
    expect(highlighted(block)).toEqual(['cats']);
    expect(block.querySelector('mark').textContent).toBe('cats');
    await view.unmount();
    block = await show(docOf(), { 'w-2': ['POS'] });
    expect(highlighted(block)).toEqual(['ran', 'V']);
  });

  it('marks a morpheme in its word, and the field asked of it', async () => {
    let block = await show(docOf(), { 'm-2': [] });
    expect(highlighted(block)).toEqual(['cats', 's']);
    await view.unmount();
    block = await show(docOf(), { 'm-2': ['Gloss'] });
    expect(highlighted(block)).toEqual(['cats', 's', 'PL']);
  });

  it('marks the field asked of a sentence, and nothing in one found whole', async () => {
    let block = await show(docOf(), { 's-1': ['Translation'] });
    expect(highlighted(block)).toEqual(['‘The cats ran.’']);
    await view.unmount();
    block = await show(docOf(), { 's-1': [] });
    expect(highlighted(block)).toEqual([]);
    expect(columns(block)).toHaveLength(2);
  });

  it('marks an empty value the search asked for, its row there for it', async () => {
    let block = await show(docOf(), { 'w-2': ['Tone'], 'm-2': ['Class'] });
    expect(labels(block)).toEqual([
      'Baseline',
      'IPA',
      'POS',
      'Tone',
      'Morphemes',
      'Gloss',
      'Class',
    ]);
    expect(highlighted(block)).toEqual(['cats', 's', '', 'ran', '']);
    const empty = [...block.querySelectorAll('.bg-highlight')].filter((el) => !el.textContent);
    expect(empty.map((el) => el.parentElement.title)).toEqual(['Class', 'Tone']);
    await view.unmount();
    block = await show(docOf({}, { 'ssl-0': {} }), { 's-1': ['Note'] });
    expect(sentenceFields(block)).toEqual([
      ['Note', ''],
      ['Translation', '‘The cats ran.’'],
    ]);
    expect(highlighted(block)).toEqual(['']);
  });

  it('runs the way its document does, each value its own way', async () => {
    const body = 'ولد جاء';
    const words = [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
    ];
    const block = await show(docOf({ body, words, morphemes: undefined }));
    expect(block.dir).toBe('rtl');
    expect(columns(block).map(([word]) => word)).toEqual(['ولد', 'جاء']);
    const gloss = block.querySelector('[data-words] [title="Gloss"]');
    expect(gloss.querySelector('bdi').textContent).toBe('cat');
    await view.unmount();
    const set = docOf({ metadata: { plaid: { textDirection: 'rtl' } } });
    expect((await show(set)).dir).toBe('rtl');
  });

  it('shows the text of a sentence with no words', async () => {
    const block = await show(
      docOf({ body: '...', words: [], morphemes: [] }, { 'msl-0': {}, 'wsl-0': {} }),
    );
    expect(columns(block)).toEqual([['...']]);
  });
});
