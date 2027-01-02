import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@ui/components/ui/tooltip';
import { CheckSegment } from './CheckSegment.jsx';

// Mark as checked and what is said beside it: off while something stops it,
// with the reason tied to it, and still reachable by the keyboard.

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const WORK = { stop: null, unchecked: 0, checked: false, mine: true };
let host;
let root;
let onCheck;
const show = (work, props = {}) =>
  act(() =>
    root.render(
      <TooltipProvider>
        <CheckSegment work={{ ...WORK, ...work }} readOnly={false} onCheck={onCheck} {...props} />
      </TooltipProvider>,
    ),
  );
const button = () => host.querySelector('button');
const said = () => host.querySelector('[role="status"]').textContent;
const reason = () =>
  host.querySelector(`#${CSS.escape(button().getAttribute('aria-describedby'))}`).textContent;

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  onCheck = vi.fn();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('CheckSegment', () => {
  it.each([
    ['noTime', '1 word has no time', '2 words have no time'],
    ['outOfDate', '1 time is out of date', '2 times are out of date'],
    ['overlap', '1 time overlaps another word', '2 times overlap another word'],
    ['outside', '1 time is outside the segment', '2 times are outside the segment'],
    ['reversed', '1 time ends before it begins', '2 times end before they begin'],
  ])('is off for %s, and says so', (why, one, two) => {
    show({ stop: { reason: why, count: 1 } });
    expect(reason()).toBe(one);
    show({ stop: { reason: why, count: 2 } });
    expect(reason()).toBe(two);
    expect(button().getAttribute('aria-disabled')).toBe('true');
    // Not the attribute, which would take it out of the Tab order.
    expect(button().disabled).toBe(false);
    act(() => button().click());
    expect(onCheck).not.toHaveBeenCalled();
  });

  it('is on as soon as nothing stops it, and the same button', () => {
    show({ stop: { reason: 'noTime', count: 1 } });
    const before = button();
    before.focus();
    show({ unchecked: 2 });
    expect(button()).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(before.hasAttribute('aria-disabled')).toBe(false);
    expect(said()).toBe('2 times to check');
    act(() => before.click());
    expect(onCheck).toHaveBeenCalledOnce();
  });

  it('is off where nothing is left for this person', () => {
    show({ checked: true, mine: false });
    expect(reason()).toBe('Checked');
    show({ unchecked: 1, mine: false });
    expect(reason()).toBe('1 time to check');
  });

  it('is only said to a reader', () => {
    show({ stop: { reason: 'noTime', count: 1 } }, { readOnly: true });
    expect(button()).toBeNull();
    expect(said()).toBe('1 word has no time');
  });
});
