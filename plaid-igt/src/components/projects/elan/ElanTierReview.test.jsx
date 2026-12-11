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
        batch={batchWith({ nearMissGroups: [parents], undecidedNearMisses: [parents] })}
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
        batch={batchWith({ nearMissGroups: [types], undecidedNearMisses: [types] })}
        editable
      />,
    );
    expect(view.container.textContent).toContain('ELAN gives them different types');
  });

  it('says to merge the parents first when they are a pair that can be (REV-HFM-8)', async () => {
    const first = { ...PAIR, mergeable: false, parentsDiffer: true, mergeFirst: true };
    view = await renderComponent(
      <ElanTierReview
        batch={batchWith({ nearMissGroups: [first], undecidedNearMisses: [first] })}
        editable
      />,
    );
    expect(view.container.textContent).toContain(
      'differ only in case, but their parent tiers differ. Merge those first.',
    );
    expect(view.container.textContent).not.toContain('cannot be merged');
  });
});

describe('a batch whose files fall into several tier trees', () => {
  it('names the other spellings of a row and the files it is in', async () => {
    const sentences = { ...NODE, aliases: ['A_phrase-segnum-en'], fileCount: 3 };
    const only = {
      ...NODE,
      key: 'gls',
      baseName: 'A_phrase-gls-qaa-x-dim',
      aliases: [],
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
    expect(text).toContain('Phrase / A_phrase-segnum-en');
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
    await view.step(() => count.click());
    expect(text()).toContain('a.eaf, b.eaf, c.eaf');
    expect(count.getAttribute('aria-expanded')).toBe('true');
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
