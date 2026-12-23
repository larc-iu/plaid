import { useState } from 'react';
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
    <GuidelineEditor value="Plain" onChange={onChange} inPlace autoFocus typed="s" />,
  );
  await settled(v);
  const doc = v.container.querySelector('.guideline-editor__doc');
  const bold = v.container.querySelector('button[aria-label="Bold"]');
  expect(doc.compareDocumentPosition(bold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(doc.textContent).toBe('Plains');
  expect(onChange).toHaveBeenCalledTimes(1);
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
