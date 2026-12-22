import { describe, it, expect } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { ItemPicker } from './ItemPicker.jsx';

const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

// H-VOCAB-1: with 30 longer forms made first, the entry whose whole form was
// typed was not in the list.
describe('ItemPicker', () => {
  it('lists the entry spelled as typed first, however many longer forms were made before it', async () => {
    const items = [
      ...Array.from({ length: 35 }, (_, i) => ({ id: `l${i}`, form: `ka${i}`, metadata: {} })),
      { id: 'ka', form: 'ka', metadata: { gloss: 'water' } },
    ];
    const view = await renderComponent(<ItemPicker items={items} onPick={() => {}} />);
    await view.step(() => setValue(view.container.querySelector('input'), 'ka'));
    const options = all(document.body, '[role="option"]');
    expect(options).toHaveLength(30);
    expect(options[0].textContent).toContain('water');
    expect(options[1].textContent).toBe('ka0');
    await view.unmount();
  });
});
