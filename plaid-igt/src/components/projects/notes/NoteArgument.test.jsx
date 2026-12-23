// What is typed between the press that opens a text and the editor's standing.

import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { lazyNamed } from '@ui/lib/lazyNamed';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { NoteArgument } from './NoteArgument.jsx';

const editor = vi.hoisted(() => ({ now: null }));
vi.mock('./noteEditor.js', () => ({ editorNow: () => editor.now }));

let arrive;
beforeEach(() => {
  const module = new Promise((resolve) => {
    arrive = async () => resolve(await import('@ui/components/guidelines/GuidelineEditor.jsx'));
  });
  editor.now = lazyNamed(() => module, 'GuidelineEditor');
});

const open = async (first, how = {}) => {
  const stored = { value: first };
  const page = {
    readHandle: () => ({}),
    projectId: 'p1',
    leave: () => {},
    insert: { current: null },
    noteNow: () => ({ claims: [], loose: { searches: [], examples: [] } }),
  };
  const Note = () => {
    const [value, setValue] = useState(first);
    const [writing, setWriting] = useState(how);
    stored.value = value;
    stored.replace = setValue;
    return (
      <NoteArgument
        id="a"
        label="Edit text"
        value={value}
        writing={writing}
        page={page}
        onWrite={setWriting}
        onChange={setValue}
      />
    );
  };
  const view = await renderComponent(<Note />);
  const doc = () => view.container.querySelector('.guideline-editor__doc');
  // As the keyboard does, on what has it.
  const type = (typed) =>
    view.step(() => {
      const box = document.activeElement;
      expect(box.tagName).toBe('TEXTAREA');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(
        box,
        box.value + typed,
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const stand = async () => {
    await view.step(arrive);
    await vi.waitFor(async () => {
      await view.step(() => new Promise((r) => setTimeout(r, 5)));
      expect(document.activeElement).toBe(doc());
    });
  };
  return { ...view, stored, doc, type, stand };
};

it('keeps what is typed before the editor stands, once, and gives it the keyboard', async () => {
  const { stored, doc, type, stand, container, unmount } = await open('');
  await type('T');
  await type('yped at once.');
  expect(doc()).toBeNull();
  expect(stored.value).toBe('Typed at once.');
  await stand();
  expect(doc().textContent).toBe('Typed at once.');
  expect(stored.value).toBe('Typed at once.');
  expect(container.querySelector('textarea')).toBeNull();
  await unmount();
});

it('puts it after the text there was, with the key that opened it', async () => {
  const { stored, doc, type, stand, unmount } = await open('Always', { typed: ',' });
  expect(stored.value).toBe('Always,');
  await type(' so');
  await stand();
  expect(doc().textContent).toBe('Always, so');
  expect(stored.value).toBe('Always, so');
  await unmount();
});

it('types it as the keyboard would, lists and new lines too', async () => {
  const { stored, doc, type, stand, unmount } = await open('');
  await type('- one\ntwo');
  await stand();
  expect([...doc().querySelectorAll('li')].map((li) => li.textContent)).toEqual(['one', 'two']);
  expect(stored.value).toBe('- one\n- two');
  await unmount();
});

it('keeps it when the text is left before the editor stands', async () => {
  const { stored, type, step, container, unmount } = await open('Old.');
  await type(' New.');
  await step(() =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ),
  );
  expect(container.querySelector('.md-body').textContent.trim()).toBe('Old. New.');
  expect(stored.value).toBe('Old. New.');
  await unmount();
});

it('opens on what replaced the text meanwhile', async () => {
  const { stored, doc, type, step, stand, unmount } = await open('Old.');
  await type(' New.');
  await step(() => stored.replace('From the plan.'));
  await stand();
  expect(doc().textContent).toBe('From the plan.');
  expect(stored.value).toBe('From the plan.');
  await unmount();
});
