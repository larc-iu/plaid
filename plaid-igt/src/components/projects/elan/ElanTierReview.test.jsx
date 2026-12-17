import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ElanTierReview } from './ElanTierReview.jsx';
import { ROLES } from '@/import/elan/schema';

const NODE = {
  key: 'Phrase:u',
  baseName: 'Phrase',
  tierIds: ['Phrase'],
  typeRef: 'u',
  stereotype: null,
  depth: 0,
  annotationCount: 3,
  participants: ['Ana'],
};

const PAIR = { fold: 'phrase', names: ['Phrase', 'phrase'], differsBy: 'case', mergeable: true };

const batchWith = (over = {}) => ({
  files: [{ fileName: 'corpus.eaf' }],
  nodes: [NODE],
  roles: { [NODE.key]: ROLES.UTTERANCE },
  fieldNames: {},
  nearMissGroups: [PAIR],
  nearMissChoices: {},
  undecidedNearMisses: [PAIR],
  chooseNearMiss: vi.fn(),
  setRole: vi.fn(),
  setName: vi.fn(),
  ...over,
});

const buttons = (container) => [...container.querySelectorAll('button')];
const decideBox = (container) => buttons(container).find((b) => b.textContent.includes('Decide'));
const roleBox = (container) => buttons(container).find((b) => b.textContent.includes('Sentences'));

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('ElanTierReview while a run goes', () => {
  it('decides nothing while the run is going', async () => {
    view = await renderComponent(<ElanTierReview batch={batchWith()} editable={false} />);
    expect(decideBox(view.container).disabled).toBe(true);
  });

  it('leaves everything editable otherwise', async () => {
    view = await renderComponent(<ElanTierReview batch={batchWith()} editable />);
    expect(decideBox(view.container).disabled).toBe(false);
    expect(roleBox(view.container).disabled).toBe(false);
  });
});

describe('a pair that cannot be merged', () => {
  it('says what keeps it apart: the parents or the types (H8-5)', async () => {
    const parents = { ...PAIR, mergeable: false, parentsDiffer: true };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ nearMissGroups: [parents], undecidedNearMisses: [] })}
        editable
      />,
    );
    expect(view.container.textContent).toContain(
      'differ only in case, but their parent tiers differ, so they cannot be merged',
    );
    expect(view.container.textContent).not.toContain('different types');
    await view.unmount();
    const types = { ...PAIR, mergeable: false };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ nearMissGroups: [types], undecidedNearMisses: [] })}
        editable
      />,
    );
    expect(view.container.textContent).toContain('ELAN gives them different types');
  });

  it('offers nothing to decide and does not hold the import', async () => {
    const types = { ...PAIR, mergeable: false };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ nearMissGroups: [types], undecidedNearMisses: [] })}
        editable
      />,
    );
    expect(decideBox(view.container)).toBeUndefined();
    expect(view.container.textContent).not.toContain('Decide each pair to continue.');
  });

  it('says to merge the parents first when they are a pair that can be (REV-HFM-8)', async () => {
    const first = { ...PAIR, mergeable: false, parentsDiffer: true, mergeFirst: true };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ nearMissGroups: [first], undecidedNearMisses: [] })}
        editable
      />,
    );
    expect(view.container.textContent).toContain(
      'differ only in case, but their parent tiers differ. Merge those first.',
    );
    expect(view.container.textContent).not.toContain('cannot be merged');
  });
});

