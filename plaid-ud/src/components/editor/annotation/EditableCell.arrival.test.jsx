import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { press, type } from '../../../test/keyboard.js';
import { EditableCell } from './EditableCell.jsx';
import { EditorSessionContext } from './editorSession.js';

// A cell selects its text on arrival, one tick after the focus. In Chromium
// `select()` also FOCUSES the input, so a select that fires after the caret has
// already moved on pulls the caret back. The cell it came back to arrives
// again and asks for another select, the cell it left does the same, and the
// two take the caret from each other until something else intervenes. The
// review sweep (Ctrl/Cmd+Shift+Down) moves the caret twice inside that tick on
// a busy page.

const SESSION = { isReadOnly: false, onAnnotationUpdate: () => Promise.resolve() };

const cell = (tokenId, field, value = 'x') => (
  <EditableCell
    value={value}
    tokenId={tokenId}
    tokenIndex={0}
    field={field}
    tokenForm="x"
    tabOrder={1}
    columnWidth={80}
  />
);

describe('EditableCell select on arrival', () => {
  for (const field of ['lemma', 'upos']) {
    it(`never selects a ${field} cell the caret has already left`, async () => {
      const { container, step, unmount } = await renderComponent(
        <EditorSessionContext.Provider value={{ ...SESSION, vocab: { upos: ['NOUN'] } }}>
          {cell('a', field)}
          {cell('b', field)}
        </EditorSessionContext.Provider>,
      );
      const [a, b] = all(container, 'input');
      const selectA = vi.spyOn(a, 'select');

      // Arrive in `a` and leave it for `b` before a's deferred select has run.
      await step(async () => {
        a.focus();
        b.focus();
      });
      await step(() => new Promise((resolve) => setTimeout(resolve, 20)));

      expect(document.activeElement).toBe(b);
      expect(selectA).not.toHaveBeenCalled();
      await unmount();
    });

    // The select waits a tick so that a click's own caret placement cannot undo
    // it, and a busy page can make that tick long. A key pressed inside it
    // still has to replace the value, not go in where the click left the caret
    // ("dog" typed into "do|g" arrived as "dodogg").
    it(`selects a ${field} cell before the first key pressed on arrival`, async () => {
      const { container, step, unmount } = await renderComponent(
        <EditorSessionContext.Provider value={{ ...SESSION, vocab: { upos: ['NOUN'] } }}>
          {cell('a', field)}
        </EditorSessionContext.Provider>,
      );
      const [a] = all(container, 'input');

      await step(async () => {
        a.focus();
        a.setSelectionRange(1, 1);
        press(a, 'd');
        expect([a.selectionStart, a.selectionEnd]).toEqual([0, a.value.length]);
      });
      await unmount();
    });

    // The press that places the caret came before the first press's select,
    // which then took the whole value, and the next key replaced it.
    it(`keeps the caret a second press places in a ${field} cell`, async () => {
      const { container, step, unmount } = await renderComponent(
        <EditorSessionContext.Provider value={{ ...SESSION, vocab: { upos: ['NOUN'] } }}>
          {cell('a', field, 'dog')}
        </EditorSessionContext.Provider>,
      );
      const [a] = all(container, 'input');
      await step(async () => {
        a.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        a.focus();
        a.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        a.setSelectionRange(1, 1);
      });
      await step(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect([a.selectionStart, a.selectionEnd]).toEqual([1, 1]);
      await unmount();
    });

    // Backspace took one letter out of the middle of the value, a paste and an
    // input method went in there, and leaving the cell saved the mixture.
    for (const [what, act] of [
      ['Backspace', (el) => press(el, 'Backspace')],
      ['Delete', (el) => press(el, 'Delete')],
      ['a paste', (el) => el.dispatchEvent(new Event('paste', { bubbles: true }))],
      [
        'an input method',
        (el) => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
      ],
    ]) {
      it(`selects a ${field} cell before ${what} on arrival`, async () => {
        const { container, step, unmount } = await renderComponent(
          <EditorSessionContext.Provider value={{ ...SESSION, vocab: { upos: ['NOUN'] } }}>
            {cell('a', field, 'dog')}
          </EditorSessionContext.Provider>,
        );
        const [a] = all(container, 'input');

        await step(async () => {
          a.focus();
          a.setSelectionRange(1, 1);
          act(a);
          expect([a.selectionStart, a.selectionEnd]).toEqual([0, 'dog'.length]);
        });
        await unmount();
      });
    }
  }
});

// The answer to Alt+Down is a query away. A LEMMA cell becomes a list to show
// it, which takes the caret, so an answer that comes late must not.
describe('an answer to Alt+Down that comes late', () => {
  const ask = async (then) => {
    let answer;
    const onPrecedent = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    const view = await renderComponent(
      <EditorSessionContext.Provider value={SESSION}>
        {React.cloneElement(cell('a', 'lemma'), { onPrecedent })}
        {cell('b', 'lemma')}
      </EditorSessionContext.Provider>,
    );
    const inputs = () => all(view.container, 'input');
    await view.step(async () => inputs()[0].focus());
    await view.step(async () => press(inputs()[0], 'ArrowDown', { altKey: true }));
    await view.step(async () => then(inputs()));
    await view.step(async () => answer([{ value: 'go', count: 3 }]));
    return { ...view, inputs, options: () => all(document, '[role="option"]').length };
  };

  it('is shown while the caret is still in the cell', async () => {
    const view = await ask(() => {});
    expect(document.activeElement).toBe(view.inputs()[0]);
    expect(view.options()).toBe(1);
  });

  it('leaves the caret in the cell it has gone on to', async () => {
    const view = await ask(([, b]) => b.focus());
    expect(document.activeElement).toBe(view.inputs()[1]);
    expect(view.options()).toBe(0);
  });

  it('is dropped once something has been typed', async () => {
    const view = await ask(([a]) => type(a, 'r'));
    expect(view.options()).toBe(0);
    expect(view.inputs()[0].value).toBe('r');
  });
});
