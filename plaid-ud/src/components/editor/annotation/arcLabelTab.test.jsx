import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { type, press } from '../../../test/keyboard.js';
import { SentenceRow } from './SentenceRow.jsx';
import { EditorSessionContext } from './editorSession.js';

// Tab in a label's editor commits and opens the next label of the row, and the
// row wraps. In a row of one label, the tree of a one-word sentence or an
// enhanced band with one extra edge, the next label is the same one: the
// editor stayed open with its one commit spent, so Enter, Escape, Tab and a
// click elsewhere all did nothing, and a fresh mount showed no editor.

vi.mock('../../../utils/feedback.jsx', () => ({ notifyWarning: vi.fn() }));

const word = (id, form, begin) => ({
  token: { id, begin, end: begin + form.length, metadata: {} },
  tokenForm: form,
  wordForm: form,
  word: null,
  form: null,
  lemma: { id: `${id}-l`, value: form, metadata: {} },
  xpos: null,
  upos: null,
  feats: [],
  spanIds: { form: null, lemma: `${id}-l`, upos: null, xpos: null, features: [] },
  tokenIndex: 1,
});

const session = (onRelationUpdate) => ({
  isReadOnly: false,
  onAnnotationUpdate: vi.fn(),
  onRelationCreate: vi.fn(),
  onRelationUpdate,
  onRelationDelete: vi.fn(),
  onEnhancedRelationCreate: vi.fn(),
  onRelationSuppress: vi.fn(),
  onToggleField: vi.fn(),
  visibleFields: { lemma: true, xpos: false, upos: false, feats: false },
  vocab: {},
  validators: {},
  descriptions: {},
  colors: {},
  reviewable: () => false,
  textDirection: 'ltr',
});

const lemma = (id) => ({ id: `${id}-l`, tokens: [id] });

const mount = (sentenceData, onRelationUpdate) =>
  renderComponent(
    <EditorSessionContext.Provider value={session(onRelationUpdate)}>
      <SentenceRow sentenceData={sentenceData} totalTokensBefore={0} sentenceIndex={0} />
    </EditorSessionContext.Provider>,
  );

// The tree draws its labels once the words have been measured, a moment after
// they are.
const drawn = (view) => view.step(() => new Promise((resolve) => setTimeout(resolve, 150)));

const tabOut = async (view, label) => {
  await view.step(async () => label.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  const input = view.container.querySelector('.deprel-edit input');
  expect(input).not.toBe(null);
  await view.step(async () => type(input, 'obj'));
  await view.step(async () => press(input, 'Tab'));
};

describe('Tab in the editor of the only label of a row', () => {
  it('commits and closes the editor in a tree of one relation', async () => {
    const onRelationUpdate = vi.fn();
    const view = await mount(
      {
        id: 's1',
        tokens: [word('t1', 'Yes', 0)],
        relations: [{ id: 'r1', source: 't1-l', target: 't1-l', value: 'root' }],
        enhancedRelations: [],
        lemmaSpans: [lemma('t1')],
        sentenceToken: null,
      },
      onRelationUpdate,
    );
    await drawn(view);
    await tabOut(
      view,
      view.container.querySelector('.dependency-tree-container text.tree-deprel-text'),
    );
    expect(onRelationUpdate).toHaveBeenCalledWith('r1', 'obj');
    expect(view.container.querySelector('.deprel-edit')).toBe(null);
    await view.unmount();
  });

  it('commits and closes the editor in an enhanced band of one extra edge', async () => {
    const onRelationUpdate = vi.fn();
    const view = await mount(
      {
        id: 's1',
        tokens: [word('t1', 'they', 0), word('t2', 'run', 5)],
        relations: [
          { id: 'r1', source: 't2-l', target: 't2-l', value: 'root' },
          { id: 'r2', source: 't2-l', target: 't1-l', value: 'nsubj' },
        ],
        enhancedRelations: [{ id: 'e1', source: 't1-l', target: 't2-l', value: 'dep' }],
        lemmaSpans: [lemma('t1'), lemma('t2')],
        sentenceToken: null,
      },
      onRelationUpdate,
    );
    await drawn(view);
    await tabOut(view, view.container.querySelector('svg.enhanced-arcs text.tree-deprel-text'));
    expect(onRelationUpdate).toHaveBeenCalledWith('e1', 'obj');
    expect(view.container.querySelector('.deprel-edit')).toBe(null);
    await view.unmount();
  });
});
