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
  const wait = () => view.step(() => new Promise((r) => setTimeout(r, 50)));
  // The editor has come, to be used or to a text left already.
  const come = async () => {
    await view.step(arrive);
    await wait();
  };
  const left = async () => {
    await view.step(arrive);
    await vi.waitFor(async () => {
      await wait();
      expect(view.container.querySelector('[data-writing]')).toBeNull();
    });
  };
  return { ...view, page, stored, doc, type, stand, left, arrive: come };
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

it('keeps it when the text is left before the editor stands, as the editor writes it', async () => {
  const { stored, doc, type, step, left, container, unmount } = await open('Old.');
  await type(' 5*3*2\nNew.');
  await step(() =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ),
  );
  expect(stored.value).toBe('Old. 5*3*2\nNew.');
  await step(() => container.querySelector('[data-write]').focus());
  await left();
  expect(stored.value).toBe('Old. 5\\*3\\*2\n\nNew.');
  expect(doc()).toBeNull();
  expect(document.activeElement).toBe(container.querySelector('[data-reading] [data-write]'));
  await unmount();
});

it('opens one left before the editor stands again, with the key pressed on it', async () => {
  const { stored, type, step, stand, container, unmount } = await open('');
  await type('ab');
  const press = (on, key) =>
    step(() =>
      on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    );
  await press(document.activeElement, 'Escape');
  await press(container.querySelector('[data-write]'), 'c');
  await type('d');
  await stand();
  expect(stored.value).toBe('abcd');
  await unmount();
});

it('puts a link chosen before the editor stands at the caret, and later ones in the editor', async () => {
  const { page, stored, doc, type, step, stand, unmount } = await open('Always.');
  await type(' As in here.');
  await step(() => {
    document.activeElement.setSelectionRange(7, 7);
    page.insert.current('{r1} ');
  });
  expect(document.activeElement.tagName).toBe('TEXTAREA');
  expect(stored.value).toBe('Always. As in {r1} here.');
  await stand();
  expect(doc().textContent).toBe('Always. As in {r1} here.');
  await step(() => page.insert.current(' {r2}'));
  expect(stored.value).toContain('{r2}');
  await unmount();
  expect(page.insert.current).toBeNull();
});

it('takes a paste as the editor does', async () => {
  const { stored, type, step, stand, unmount } = await open('');
  await type('- ');
  await step(() => {
    const e = new Event('paste', { bubbles: true });
    e.clipboardData = { getData: () => '' };
    document.activeElement.dispatchEvent(e);
  });
  await type('1. one\n2. two');
  await type(' *b* ');
  await stand();
  expect(stored.value).toBe('- 1\\. one\n\n  2\\. two *b*');
  await unmount();
});

it('waits for a word being composed', async () => {
  const { stored, doc, type, step, stand, arrive: come, unmount } = await open('');
  const compose = (name) =>
    step(() => document.activeElement.dispatchEvent(new Event(name, { bubbles: true })));
  await compose('compositionstart');
  await type('k');
  await come();
  expect(doc()).toBeNull();
  await type('a');
  await compose('compositionend');
  await stand();
  expect(stored.value).toBe('ka');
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
