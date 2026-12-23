import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { Dialog, DialogContent, DialogTitle } from '@ui/components/ui/dialog';
import { PatternBox } from './PatternBox.jsx';
import { readValues } from './completionValues.js';

vi.mock('./completionValues.js', () => ({ readValues: vi.fn() }));

const layerInfo = {
  sentenceTokenLayer: { id: 'S' },
  primaryTokenLayer: { id: 'W' },
  morphemeTokenLayer: { id: 'M' },
  spanLayers: { word: [{ id: 'p', name: 'pos' }], morpheme: [{ id: 'g', name: 'gloss' }] },
};
const project = { id: 'p1', vocabs: [] };
const ran = vi.fn();
const Box = ({ since }) => {
  const [value, setValue] = useState('');
  return (
    <PatternBox
      value={value}
      onChange={setValue}
      onRun={ran}
      client={{}}
      project={project}
      layerInfo={layerInfo}
      since={since}
    />
  );
};

const box = () => document.querySelector('#search-pattern');
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
const chosen = () => document.querySelector('[role="option"][aria-selected="true"]')?.textContent;
const put = (text) => {
  const el = box();
  const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  set.call(el, text);
  el.setSelectionRange(text.length, text.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const settled = () => new Promise((r) => setTimeout(r, 0));
const type = (view, text) =>
  view.step(async () => {
    put(text);
    await settled();
  });
const press = async (view, key, more = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
  await view.step(async () => {
    box().dispatchEvent(e);
    await settled();
  });
  return e.defaultPrevented;
};

beforeEach(() => {
  vi.clearAllMocks();
  readValues.mockResolvedValue([
    { value: '-NEG', count: 1200 },
    { value: 'go', count: 3 },
  ]);
  // The browser's own insertion, which happy-dom has not.
  document.execCommand = (_, __, text) => {
    const { value, selectionStart, selectionEnd } = box();
    put(value.slice(0, selectionStart) + text + value.slice(selectionEnd));
    return true;
  };
});
afterEach(() => {
  delete document.execCommand;
});

describe('completion in the pattern box', () => {
  it('goes through the options with the arrows and takes one with Enter or Tab', async () => {
    const view = await renderComponent(<Box />);
    await type(view, 'w[');
    expect(options()).toEqual(['pos', 'form']);
    expect(chosen()).toBe('pos');
    await press(view, 'ArrowDown');
    expect(chosen()).toBe('form');
    expect(await press(view, 'Enter')).toBe(true);
    expect(box().value).toBe('w[form');
    expect(options()).toEqual([]);
    await type(view, 'w[p');
    expect(await press(view, 'Tab')).toBe(true);
    expect(box().value).toBe('w[pos');
  });

  it('asks for the values of a field once, and lists each with its count', async () => {
    const view = await renderComponent(<Box />);
    await type(view, 'm[gloss=');
    expect(options()).toEqual(['-NEG1,200', 'go3']);
    await type(view, 'm[gloss="o');
    expect(options()).toEqual(['go3']);
    await press(view, 'Enter');
    expect(box().value).toBe('m[gloss="go"');
    expect(readValues).toHaveBeenCalledTimes(1);
  });

  it('asks again after another result, since a value may have been edited', async () => {
    const view = await renderComponent(<Box />);
    await type(view, 'm[gloss=');
    readValues.mockResolvedValue([{ value: 'NEG', count: 9 }]);
    await view.rerender(<Box since={{}} />);
    await type(view, 'm[gloss="');
    expect(readValues).toHaveBeenCalledTimes(2);
    expect(options()).toEqual(['NEG9']);
  });

  it('says when values cannot be read, and asks again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    readValues.mockRejectedValueOnce(new Error('no'));
    const view = await renderComponent(<Box />);
    await type(view, 'm[gloss=');
    expect(document.body.textContent).toContain('Failed to load the values.');
    expect(await press(view, 'Enter')).toBe(false);
    await type(view, 'm[gloss');
    await type(view, 'm[gloss=');
    expect(options()).toHaveLength(2);
  });

  it('leaves Enter a line break where an item may start and none is typed', async () => {
    const view = await renderComponent(<Box />);
    await type(view, 'w[pos] ');
    expect(options()).toEqual(['w']);
    expect(chosen()).toBeUndefined();
    expect(await press(view, 'Enter')).toBe(false);
    await press(view, 'ArrowDown');
    await press(view, 'Enter');
    expect(box().value).toBe('w[pos] w');
  });

  it('opens with its shortcut, and closes as the pattern runs', async () => {
    const view = await renderComponent(<Box />);
    await press(view, 'ArrowDown', { altKey: true });
    expect(options()).toEqual(['s', 'w', 'm']);
    await press(view, 'Enter', { ctrlKey: true });
    expect(ran).toHaveBeenCalledTimes(1);
    expect(options()).toEqual([]);
  });

  it('lets a Tab leave the box after the Escape that closed the list', async () => {
    const view = await renderComponent(<Box />);
    await type(view, 'w[pos] ');
    expect(options()).toEqual(['w']);
    await press(view, 'Escape');
    expect(options()).toEqual([]);
    expect(await press(view, 'Tab')).toBe(false);
    expect(box().value).toBe('w[pos] ');
  });

  it('closes on Escape before the dialog around it does', async () => {
    const closed = vi.fn();
    const view = await renderComponent(
      <Dialog open onOpenChange={closed}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Search</DialogTitle>
          <Box />
        </DialogContent>
      </Dialog>,
    );
    await type(view, 'w[');
    expect(options()).toHaveLength(2);
    await press(view, 'Escape');
    expect(options()).toEqual([]);
    expect(closed).not.toHaveBeenCalled();
    expect(box().value).toBe('w[');
    await press(view, 'Escape');
    expect(closed).toHaveBeenCalledWith(false);
  });
});
