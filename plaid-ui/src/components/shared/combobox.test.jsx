import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { renderComponent } from '../../test/renderComponent.jsx';
import { Combobox } from './combobox.jsx';
import { normalizeOptions, flattenOptions, defaultFilter } from './comboboxOptions.js';

describe('the option shapes', () => {
  it('takes strings, objects and groups in one list', () => {
    expect(
      normalizeOptions(['a', { value: 'b', label: 'Bee' }, { group: 'G', items: ['c'] }]),
    ).toEqual([
      { value: 'a', label: 'a' },
      { value: 'b', label: 'Bee' },
      { group: 'G', items: [{ value: 'c', label: 'c' }] },
    ]);
  });

  it('walks a grouped list in display order', () => {
    const options = normalizeOptions([{ group: 'G', items: ['a', 'b'] }, 'c']);
    expect(flattenOptions(options).map((o) => o.value)).toEqual(['a', 'b', 'c']);
  });

  it('drops a group the search emptied', () => {
    const options = normalizeOptions([
      { group: 'Parser suggestions', items: ['NOUN'] },
      { group: 'All tags', items: ['VERB', 'ADV'] },
    ]);
    expect(defaultFilter({ options, search: 'ver' })).toEqual([
      { group: 'All tags', items: [{ value: 'VERB', label: 'VERB' }] },
    ]);
  });

  // A tag or a headword may be filed with `ẹ` as one character and typed as
  // `e` plus a combining dot below, or the other way round. Neither is wrong,
  // and they are not equal strings.
  it('matches across the two spellings of one letter', () => {
    const composed = '\u1EB9ja'; // ẹja
    const decomposed = 'e\u0323ja'; // the same word, decomposed
    const options = normalizeOptions([composed]);
    expect(defaultFilter({ options, search: decomposed })).toHaveLength(1);
    expect(defaultFilter({ options, search: decomposed.toUpperCase() })).toHaveLength(1);
  });
});

