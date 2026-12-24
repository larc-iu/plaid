import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { type, focus, blur, press } from '../../../test/keyboard.js';
import { DeprelEditor } from './DeprelEditor.jsx';
import { EditorSessionContext } from './editorSession.js';

// The second argument of onCommit / onTab is the provenance question: did the
// annotator put this label here, or did they only pass through? Re-entering a
// parser's own label is a confirmation of it; tabbing across the sentence is
// not, and a tree full of parser labels must not be verified wholesale by
// someone walking it.
//
// `pristine` cannot answer that question, because it also drives the list:
// every focus reopens the list and so resets it. The same conflation in the
// grid's cells meant that opening the precedent list on a machine value and
// pressing Escape verified it (e2e/precedent.spec.js), which is what `typedRef`
// was split out for there.

const RELATION = { id: 'r1', value: 'nsubj', metadata: { prov: 'inferred' } };
const VOCAB = ['nsubj', 'obj', 'obl', 'det'];

// The editor reads the DEPREL vocabulary, its rule and its glosses off the
// grid's session, the way every cell reads its own field's.
const mount = ({ session, ...props } = {}) =>
  renderComponent(
    <EditorSessionContext.Provider value={{ vocab: { deprel: VOCAB }, ...session }}>
      <DeprelEditor
        relation={RELATION}
        onCommit={() => {}}
        onCancel={() => {}}
        onDelete={() => {}}
        onTab={() => {}}
        {...props}
      />
    </EditorSessionContext.Provider>,
  );

