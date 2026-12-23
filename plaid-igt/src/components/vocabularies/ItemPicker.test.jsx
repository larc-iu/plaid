import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { ItemPicker } from './ItemPicker.jsx';
import { ItemRefField } from './DictionaryPanels.jsx';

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

  // r6#3: the text looked saved, and Enter saved the rest of the form.
  it('says when nothing matches, and Enter does not reach the form around it', async () => {
    const reached = vi.fn();
    const view = await renderComponent(
      <div onKeyDown={(e) => !e.defaultPrevented && reached()}>
        <ItemPicker items={[{ id: 'ka', form: 'ka' }]} onPick={() => {}} />
      </div>,
    );
    const box = view.container.querySelector('input');
    const enter = () =>
      view.step(() =>
        box.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        ),
      );
    expect(view.container.textContent).toBe('');
    await enter();
    expect(reached).toHaveBeenCalledTimes(1);
    await view.step(() => setValue(box, 'zzz'));
    expect(view.container.textContent).toBe('No matches');
    await enter();
    expect(reached).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('ItemRefField', () => {
  it('drops what was typed and not picked when another entry opens', async () => {
    const field = { name: 'variantOf', type: 'item' };
    const at = (selfId) => (
      <ItemRefField id="f" field={field} values={{}} items={[]} selfId={selfId} />
    );
    const view = await renderComponent(at('a'));
    await view.step(() => setValue(view.container.querySelector('input'), 'zzz'));
    await view.rerender(at('b'));
    expect(view.container.querySelector('input').value).toBe('');
    await view.unmount();
  });
});
