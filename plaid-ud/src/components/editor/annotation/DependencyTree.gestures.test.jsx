import { createRef } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { type, press, blur } from '../../../test/keyboard.js';
import { DependencyTree } from './DependencyTree.jsx';
import { EditorSessionContext } from './editorSession.js';
import { computeArcLayout } from '../../../utils/arcLayout.js';

// What the tree's mouse gestures write, over words at places the test gives.
// Nothing is laid out here, so the overlay's own corner is at 0,0 and a
// pointer's clientX and clientY are the overlay's coordinates.

vi.mock('../../../utils/feedback.jsx', () => ({ notifyWarning: vi.fn() }));

const rel = (id, source, target, value) => ({
  id,
  source: `${source}-l`,
  target: `${target}-l`,
  value,
  metadata: {},
});

const mount = async ({ words, relations, session = {}, onEnterLowerBand }) => {
  const indexById = new Map(words.map((w, i) => [`${w.id}-l`, i]));
  const handlers = {
    onRelationCreate: vi.fn(),
    onRelationUpdate: vi.fn(),
    onRelationDelete: vi.fn(),
    onEnhancedRelationCreate: vi.fn(),
    onRelationSuppress: vi.fn(),
  };
  const treeRef = createRef();
  const tokens = words.map((w) => ({ id: w.id }));
  const tokenPositions = words.map((w, index) => ({
    token: { id: w.id },
    x: w.x,
    y: 0,
    width: w.width ?? 40,
    height: 20,
    form: w.id,
    lemmaSpanId: `${w.id}-l`,
    index,
  }));
  const tree = (rels) => (
    <EditorSessionContext.Provider
      value={{ vocab: {}, validators: {}, descriptions: {}, colors: {}, ...handlers, ...session }}
    >
      <DependencyTree
        ref={treeRef}
        tokens={tokens}
        relations={rels}
        enhancedRelations={[]}
        tokenPositions={tokenPositions}
        arcLayout={computeArcLayout(rels, indexById)}
        onEnterLowerBand={onEnterLowerBand}
      />
    </EditorSessionContext.Provider>
  );
  const view = await renderComponent(tree(relations));
  // The labels are drawn once the words have been measured, a moment later.
  await view.step(() => new Promise((resolve) => setTimeout(resolve, 150)));
  const wordY = computeArcLayout(relations, indexById).treeHeight - 30;
  const mouse = (target, kind, x, y, init) =>
    view.step(async () =>
      target.dispatchEvent(
        new MouseEvent(kind, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          buttons: 1,
          ...init,
        }),
      ),
    );
  return {
    ...view,
    ...handlers,
    treeRef,
    wordY,
    mouse,
    redraw: (rels) => view.rerender(tree(rels)),
    word: (i) => all(view.container, '.tree-token-area')[i],
    rootBar: () => view.container.querySelector('rect[class*="tree-root-rect"]'),
    label: (i) => all(view.container, 'text.tree-deprel-text')[i],
    dragging: () => Boolean(view.container.querySelector('.tree-drag-arc')),
  };
};

const WORDS = [
  { id: 'dogs', x: 100 },
  { id: 'chase', x: 200 },
  { id: 'cats', x: 300 },
];
const RELATIONS = [
  rel('r0', 'chase', 'chase', 'root'),
  rel('r1', 'chase', 'dogs', 'nsubj'),
  rel('r2', 'chase', 'cats', 'obj'),
];

describe('a label typed and left by a press in the tree', () => {
  const typed = async (tree, value) => {
    await tree.mouse(tree.label(1), 'click', 0, 0);
    const input = tree.container.querySelector('.deprel-edit input');
    input.focus();
    if (value) await tree.step(async () => type(input, value));
  };

  it('is saved when the press is on a word', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await typed(tree, 'csubj');
    await tree.mouse(tree.word(2), 'mousedown', 300, tree.wordY);
    expect(tree.onRelationUpdate.mock.calls).toEqual([['r1', 'csubj']]);
    expect(tree.container.querySelector('.deprel-edit')).toBe(null);
    expect(tree.dragging()).toBe(false);
  });

  it('is saved when the press is on the ROOT bar', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await typed(tree, 'csubj');
    await tree.mouse(tree.rootBar(), 'mousedown', 300, 30);
    expect(tree.onRelationUpdate.mock.calls).toEqual([['r1', 'csubj']]);
    expect(tree.container.querySelector('.deprel-edit')).toBe(null);
  });

  it('writes nothing when nothing was typed', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await typed(tree, null);
    await tree.mouse(tree.word(2), 'mousedown', 300, tree.wordY);
    expect(tree.onRelationUpdate).not.toHaveBeenCalled();
    expect(tree.container.querySelector('.deprel-edit')).toBe(null);
  });
});

describe('the button that draws an arc', () => {
  it('is the main one: a right press on a word or the ROOT bar starts nothing', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await tree.mouse(tree.word(0), 'mousedown', 100, tree.wordY, { button: 2, buttons: 2 });
    await tree.mouse(tree.word(2), 'mouseup', 300, tree.wordY, { button: 0, buttons: 0 });
    await tree.mouse(tree.rootBar(), 'mousedown', 100, 30, { button: 2, buttons: 2 });
    await tree.mouse(tree.word(2), 'mouseup', 300, tree.wordY, { button: 0, buttons: 0 });
    expect(tree.onRelationCreate).not.toHaveBeenCalled();
  });

  it('ends the drag when it turns out to be up already', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    // Ctrl+click on a Mac: a press of the main button whose release goes to
    // the browser's own menu.
    await tree.mouse(tree.word(0), 'mousedown', 100, tree.wordY, { ctrlKey: true });
    await tree.mouse(window, 'mousemove', 200, tree.wordY, { buttons: 0 });
    expect(tree.dragging()).toBe(false);
    await tree.mouse(tree.word(2), 'mouseup', 300, tree.wordY, { buttons: 0 });
    expect(tree.onRelationCreate).not.toHaveBeenCalled();
    expect(tree.onEnhancedRelationCreate).not.toHaveBeenCalled();
  });

  it('still draws an arc from one word to another', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await tree.mouse(tree.word(0), 'mousedown', 100, tree.wordY);
    await tree.mouse(window, 'mousemove', 200, tree.wordY);
    expect(tree.dragging()).toBe(true);
    await tree.mouse(tree.word(2), 'mouseup', 300, tree.wordY, { buttons: 0 });
    expect(tree.onRelationCreate.mock.calls).toEqual([['dogs-l', 'cats-l', 'obj']]);
  });
});

