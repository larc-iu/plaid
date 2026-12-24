// The keyboard after an item of a menu that opens something to be written.

import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { InsertPoint } from './InsertPoint.jsx';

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