// The contract the annotation grid depends on: the call site is told what the
// list is doing before it decides what a key means, and preventDefault means it
// took the key.
describe('Combobox keyboard state', () => {
  const TAGS = ['NOUN', 'VERB', 'ADV'];

  const Harness = ({ onKeyDown, onSubmit, autoHighlight = false, options = TAGS }) => {
    const [value, setValue] = useState('');
    return (
      <Combobox
        value={value}
        onChange={setValue}
        options={options}
        autoHighlight={autoHighlight}
        onKeyDown={onKeyDown}
        onSubmit={onSubmit}
      />
    );
  };

  const mount = async (props) => {
    const view = await renderComponent(<Harness {...props} />);
    const input = view.container.querySelector('input');
    const press = (key, init = {}) =>
      view.step(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
        );
      });
    const focus = () => view.step(() => input.focus());
    return { ...view, input, press, focus };
  };

  it('reports a closed list until the field is focused', async () => {
    const seen = [];
    const v = await mount({ onKeyDown: (_e, state) => seen.push(state.open) });
    await v.press('ArrowDown');
    await v.focus();
    await v.press('ArrowDown');
    expect(seen).toEqual([false, true]);
    await v.unmount();
  });

  it('highlights nothing until an arrow says so', async () => {
    const seen = [];
    const v = await mount({ onKeyDown: (_e, state) => seen.push(state.activeValue) });
    await v.focus();
    await v.press('ArrowDown'); // reports the state BEFORE it acts
    await v.press('ArrowDown');
    await v.press('ArrowUp');
    expect(seen).toEqual([null, 'NOUN', 'VERB']);
    await v.unmount();
  });

  it('wraps around the ends of the list', async () => {
    const seen = [];
    const v = await mount({ onKeyDown: (_e, state) => seen.push(state.activeValue) });
    await v.focus();
    await v.press('ArrowUp'); // opens at the bottom
    await v.press('ArrowDown');
    expect(seen).toEqual([null, 'ADV']);
    await v.unmount();
  });

  it('auto-highlights the first option when asked to', async () => {
    const seen = [];
    const v = await mount({
      autoHighlight: true,
      onKeyDown: (_e, state) => seen.push(state.activeValue),
    });
    await v.focus();
    await v.press('Enter');
    expect(seen).toEqual(['NOUN']);
    await v.unmount();
  });

  it('auto-highlights the first option only when a test of it passes', async () => {
    const seen = [];
    const onKeyDown = (_e, state) => seen.push(state.activeValue);
    const v = await mount({ autoHighlight: (option) => option.value === 'NOUN', onKeyDown });
    await v.focus();
    await v.press('Shift');
    await v.rerender(
      <Harness
        autoHighlight={(option) => option.value === 'NOUN'}
        onKeyDown={onKeyDown}
        options={['VERB', 'NOUN']}
      />,
    );
    await v.press('Shift');
    expect(seen).toEqual(['NOUN', null]);
    await v.unmount();
  });

  it('submits the highlighted option on Enter', async () => {
    const submitted = [];
    const v = await mount({ autoHighlight: true, onSubmit: (value) => submitted.push(value) });
    await v.focus();
    await v.press('Enter');
    expect(submitted).toEqual(['NOUN']);
    await v.unmount();
  });

  // R2-DEBT-APPS-8: the Enter that picks an IME candidate committed the
  // half-composed value in every combobox cell.
  it('leaves an input method its keys, and does not hand them to the call site', async () => {
    const submitted = [];
    const seen = [];
    const v = await mount({
      autoHighlight: true,
      onKeyDown: (event) => seen.push(event.key),
      onSubmit: (value) => submitted.push(value),
    });
    await v.focus();
    await v.press('Enter', { isComposing: true });
    await v.press('Enter', { keyCode: 229 });
    expect(submitted).toEqual([]);
    expect(seen).toEqual([]);
    await v.press('Enter');
    expect(submitted).toEqual(['NOUN']);
    await v.unmount();
  });

  it('leaves a key alone once the call site has taken it', async () => {
    const submitted = [];
    const v = await mount({
      autoHighlight: true,
      onKeyDown: (event) => event.preventDefault(),
      onSubmit: (value) => submitted.push(value),
    });
    await v.focus();
    await v.press('Enter');
    await v.press('ArrowDown');
    expect(submitted).toEqual([]);
    await v.unmount();
  });

  it('forgets the highlight when the list changes underneath it', async () => {
    const seen = [];
    const onKeyDown = (_e, state) => seen.push(state.activeValue);
    const v = await mount({ onKeyDown });
    await v.focus();
    await v.press('ArrowDown');
    await v.press('ArrowDown'); // NOUN is highlighted
    await v.rerender(<Harness onKeyDown={onKeyDown} options={['VERB', 'ADV']} />);
    await v.press('Enter');
    expect(seen).toEqual([null, 'NOUN', null]);
    await v.unmount();
  });

  it('starts a new list at its top', async () => {
    const v = await mount({ autoHighlight: true });
    await v.focus();
    const scroller = () => document.querySelector('[role="listbox"]').parentElement;
    scroller().scrollTop = 40;
    expect(scroller().scrollTop).toBe(40);
    await v.rerender(<Harness autoHighlight options={['VERB', 'ADV']} />);
    expect(scroller().scrollTop).toBe(0);
    expect(document.querySelector('[data-active="true"]').textContent).toBe('VERB');
    await v.unmount();
  });

  // The list opens wherever the pointer happens to rest, and Chromium tells
  // the option that appears under a still pointer it was entered. A hovered
  // option is not a choice, and the arrows start from where the keyboard
  // left off, not from the pointer.
  describe('a hovered option', () => {
    const hover = (v, label) =>
      v.step(() => {
        const option = [...document.querySelectorAll('[role="option"]')].find(
          (o) => o.textContent === label,
        );
        option.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });

    it('is shown, but is not what Enter or the call site takes', async () => {
      const seen = [];
      const submitted = [];
      const v = await mount({
        onKeyDown: (_e, state) => seen.push(state.activeValue),
        onSubmit: (value) => submitted.push(value),
      });
      await v.focus();
      await hover(v, 'VERB');
      const verb = [...document.querySelectorAll('[role="option"]')][1];
      expect(verb.getAttribute('data-hovered')).toBe('true');
      expect(verb.getAttribute('aria-selected')).toBe('false');
      await v.press('Enter');
      expect(seen).toEqual([null]);
      expect(submitted).toEqual([]);
      await v.unmount();
    });

    it('does not move where the first ArrowDown lands', async () => {
      const seen = [];
      const v = await mount({ onKeyDown: (_e, state) => seen.push(state.activeValue) });
      await v.focus();
      await hover(v, 'VERB');
      await v.press('ArrowDown');
      await hover(v, 'ADV');
      await v.press('ArrowDown');
      await v.press('Enter');
      expect(seen).toEqual([null, 'NOUN', 'VERB']);
      await v.unmount();
    });

    it('is not shown again when the list opens again', async () => {
      const v = await mount({});
      await v.focus();
      await hover(v, 'VERB');
      await v.press('Escape');
      await v.press('ArrowDown');
      expect(document.querySelectorAll('[role="option"]').length).toBe(3);
      expect(document.querySelector('[data-hovered]')).toBeNull();
      await v.unmount();
    });

    it('is still what a click takes', async () => {
      const submitted = [];
      const v = await mount({ onSubmit: (value) => submitted.push(value) });
      await v.focus();
      await hover(v, 'ADV');
      await v.step(() =>
        [...document.querySelectorAll('[role="option"]')][2].dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        ),
      );
      expect(submitted).toEqual(['ADV']);
      await v.unmount();
    });
  });
});