describe('an enhanced arc let go above the ROOT bar', () => {
  it('makes the root it is drawn as', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await tree.mouse(tree.word(0), 'mousedown', 100, tree.wordY, { ctrlKey: true });
    await tree.mouse(window, 'mousemove', 100, 5, { ctrlKey: true });
    await tree.mouse(window, 'mouseup', 100, 5, { ctrlKey: true, buttons: 0 });
    expect(tree.onEnhancedRelationCreate.mock.calls).toEqual([['dogs-l', 'dogs-l', 'root']]);
  });
});

describe('Ctrl+D after the selected label is gone', () => {
  it('enters the labels of the tree, not the band under the words', async () => {
    const onEnterLowerBand = vi.fn(() => true);
    const tree = await mount({ words: WORDS, relations: RELATIONS, onEnterLowerBand });
    await tree.step(async () => tree.treeRef.current.focusRelationForToken('dogs'));
    expect(document.activeElement.textContent).toBe('nsubj');
    // A new head for the word: another relation in the old one's place.
    await tree.redraw([RELATIONS[0], rel('r9', 'cats', 'dogs', 'nsubj'), RELATIONS[2]]);
    document.activeElement?.blur?.();
    await tree.step(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true })),
    );
    expect(onEnterLowerBand).not.toHaveBeenCalled();
    expect(document.activeElement.classList.contains('tree-deprel-text')).toBe(true);
  });
});

// в and у are what the D and E keys type on a Russian keyboard.
describe('the shortcuts on a keyboard without Latin letters', () => {
  const session = { enhancedDeps: true, canEnhance: true };
  const onKey = (key, code) =>
    new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true });

  it('goes to the labels and on to the band with Ctrl+D', async () => {
    const onEnterLowerBand = vi.fn(() => true);
    const tree = await mount({ words: WORDS, relations: RELATIONS, onEnterLowerBand });
    await tree.step(async () => document.dispatchEvent(onKey('в', 'KeyD')));
    expect(document.activeElement.classList.contains('tree-deprel-text')).toBe(true);
    await tree.step(async () => document.activeElement.dispatchEvent(onKey('в', 'KeyD')));
    expect(onEnterLowerBand).toHaveBeenCalledTimes(1);
  });

  it('takes Ctrl+E on a label', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS, session });
    await tree.step(async () => tree.treeRef.current.focusRelationForToken('dogs'));
    const e = onKey('у', 'KeyE');
    await tree.step(async () => document.activeElement.dispatchEvent(e));
    expect(e.defaultPrevented).toBe(true);
  });
});

describe('a press where the reach of two words overlaps', () => {
  // The wide word's box is painted last, so it is on top 20px right of the
  // short word, which is the nearer.
  const words = [
    { id: 'a', x: 100, width: 24 },
    { id: 'wide', x: 228, width: 184 },
  ];

  it('writes nothing when it is a plain click', async () => {
    const tree = await mount({ words, relations: [rel('r0', 'a', 'a', 'root')] });
    await tree.mouse(tree.word(1), 'mousedown', 120, tree.wordY);
    await tree.mouse(tree.word(1), 'mouseup', 120, tree.wordY, { buttons: 0 });
    expect(tree.onRelationCreate).not.toHaveBeenCalled();
  });
});

describe('the walk through the labels of a right-to-left sentence', () => {
  // The first word is the rightmost.
  const words = [
    { id: 'dogs', x: 300 },
    { id: 'chase', x: 200 },
    { id: 'cats', x: 100 },
  ];
  const tree = () =>
    mount({ words, relations: RELATIONS, session: { textDirection: 'rtl' } }).then(async (view) => {
      await view.step(async () =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true })),
      );
      return view;
    });
  const key = (view, name, init) =>
    view.step(async () => press(document.activeElement, name, init));
  const at = () => document.activeElement.textContent;

  it('begins at the first word and goes on by Tab', async () => {
    const view = await tree();
    expect(at()).toBe('nsubj');
    await key(view, 'Tab');
    expect(at()).toBe('root');
    await key(view, 'Tab', { shiftKey: true });
    expect(at()).toBe('nsubj');
  });

  it('follows the arrow keys the way they point', async () => {
    const view = await tree();
    await key(view, 'ArrowLeft');
    expect(at()).toBe('root');
    await key(view, 'ArrowRight');
    expect(at()).toBe('nsubj');
  });
});

describe('a label someone else changed while its editor was open', () => {
  it('is kept when the editor is left with nothing typed', async () => {
    const tree = await mount({ words: WORDS, relations: RELATIONS });
    await tree.mouse(tree.label(1), 'click', 0, 0);
    await tree.redraw([RELATIONS[0], rel('r1', 'chase', 'dogs', 'csubj'), RELATIONS[2]]);
    const input = tree.container.querySelector('.deprel-edit input');
    expect(input.value).toBe('nsubj');
    await tree.step(async () => blur(input));
    expect(tree.onRelationUpdate).not.toHaveBeenCalled();
  });
});
