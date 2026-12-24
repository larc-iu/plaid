import { StrictMode, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { GuidelineEditor } from './GuidelineEditor.jsx';

const settled = (v) => v.step(() => new Promise((r) => setTimeout(r, 50)));

it.each([
  'Plain.',
  '',
  '* a\n* b\n\n__bold__',
  '## Last',
  '| a | b |\n| - | - |\n| 1 | 22 |',
  '> quoted\n\n1. one',
  '1. one\n2. ',
  '```\ncode\n```',
])('opening %j is no edit', async (value) => {
  const onChange = vi.fn();
  const v = await renderComponent(<GuidelineEditor value={value} onChange={onChange} autoFocus />);
  await settled(v);
  expect(v.container.querySelector('.guideline-editor__doc')).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
});

it('opens in place with the toolbar under the text, and a key typed on the text at its end', async () => {
  const onChange = vi.fn();
  const v = await renderComponent(
    <GuidelineEditor
      value="Plain"
      onChange={onChange}
      inPlace
      autoFocus
      takeTyped={() => [{ text: 's' }]}
    />,
  );
  await settled(v);
  const doc = v.container.querySelector('.guideline-editor__doc');
  const bold = v.container.querySelector('button[aria-label="Bold"]');
  expect(doc.compareDocumentPosition(bold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(doc.textContent).toBe('Plains');
  expect(onChange).toHaveBeenCalledTimes(1);
});

it('has the keyboard as soon as it stands, with no frame to wait for', async () => {
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
  const v = await renderComponent(
    <StrictMode>
      <GuidelineEditor value="Plain" onChange={() => {}} autoFocus />
    </StrictMode>,
  );
  await settled(v);
  expect(document.activeElement).toBe(v.container.querySelector('.guideline-editor__doc'));
  frame.mockRestore();
  await v.unmount();
});

it('types where it is opened and leaves the keyboard where it is, for a text left meanwhile', async () => {
  const onChange = vi.fn();
  const v = await renderComponent(
    <GuidelineEditor
      value="Plain"
      onChange={onChange}
      autoFocus
      focuses={false}
      takeTyped={() => [{ text: ' *a* ' }, { text: '1. b\n2. c', pasted: true, html: '' }]}
    />,
  );
  await settled(v);
  expect(document.activeElement).toBe(document.body);
  expect(onChange.mock.lastCall[0]).toBe('Plain *a* 1. b\n\n2\\. c');
  await v.unmount();
});

it('tells an edit', async () => {
  const onChange = vi.fn();
  const v = await renderComponent(<GuidelineEditor value="* a" onChange={onChange} />);
  await settled(v);
  const doc = v.container.querySelector('.guideline-editor__doc');
  await v.step(() => doc.editor.commands.insertContentAt(2, 'x'));
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.lastCall[0]).toMatch(/^- .*x/);
});

// A character at a time, as the keyboard sends them.
const typeIn = (editor, text) => {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    if (!editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, ch))) {
      editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
    }
  }
};

it('links a typed address, and no gloss that ends like one', async () => {
  const onChange = vi.fn();
  const v = await renderComponent(<GuidelineEditor value="" onChange={onChange} />);
  await settled(v);
  const { editor } = v.container.querySelector('.guideline-editor__doc');
  await v.step(() => typeIn(editor, 'Gloss it DEM.SG or DAT.PL, see https://a.org/x now'));
  expect(onChange.mock.lastCall[0]).toBe(
    'Gloss it DEM.SG or DAT.PL, see [https://a.org/x](https://a.org/x) now',
  );
});