describe('where the text of a sentence tier comes from', () => {
  const WORDS = { ...NODE, key: 'Phrase:u/w:w', baseName: 'w', depth: 1 };
  const textBox = (container) =>
    buttons(container).find((b) => b.getAttribute('aria-label') === 'Text of Phrase');

  const nameBox = (container) => container.querySelector('input[aria-label="Name for Phrase"]');
  const withText = (from, over = {}) =>
    batchWith({
      nodes: [NODE, WORDS],
      roles: { [NODE.key]: ROLES.UTTERANCE, [WORDS.key]: ROLES.WORD },
      fieldNames: { [NODE.key]: 'Phrase' },
      nearMissGroups: [],
      undecidedNearMisses: [],
      textFrom: {
        [NODE.key]: { value: from, suggested: 'words', chosen: false, keepsField: true, ...over },
      },
      setTextFrom: vi.fn(),
    });

  it('is asked on the sentence row when the build says where it comes from', async () => {
    view = await renderComponent(<ElanTierReview batch={withText('words')} editable />);
    expect(textBox(view.container).textContent).toBe('Text from the words');
  });

  it('names the field the values are kept in, as a field row does, when from the words', async () => {
    const batch = withText('words');
    view = await renderComponent(<ElanTierReview batch={batch} editable />);
    expect(nameBox(view.container).value).toBe('Phrase');
    await view.unmount();
    view = await renderComponent(<ElanTierReview batch={withText('tier')} editable />);
    expect(nameBox(view.container)).toBeNull();
    await view.unmount();
    // A segment-number tier keeps no field, so it has no name.
    const segnum = withText('words', { keepsField: false });
    view = await renderComponent(<ElanTierReview batch={segnum} editable />);
    expect(nameBox(view.container)).toBeNull();
  });

  it('gives the kept field the screen’s own field control and note', async () => {
    const renderFieldControl = vi.fn(() => <span>field picker</span>);
    const rowNote = vi.fn((node, scope) => (scope ? { text: 'new field' } : null));
    view = await renderComponent(
      <ElanTierReview
        batch={withText('words')}
        editable
        renderFieldControl={renderFieldControl}
        rowNote={rowNote}
      />,
    );
    expect(renderFieldControl).toHaveBeenCalledWith(NODE, 'Sentence');
    expect(view.container.textContent).toContain('field picker');
    expect(view.container.textContent).toContain('new field');
  });

  it('is not asked where no tier is the words', async () => {
    view = await renderComponent(<ElanTierReview batch={batchWith({ textFrom: {} })} editable />);
    expect(textBox(view.container)).toBeUndefined();
  });
});

