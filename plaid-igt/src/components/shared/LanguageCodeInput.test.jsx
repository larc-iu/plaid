import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// A table of language inputs, as Settings > Fields has one per field: only the
// input with focus searches Glottolog's languages, and a click on a
// suggestion is a pick, never a blur that saves the half-typed text.

const search = vi.fn();
vi.mock('@/domain/languageTable', async (importOriginal) => {
  const actual = await importOriginal();
  const rows = actual.parseLanguageTable(
    ['English\teng\tstan1293', 'French\tfra\tstan1290'].join('\n'),
  );
  return {
    ...actual,
    loadLanguageTable: async () => rows,
    searchLanguages: (...args) => {
      search(...args);
      return actual.searchLanguages(...args);
    },
  };
});

const { LanguageCodeInput } = await import('./LanguageCodeInput.jsx');

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const typeInto = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

const Table = ({ events }) => {
  const [values, setValues] = useState(['eng', 'fra', 'eng']);
  return values.map((value, i) => (
    <LanguageCodeInput
      key={i}
      value={value}
      showName
      aria-label={`row ${i}`}
      onChange={(text) => setValues((v) => v.map((x, j) => (j === i ? text : x)))}
      onPick={(code) => events.push(['pick', i, code])}
      onBlur={() => events.push(['blur', i, values[i]])}
    />
  ));
};

describe('LanguageCodeInput in a table', () => {
  it('searches only in the input that has focus', async () => {
    const view = await renderComponent(<Table events={[]} />);
    await view.step(settle);
    expect(search).not.toHaveBeenCalled();
    const [first] = all(document.body, 'input');
    await view.step(async () => {
      first.focus();
      await settle();
    });
    search.mockClear();
    await view.step(async () => {
      typeInto(first, 'fren');
      await settle();
    });
    expect(search.mock.calls.length).toBeGreaterThan(0);
    expect(search.mock.calls.every(([, q]) => q === 'fren')).toBe(true);
    await view.unmount();
  });

  it('takes a click on a suggestion as the pick, with no blur first', async () => {
    const events = [];
    const view = await renderComponent(<Table events={events} />);
    const [first] = all(document.body, 'input');
    await view.step(async () => {
      first.focus();
      typeInto(first, 'fren');
      await settle();
    });
    const [option] = all(document.body, '[role="option"]');
    expect(option.textContent).toBe('French · fra · stan1290');
    await view.step(async () => {
      // A real click: the mousedown would move focus unless the list stops it.
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      option.dispatchEvent(down);
      if (!down.defaultPrevented) first.blur();
      option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await settle();
    });
    expect(events).toEqual([['pick', 0, 'fra']]);
    expect(document.activeElement).toBe(first);
    await view.unmount();
  });
});