describe('DeprelEditor', () => {
  it('confirms nothing when the label is only passed through', async () => {
    const onCommit = vi.fn();
    const { container, step, unmount } = await mount({ onCommit });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => blur(input));

    expect(onCommit).toHaveBeenCalledWith('nsubj', false);
    await unmount();
  });

  it('reports a re-typed label as typed, so the machine guess is confirmed', async () => {
    const onCommit = vi.fn();
    const { container, step, unmount } = await mount({ onCommit });
    const input = all(container, 'input')[0];

    await step(async () => type(input, 'nsubj'));
    await step(async () => blur(input));

    expect(onCommit).toHaveBeenCalledWith('nsubj', true);
    await unmount();
  });

  it('does not forget what was typed when focus returns to the input', async () => {
    // The split itself. A focus is not an arrival: the editor mounts once per
    // edit, so anything typed before a later focus is still the annotator's.
    const onCommit = vi.fn();
    const { container, step, unmount } = await mount({ onCommit });
    const input = all(container, 'input')[0];

    await step(async () => type(input, 'nsubj'));
    await step(async () => focus(input));
    await step(async () => blur(input));

    expect(onCommit).toHaveBeenCalledWith('nsubj', true);
    await unmount();
  });

  it('tabs through an untouched label without writing to it', async () => {
    const onTab = vi.fn();
    const { container, step, unmount } = await mount({ onTab });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => press(input, 'Tab'));

    expect(onTab).toHaveBeenCalledWith('nsubj', false, false);
    await unmount();
  });

  it('refuses an off-list value only when something is being committed', async () => {
    // A closed vocabulary must not warn about a label nobody touched: that is
    // one toast per label as you tab across a parsed sentence.
    const validate = vi.fn(() => 'obl:tmod is not in the list.');
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const { container, step, unmount } = await mount({
      relation: { id: 'r2', value: 'obl:tmod', metadata: {} },
      session: { validators: { deprel: validate } },
      onCommit,
      onCancel,
    });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => blur(input));

    expect(validate).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledWith('obl:tmod', false);
    expect(onCancel).not.toHaveBeenCalled();
    await unmount();
  });

  // A deprel subtype is typed with Shift down for its colon, so the delete
  // chord is live only until something has been typed.
  it('deletes on Shift+Backspace while the label is as it opened', async () => {
    const onDelete = vi.fn();
    const { container, step, unmount } = await mount({ onDelete });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => press(input, 'Backspace', { shiftKey: true }));

    expect(onDelete).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('reads Shift+Backspace as a Backspace once something has been typed', async () => {
    const onDelete = vi.fn();
    const { container, step, unmount } = await mount({ onDelete });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => type(input, 'nmod:'));
    await step(async () => press(input, 'Backspace', { shiftKey: true }));
    await step(async () => press(input, 'Delete', { shiftKey: true }));

    expect(onDelete).not.toHaveBeenCalled();
    await unmount();
  });

  // An emptied label names no relation. Enter on it must not take the list's
  // first one (it stored `acl`), and must not delete the relation either: the
  // label arrives selected, so one Backspace, Delete, a typed space or an empty
  // paste empties it. Enter then does what Tab and clicking away do there, and
  // the label stays. Deleting is the bin's and Shift+Backspace's.
  const clear = (input) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('cancels on Enter once the label has been emptied, and deletes nothing', async () => {
    const onCommit = vi.fn();
    const onDelete = vi.fn();
    const onCancel = vi.fn();
    const { container, step, unmount } = await mount({ onCommit, onDelete, onCancel });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => clear(input));
    await step(async () => press(input, 'Enter'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('cancels on Enter on a label emptied by a typed space', async () => {
    const onCommit = vi.fn();
    const onDelete = vi.fn();
    const onCancel = vi.fn();
    const { container, step, unmount } = await mount({ onCommit, onDelete, onCancel });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => type(input, ' '));
    await step(async () => press(input, 'Enter'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('cancels on Enter after a label is typed and erased again', async () => {
    const onCommit = vi.fn();
    const onDelete = vi.fn();
    const onCancel = vi.fn();
    const { container, step, unmount } = await mount({ onCommit, onDelete, onCancel });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => type(input, 'ob'));
    await step(async () => clear(input));
    await step(async () => press(input, 'Enter'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('never stores the first option on Enter on an emptied relabel', async () => {
    // A relabel being typed has no bin, and an emptied one cancels too.
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const { container, step, unmount } = await mount({ onCommit, onCancel, onDelete: undefined });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => type(input, 'nm'));
    await step(async () => clear(input));
    await step(async () => press(input, 'Enter'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('takes the option the arrows picked on an emptied label', async () => {
    const onCommit = vi.fn();
    const onDelete = vi.fn();
    const { container, step, unmount } = await mount({ onCommit, onDelete });
    const input = all(container, 'input')[0];

    await step(async () => focus(input));
    await step(async () => clear(input));
    await step(async () => press(input, 'ArrowDown'));
    await step(async () => press(input, 'ArrowDown'));
    await step(async () => press(input, 'Enter'));

    expect(onCommit).toHaveBeenCalledWith('obj', true);
    expect(onDelete).not.toHaveBeenCalled();
    await unmount();
  });

  // The page can be busy as the editor opens, and the first keys then come
  // before any timer. A select left to a timer took the letters typed so far,
  // and the next one replaced them: "xcomp" was saved as "mp".
  it('selects the label as it opens, and nothing typed after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    onTestFinished(() => vi.useRealTimers());
    const { container, step, unmount } = await mount();
    const input = all(container, 'input')[0];
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'nsubj'.length]);

    const select = vi.spyOn(input, 'select');
    await step(async () => type(input, 'xco'));
    await step(async () => vi.runAllTimers());
    expect(select).not.toHaveBeenCalled();
    await unmount();
  });

  // Chromium's select() focuses the input, so one that comes after the caret
  // has left pulls it back (see EditableCell.arrival).
  it('never selects the label once the caret has left it', async () => {
    const { container, step, unmount } = await mount();
    const input = all(container, 'input')[0];
    const elsewhere = document.createElement('input');
    document.body.appendChild(elsewhere);
    // The editor takes the caret when it opens, so leave it first and come back.
    elsewhere.focus();
    const select = vi.spyOn(input, 'select');

    await step(async () => {
      input.focus();
      elsewhere.focus();
      select.mockClear();
    });
    await step(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(document.activeElement).toBe(elsewhere);
    expect(select).not.toHaveBeenCalled();
    elsewhere.remove();
    await unmount();
  });
});
