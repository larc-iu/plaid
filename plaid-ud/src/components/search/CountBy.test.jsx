import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { CountBy } from './CountBy.jsx';

// ud-grew-search-r5#1: the Search box above the counts was drawn and filtered
// nothing.
describe('the box above the counts', () => {
  it('keeps the values that hold what is typed', async () => {
    const view = await renderComponent(
      <MemoryRouter>
        <CountBy
          nodes={['V']}
          edges={[]}
          total={3}
          rows={[
            { value: 'see', count: 2 },
            { value: 'Saw', count: 1 },
          ]}
          onCount={vi.fn()}
        />
      </MemoryRouter>,
    );
    const values = () =>
      all(view.container, 'tbody tr td:first-child').map((td) => td.textContent.trim());
    const type = (text) =>
      view.step(async () => {
        const input = view.container.querySelector('input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 300));
      });
    expect(values()).toEqual(['see', 'Saw']);
    await type('sa');
    expect(values()).toEqual(['Saw']);
    await type('zzzz');
    expect(view.container.textContent).toContain('No values match.');
  });
});
