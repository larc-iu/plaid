// The lines of Changes on import on the times of words.
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { CHANGE } from '@/import/elan/changes';
import { ChangesOnImport } from './ElanChanges.jsx';

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const entry = (kind, n, note = false) => ({
  kind,
  note,
  n,
  items: [{ names: ['wd@'], n, files: ['a.eaf'] }],
});

const linesOf = async (n) => {
  view = await renderComponent(
    <ChangesOnImport
      changes={[
        entry(CHANGE.WORD_TIMES_REVERSED, n),
        entry(CHANGE.WORD_TIMES_UNTIMED, n),
        entry(CHANGE.WORD_TIMES_OUTSIDE, n),
        entry(CHANGE.WORD_TIMES_OVERLAP, n),
        entry(CHANGE.WORD_TIMES_NO_WORD, n),
        entry(CHANGE.WORD_TIMES, n, true),
      ]}
    />,
  );
  await act(async () => view.container.querySelector('button').click());
  const lines = [...view.container.querySelectorAll('li')].map((li) => li.textContent.trim());
  await view.unmount();
  view = null;
  return lines;
};

describe('the times of words in Changes on import', () => {
  it('are counted by reason, and those kept last', async () => {
    expect(await linesOf(2)).toEqual([
      '2 reversed or empty word times not kept',
      '2 word times in sentences without times not kept',
      "2 word times outside their sentences' times not kept",
      '2 overlapping word times not kept',
      '2 word times without an imported word not kept',
      '2 word times kept',
    ]);
    expect((await linesOf(1)).at(-1)).toBe('1 word time kept');
  });
});