describe('a batch whose files fall into several tier trees', () => {
  it('names the files a row is in', async () => {
    const sentences = { ...NODE, fileCount: 3 };
    const only = {
      ...NODE,
      key: 'gls',
      baseName: 'A_phrase-gls-qaa-x-dim',
      fileCount: 1,
      depth: 1,
    };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({
          files: [{ fileName: 'a.eaf' }, { fileName: 'b.eaf' }, { fileName: 'c.eaf' }],
          nodes: [sentences, only],
          roles: { [NODE.key]: ROLES.UTTERANCE, gls: ROLES.SENTENCE_FIELD },
          nearMissGroups: [],
          undecidedNearMisses: [],
        })}
        editable
      />,
    );
    const text = view.container.textContent;
    expect(text).toContain('3 files, 2 tiers. Not every file has every tier.');
    expect(text).toContain('in 1 of 3 files');
    expect(text).not.toContain('in 3 of 3 files');
  });

  it('says on a row what its tier is in the other files, and lists its own on demand', async () => {
    const files = ['a.eaf', 'b.eaf', 'c.eaf', 'd.eaf'].map((fileName) => ({ fileName }));
    const row = (key, baseName, inFiles, others, depth = 0) => ({
      ...NODE,
      key,
      baseName,
      depth,
      files: inFiles,
      fileCount: inFiles.length,
      others,
      otherCount: others.length,
    });
    const nodes = [
      row('Phrase|a', 'Phrase', ['a.eaf', 'b.eaf', 'c.eaf'], ['utt|d']),
      row('gloss|a', 'gloss', ['a.eaf', 'b.eaf', 'c.eaf'], ['gloss|d'], 1),
      row('utt|d', 'utt', ['d.eaf'], ['Phrase|a']),
      row('gloss|d', 'gloss', ['d.eaf'], ['gloss|a'], 1),
    ];
    const roles = {
      'Phrase|a': ROLES.UTTERANCE,
      'gloss|a': ROLES.WORD_FIELD,
      'utt|d': ROLES.UTTERANCE,
      'gloss|d': ROLES.OFF,
    };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ files, nodes, roles, nearMissGroups: [], undecidedNearMisses: [] })}
        editable
      />,
    );
    const text = () => view.container.textContent;
    expect(text()).toContain('In 1 other file, “utt” is mapped to Sentences.');
    expect(text()).toContain('In 3 other files, “Phrase” is mapped to Sentences.');
    expect(text()).toContain('In 1 other file, “gloss” is not imported.');
    expect(text()).toContain('In 3 other files, “gloss” is mapped to Word field.');
    // The files of a row are named when its count is clicked.
    expect(text()).not.toContain('a.eaf, b.eaf, c.eaf');
    const count = buttons(view.container).find((b) => b.textContent === 'in 3 of 4 files');
    expect(count.getAttribute('aria-expanded')).toBe('false');
    expect(count.hasAttribute('aria-controls')).toBe(false);
    await view.step(() => count.click());
    expect(text()).toContain('a.eaf, b.eaf, c.eaf');
    expect(count.getAttribute('aria-expanded')).toBe('true');
    const list = view.container.querySelector(`[id="${count.getAttribute('aria-controls')}"]`);
    expect(list.textContent).toBe('a.eaf, b.eaf, c.eaf');
  });

  it('says at most five lines of the other files, and counts the rest', async () => {
    // A sentence tier of its own name in each of 40 files: the package names
    // twenty of the others on a row and counts all 39.
    const files = Array.from({ length: 40 }, (_, i) => ({ fileName: `f${i}.eaf` }));
    const nodes = files.map(({ fileName }, i) => ({
      ...NODE,
      key: `s${i}`,
      baseName: `Speaker${i}`,
      files: [fileName],
      fileCount: 1,
      others: files
        .map((_, j) => `s${j}`)
        .filter((k) => k !== `s${i}`)
        .slice(0, 20),
      otherCount: 39,
    }));
    const roles = Object.fromEntries(nodes.map((n) => [n.key, ROLES.UTTERANCE]));
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ files, nodes, roles, nearMissGroups: [], undecidedNearMisses: [] })}
        editable
      />,
    );
    const lines = [...view.container.querySelectorAll('p')].map((p) => p.textContent);
    expect(lines.filter((l) => /^(In|And) /.test(l)).slice(0, 6)).toEqual([
      'In 1 other file, “Speaker1” is mapped to Sentences.',
      'In 1 other file, “Speaker2” is mapped to Sentences.',
      'In 1 other file, “Speaker3” is mapped to Sentences.',
      'In 1 other file, “Speaker4” is mapped to Sentences.',
      'In 1 other file, “Speaker5” is mapped to Sentences.',
      'And 34 more tiers in other files.',
    ]);
    expect(lines.filter((l) => l.startsWith('In '))).toHaveLength(40 * 5);
    expect(lines.filter((l) => l.startsWith('And '))).toHaveLength(40);
  });

  it('names five of a row’s files, and all of them on Show all', async () => {
    const files = Array.from({ length: 9 }, (_, i) => ({ fileName: `f${i}.eaf` }));
    const node = { ...NODE, files: files.slice(0, 8).map((f) => f.fileName), fileCount: 8 };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({
          files,
          nodes: [node],
          roles: { [NODE.key]: ROLES.UTTERANCE },
          nearMissGroups: [],
          undecidedNearMisses: [],
        })}
        editable
      />,
    );
    const count = buttons(view.container).find((b) => b.textContent === 'in 8 of 9 files');
    await view.step(() => count.click());
    const list = () =>
      view.container.querySelector(`[id="${count.getAttribute('aria-controls')}"]`);
    expect(list().textContent).toBe('f0.eaf, f1.eaf, f2.eaf, f3.eaf, f4.eaf and 3 more Show all 8');
    await view.step(() =>
      buttons(view.container)
        .find((b) => b.textContent === 'Show all 8')
        .click(),
    );
    expect(list().textContent).toBe(
      'f0.eaf, f1.eaf, f2.eaf, f3.eaf, f4.eaf, f5.eaf, f6.eaf, f7.eaf Show the first 5',
    );
  });

  it('says once what several rows of one name and role are, with all their files', async () => {
    const files = ['a.eaf', 'b.eaf', 'c.eaf'].map((fileName) => ({ fileName }));
    const row = (key, inFiles, others) => ({
      ...NODE,
      key,
      baseName: 'gl',
      files: inFiles,
      fileCount: inFiles.length,
      others,
      otherCount: others.length,
    });
    const nodes = [
      row('gl|a', ['a.eaf'], ['gl|b', 'gl|c']),
      row('gl|b', ['b.eaf'], ['gl|a', 'gl|c']),
      row('gl|c', ['c.eaf'], ['gl|a', 'gl|b']),
    ];
    const roles = { 'gl|a': ROLES.MORPH_FIELD, 'gl|b': ROLES.OFF, 'gl|c': ROLES.OFF };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ files, nodes, roles, nearMissGroups: [], undecidedNearMisses: [] })}
        editable
      />,
    );
    const lines = [...view.container.querySelectorAll('p')].map((p) => p.textContent);
    expect(lines.filter((l) => l.startsWith('In '))).toEqual([
      'In 2 other files, “gl” is not imported.',
      'In 1 other file, “gl” is mapped to Morpheme field.',
      'In 1 other file, “gl” is not imported.',
      'In 1 other file, “gl” is mapped to Morpheme field.',
      'In 1 other file, “gl” is not imported.',
    ]);
  });
});