it('offers no table inside a table', async () => {
  const v = await renderComponent(<GuidelineEditor value="Plain" onChange={() => {}} />);
  await settled(v);
  const button = () => v.container.querySelector('button[aria-label="Table"]');
  expect(button().disabled).toBe(false);
  await v.step(() => button().click());
  expect(v.container.querySelectorAll('.guideline-editor__doc table')).toHaveLength(1);
  expect(button().disabled).toBe(true);
  // Out of the table again.
  const { editor } = v.container.querySelector('.guideline-editor__doc');
  await v.step(() => editor.commands.focus('start'));
  expect(button().disabled).toBe(editor.isActive('table'));
  await v.step(() => editor.commands.focus('end'));
  expect(editor.isActive('table')).toBe(false);
  expect(button().disabled).toBe(false);
});

it.each([
  ['www.eva.mpg.de/lingua', 'https://www.eva.mpg.de/lingua'],
  ['x.org:8080/a', 'https://x.org:8080/a'],
  ['a@x.org', 'mailto:a@x.org'],
  ['http://x.org', 'http://x.org'],
  ['#/projects', '#/projects'],
])('links %s to %s', async (typed, href) => {
  const onChange = vi.fn();
  const v = await renderComponent(<GuidelineEditor value="rules" onChange={onChange} />);
  await settled(v);
  await v.step(() =>
    v.container.querySelector('.guideline-editor__doc').editor.commands.selectAll(),
  );
  await v.step(() => v.container.querySelector('button[aria-label="Link"]').click());
  const box = document.querySelector('input[aria-label="Address"]');
  await v.step(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, typed);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await v.step(() =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Apply').click(),
  );
  expect(onChange.mock.lastCall[0].trim()).toBe(`[rules](${href})`);
  await v.unmount();
});

it('tells a list without the empty line that stands after it', async () => {
  const onChange = vi.fn();
  const v = await renderComponent(<GuidelineEditor value="- a" onChange={onChange} />);
  await settled(v);
  const doc = v.container.querySelector('.guideline-editor__doc');
  await v.step(() => doc.editor.commands.insertContentAt(3, 'x'));
  expect(onChange).toHaveBeenLastCalledWith('- xa');
});

it('gives the keyboard to the view switched to, at its end', async () => {
  const Body = () => {
    const [value, setValue] = useState('Plain');
    return <GuidelineEditor value={value} onChange={setValue} />;
  };
  const v = await renderComponent(<Body />);
  await settled(v);
  const button = (name) =>
    [...v.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
  await v.step(() => button('Markdown').click());
  const box = v.container.querySelector('textarea');
  expect(document.activeElement).toBe(box);
  expect(box.selectionStart).toBe('Plain'.length);
  await v.step(() => button('Rich text').click());
  await settled(v);
  expect(document.activeElement.className).toContain('guideline-editor__doc');
});

// A slow machine draws its next frame long after the next keys.
it.each([
  ['a text put in', (v, insert) => insert('{q1}')],
  ['a button', (v) => v.container.querySelector('button[aria-label="Bold"]').click()],
])('has the keyboard again at once after %s', async (_, act) => {
  const insertRef = { current: null };
  const v = await renderComponent(
    <>
      <GuidelineEditor value="Plain" onChange={() => {}} autoFocus insertRef={insertRef} />
      <input />
    </>,
  );
  await settled(v);
  await v.step(() => v.container.querySelector('input').focus());
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
  await v.step(() => act(v, (text) => insertRef.current(text)));
  const doc = v.container.querySelector('.guideline-editor__doc');
  expect(document.activeElement).toBe(doc);
  await v.step(() => typeIn(doc.editor, 'x'));
  expect(doc.textContent).toMatch(/^Plain(\{q1\})?x$/);
  frame.mockRestore();
  await v.unmount();
});

it('has the keyboard at once in the view switched back to', async () => {
  const v = await renderComponent(<GuidelineEditor value="Plain" onChange={() => {}} />);
  await settled(v);
  const button = (name) =>
    [...v.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
  await v.step(() => button('Markdown').click());
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
  await v.step(() => button('Rich text').click());
  const doc = v.container.querySelector('.guideline-editor__doc');
  expect(document.activeElement).toBe(doc);
  expect(doc.editor.state.selection.from).toBe('Plain'.length + 1);
  frame.mockRestore();
  await v.unmount();
});
