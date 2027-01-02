import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlignRow } from './AlignRow.jsx';

// A row of the Align view: what each kind of block looks like and says, and
// which press is a click on the word and which takes an edge.

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const block = (id, begin, end, state, more = {}) => ({
  id,
  text: id,
  begin,
  end,
  state,
  cramped: false,
  mark: null,
  notes: state === 'guess' ? ['No time'] : [],
  ...more,
});
const BLOCKS = [
  block('firm', 0, 1, 'firm'),
  block('guess', 1, 2, 'guess'),
  block('old', 2, 3, 'outOfDate', { notes: ['Out of date'] }),
  block('tight', 3, 3, 'guess', { cramped: true }),
  block('thin', 3, 3.05, 'firm'),
];

let host;
let root;
let onPress;
let onEdge;
const show = (props = {}) =>
  act(() =>
    root.render(
      <AlignRow
        id="words"
        label="Words"
        height={44}
        blocks={BLOCKS}
        x={(time) => time * 100}
        chosen="guess"
        moving={null}
        isPlaying={() => false}
        onPress={onPress}
        onEdge={onEdge}
        {...props}
      />,
    ),
  );
const word = (id) => host.querySelector(`[data-align-word="${id}"]`);
const mouse = (el, type) =>
  act(() => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })));

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  onPress = vi.fn();
  onEdge = vi.fn((e) => e.stopPropagation());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('AlignRow', () => {
  it('draws a guess dashed and in italics, and no time as one', () => {
    show();
    expect(word('guess').className).toMatch(/border-dashed/);
    expect(word('guess').className).toMatch(/italic/);
    for (const id of ['firm', 'old']) {
      expect(word(id).className).not.toMatch(/border-dashed|italic/);
    }
    expect(word('old').className).toMatch(/text-muted-foreground/);
    expect(word('guess').title).toBe('guess\nNo time');
    expect(word('guess').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the whole text of a block too narrow for it in its tooltip', () => {
    show();
    expect(word('thin').textContent).toBe('');
    expect(word('thin').title).toMatch(/^thin\n/);
  });

  it('takes a press on the word for a click, and one on its edge for the edge alone', () => {
    show();
    mouse(word('firm'), 'mousedown');
    mouse(word('firm'), 'click');
    expect(onPress).toHaveBeenCalledExactlyOnceWith('firm');

    const grip = word('firm').querySelector('[data-grip="right"]');
    mouse(grip, 'mousedown');
    expect(onEdge).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'firm', 'end');
    // The release may be over the word and not the grip.
    mouse(word('firm'), 'click');
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('has no edges to take for a reader, nor on a word with no room', () => {
    show();
    expect(word('tight').querySelector('[data-grip]')).toBeNull();
    show({ onEdge: null });
    expect(host.querySelector('[data-grip]')).toBeNull();
  });
});
