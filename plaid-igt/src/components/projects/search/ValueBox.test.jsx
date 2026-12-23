import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { useFieldValues } from './useCompletionList.js';
import { ValueBox } from './ValueBox.jsx';
import { readValues } from './completionValues.js';

vi.mock('./completionValues.js', () => ({ readValues: vi.fn() }));

const layerInfo = {
  primaryTokenLayer: { id: 'W' },
  morphemeTokenLayer: { id: 'M' },
  spanLayers: { morpheme: [{ id: 'g', name: 'gloss' }] },
};
const project = { id: 'p1', vocabs: [] };
const client = {};
const gloss = { id: 'span:g', kind: 'span', scope: 'morpheme', field: 'gloss' };
const lexicon = { id: 'lexicon', kind: 'lexicon', units: ['w', 'm'] };
const ran = vi.fn();
const picked = vi.fn();
const Rows = ({ rows }) => {
  const [texts, setTexts] = useState(rows.map(() => ''));
  const values = useFieldValues({ client, project, layerInfo });
  return rows.map((row, i) => (
    <ValueBox
      key={i}
      row={{ ...row, text: texts[i] }}
      onChange={(text) => setTexts((old) => old.map((x, k) => (k === i ? text : x)))}
      onPick={picked}
      onSubmit={ran}
      values={values}
    />
  ));
};

const box = (i = 0) => document.querySelectorAll('input')[i];
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
const chosen = () => document.querySelector('[role="option"][aria-selected="true"]')?.textContent;
const put = (el, text) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const settled = () => new Promise((r) => setTimeout(r, 0));
const type = (view, text, i) =>
  view.step(async () => {
    put(box(i), text);
    await settled();
  });
const press = (view, key, i) =>
  view.step(async () => {
    box(i).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await settled();
  });

beforeEach(() => {
  vi.clearAllMocks();
  readValues.mockResolvedValue([
    { value: '-NEG', count: 1200 },
    { value: 'say "no"', count: 3 },
  ]);
  // The browser's own insertion, which happy-dom has not.
  document.execCommand = (_, __, text) => {
    put(document.activeElement, text);
    return true;
  };
});
afterEach(() => {
  delete document.execCommand;
});

describe('the values listed under a row', () => {
  it('are narrowed by typing, and one is taken as it is', async () => {
    const view = await renderComponent(<Rows rows={[{ domain: gloss, matchType: 'exact' }]} />);
    await type(view, 'n');
    expect(options()).toEqual(['-NEG1,200', 'say "no"3']);
    await type(view, 'no');
    await press(view, 'ArrowDown');
    expect(chosen()).toBe('say "no"3');
    await press(view, 'Enter');
    expect(box().value).toBe('say "no"');
    expect(options()).toEqual([]);
    expect(ran).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('leave Enter to the search until an arrow chooses one', async () => {
    const view = await renderComponent(<Rows rows={[{ domain: gloss, matchType: 'contains' }]} />);
    await type(view, 'ne');
    expect(chosen()).toBeUndefined();
    await press(view, 'Enter');
    expect(ran).toHaveBeenCalledTimes(1);
    expect(box().value).toBe('ne');
    expect(options()).toEqual([]);
    await view.unmount();
  });

  it('let a row of one entry go back to every entry spelled so', async () => {
    readValues.mockResolvedValue([{ value: 'ka', count: 4 }]);
    const changed = vi.fn();
    const Row = () => {
      const values = useFieldValues({ client, project, layerInfo });
      const row = {
        domain: gloss,
        matchType: 'exact',
        text: 'ka',
        entry: { id: 'E1', form: 'ka' },
      };
      return <ValueBox row={row} onChange={changed} onSubmit={ran} values={values} />;
    };
    const view = await renderComponent(<Row />);
    box().focus();
    await press(view, 'ArrowDown');
    await press(view, 'ArrowDown');
    await press(view, 'Enter');
    expect(changed).toHaveBeenLastCalledWith('ka');
    await view.unmount();
  });

  it('are none with a line break, which the box cannot hold', async () => {
    readValues.mockResolvedValue([
      { value: 'one\ntwo', count: 4 },
      { value: 'one', count: 1 },
    ]);
    const view = await renderComponent(<Rows rows={[{ domain: gloss, matchType: 'exact' }]} />);
    await type(view, 'one');
    expect(options()).toEqual(['one1']);
    await view.unmount();
  });

  it('open with the down arrow in an empty box and close with Escape', async () => {
    const view = await renderComponent(<Rows rows={[{ domain: gloss, matchType: 'exact' }]} />);
    box().focus();
    await press(view, 'ArrowDown');
    expect(options()).toHaveLength(2);
    await press(view, 'Escape');
    expect(options()).toEqual([]);
    await view.unmount();
  });

  it('stay through the Escape that ends an input method’s composition', async () => {
    const view = await renderComponent(<Rows rows={[{ domain: gloss, matchType: 'exact' }]} />);
    await type(view, 'n');
    // This DOM leaves isComposing out of the events it makes.
    const escape = (isComposing) =>
      view.step(() => {
        const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        Object.defineProperty(e, 'isComposing', { value: isComposing });
        box().dispatchEvent(e);
      });
    await escape(true);
    expect(options()).toHaveLength(2);
    await escape(false);
    expect(options()).toEqual([]);
    await view.unmount();
  });

  it('are asked for once for all the rows, an entry’s for words and morphemes', async () => {
    const rows = [gloss, gloss, lexicon].map((domain) => ({ domain, matchType: 'exact' }));
    const view = await renderComponent(<Rows rows={rows} />);
    await type(view, 'n', 0);
    await type(view, 'n', 1);
    await type(view, 'n', 2);
    expect(readValues.mock.calls.map(([, , , asked]) => asked)).toEqual([
      [{ unit: 'm', field: 'gloss' }],
      [
        { unit: 'w', field: 'entry' },
        { unit: 'm', field: 'entry' },
      ],
    ]);
    await view.unmount();
  });

  it('have each entry of several spelled alike, which is told when it is taken', async () => {
    readValues.mockResolvedValue([
      { value: 'ka', count: 9 },
      { value: 'ka', count: 5, entry: { id: 'E1', number: '1', vocab: 'Main' } },
    ]);
    const view = await renderComponent(
      <Rows rows={[{ domain: lexicon, matchType: 'contains' }]} />,
    );
    await type(view, 'ka');
    expect(options()).toEqual(['ka9', 'ka1 (Main)5']);
    await press(view, 'ArrowDown');
    await press(view, 'Enter');
    expect(picked).not.toHaveBeenCalled();
    await type(view, 'k');
    await press(view, 'ArrowDown');
    await press(view, 'ArrowDown');
    await press(view, 'Enter');
    expect(box().value).toBe('ka');
    expect(picked.mock.calls).toEqual([[expect.objectContaining({ id: 'E1', form: 'ka' })]]);
    await view.unmount();
  });

  it('are none for a regular expression', async () => {
    const view = await renderComponent(<Rows rows={[{ domain: gloss, matchType: 'regex' }]} />);
    await type(view, 'n');
    expect(options()).toEqual([]);
    expect(readValues).not.toHaveBeenCalled();
    await view.unmount();
  });
});
