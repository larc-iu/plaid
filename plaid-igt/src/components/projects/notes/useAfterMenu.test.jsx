// The keyboard after an item of a menu that opens something to be written.

import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { InsertPoint } from './InsertPoint.jsx';
import { LinkMenu } from './LinkMenu.jsx';

afterEach(() => vi.useRealTimers());

const Note = () => {
  const [added, setAdded] = useState(false);
  return (
    <>
      <InsertPoint onClaim={() => {}} onText={() => setAdded(true)} />
      {added && <textarea autoFocus />}
    </>
  );
};

it('what an item opens has the keyboard at once, and keeps it', async () => {
  const view = await renderComponent(<Note />);
  const opener = view.container.querySelector('[data-insert]');
  await view.step(() => {
    opener.focus();
    opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const item = [...document.querySelectorAll('[role="menuitem"]')].find(
    (el) => el.textContent === 'Add text',
  );
  // A slow machine runs a timer long after the next keys.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  await view.step(() => item.click());
  expect(document.querySelector('[role="menu"]')).toBeNull();
  const box = view.container.querySelector('textarea');
  expect(box).not.toBeNull();
  expect(document.activeElement).toBe(box);
  // The menu gives the keyboard back in one.
  await view.step(() => vi.runAllTimers());
  expect(document.activeElement).toBe(box);
});

const row = {
  doc: { document: { id: 'd1' } },
  sentence: { id: 's1', text: 'karu metola', tokens: [] },
  index: 0,
};

// A link goes into the text being written, or with none it is copied.
it.each([true, false])(
  'after a link the keyboard is where it belongs, written: %s',
  async (written) => {
    const linked = vi.fn();
    const onLink = (target) => {
      linked(target);
      if (written) document.querySelector('textarea').focus();
      return written;
    };
    const view = await renderComponent(
      <>
        <LinkMenu row={row} fields={[]} onLink={onLink} />
        <textarea />
      </>,
    );
    const opener = view.container.querySelector('button');
    await view.step(() => {
      opener.focus();
      opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await view.step(() => document.querySelector('[role="menuitem"]').click());
    expect(linked).toHaveBeenCalledTimes(1);
    const box = view.container.querySelector('textarea');
    if (written) expect(document.activeElement).toBe(box);
    await view.step(() => vi.runAllTimers());
    expect(document.activeElement).toBe(written ? box : opener);
    expect(linked).toHaveBeenCalledTimes(1);
  },
);
