import { useRef } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { EditableCell } from '../annotation/EditableCell.jsx';
import { EditorSessionContext } from '../annotation/editorSession.js';
import { useGridTab } from './useGridTab.js';

// Enter saves a cell by leaving it, so the Tab after it is pressed on the
// page's body. It goes on along the row, as it would have from the cell.

const SESSION = {
  isReadOnly: false,
  onAnnotationUpdate: () => Promise.resolve(),
  vocab: { upos: ['DET', 'NOUN'] },
};

// Two words, drawn column by column, walked row by row.
const Grid = () => {
  const ref = useRef(null);
  const onKeyDown = useGridTab(ref);
  const cell = (tokenId, field, tabOrder) => (
    <EditableCell
      value=""
      tokenId={tokenId}
      tokenIndex={0}
      field={field}
      tokenForm="x"
      tabOrder={tabOrder}
      columnWidth={80}
    />
  );
  return (
    <EditorSessionContext.Provider value={SESSION}>
      <div ref={ref} onKeyDown={onKeyDown}>
        <div>
          {cell('w1', 'lemma', 1)}
          {cell('w1', 'upos', 3)}
        </div>
        <div>
          {cell('w2', 'lemma', 2)}
          {cell('w2', 'upos', 4)}
        </div>
      </div>
    </EditorSessionContext.Provider>
  );
};

const mount = async () => {
  const view = await renderComponent(<Grid />);
  const press = async (key, init) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await view.step(async () => document.activeElement.dispatchEvent(event));
    return event;
  };
  const at = (id) => view.step(async () => view.container.querySelector(`#${id}`).focus());
  return { ...view, press, at, focused: () => document.activeElement?.id || null };
};

vi.mock('../../../utils/feedback.jsx', () => ({ notifyWarning: vi.fn() }));

describe('Tab after a key that left the cell', () => {
  for (const key of ['Enter', 'Escape']) {
    it(`goes on along the row after ${key}`, async () => {
      const view = await mount();
      await view.at('w1-upos');
      await view.press(key);
      expect(view.focused()).toBe(null);
      await view.press('Tab');
      expect(view.focused()).toBe('w2-upos');
      await view.press(key);
      await view.press('Tab', { shiftKey: true });
      expect(view.focused()).toBe('w1-upos');
    });
  }

  it('still goes on from the cell the caret is in', async () => {
    const view = await mount();
    await view.at('w1-lemma');
    await view.press('Tab');
    expect(view.focused()).toBe('w2-lemma');
  });

  it('is the browser’s own after the mouse was pressed elsewhere', async () => {
    const view = await mount();
    await view.at('w1-upos');
    await view.press('Enter');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect((await view.press('Tab')).defaultPrevented).toBe(false);
    expect(view.focused()).toBe(null);
  });

  it('is the browser’s own past the last cell', async () => {
    const view = await mount();
    await view.at('w2-upos');
    await view.press('Enter');
    expect((await view.press('Tab')).defaultPrevented).toBe(false);
    expect(all(view.container, 'input').length).toBe(4);
  });
});
