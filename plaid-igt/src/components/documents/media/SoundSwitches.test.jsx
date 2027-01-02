import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { TooltipProvider } from '@ui/components/ui/tooltip';
import { SoundSwitches } from './SoundSwitches.jsx';

// The Spectrogram and Pitch switches say whether they are on, and why they
// are not there for a recording they cannot be drawn for. A speaker's pitch
// range is kept when its box is left, and put back when it is no range.

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const mount = async (props = {}) => {
  const handlers = { onSpectrogram: vi.fn(), onPitch: vi.fn(), onRanges: vi.fn() };
  view = await renderComponent(
    <TooltipProvider>
      <SoundSwitches
        spectrogram={false}
        pitch
        speakers={['Ana', '']}
        ranges={{ Ana: { floor: 100, ceiling: 300 } }}
        {...handlers}
        {...props}
      />
    </TooltipProvider>,
  );
  return handlers;
};
const button = (name) =>
  all(view.container, 'button').find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
const click = (el) => view.step(() => el.click());
const box = (label) => document.querySelector(`input[aria-label="${label}"]`);
const fill = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  await view.step(() => {
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await view.step(() => el.blur());
};

describe('SoundSwitches', () => {
  it('say whether they are on, and turn', async () => {
    const { onSpectrogram, onPitch } = await mount();
    expect(button('Spectrogram').getAttribute('aria-pressed')).toBe('false');
    expect(button('Pitch').getAttribute('aria-pressed')).toBe('true');
    await click(button('Spectrogram'));
    await click(button('Pitch'));
    expect(onSpectrogram).toHaveBeenCalledWith(true);
    expect(onPitch).toHaveBeenCalledWith(false);
  });

  it('say why there is neither, and do nothing', async () => {
    const { onPitch } = await mount({ reason: 'Not for this one.' });
    const pitch = button('Pitch');
    expect(pitch.getAttribute('aria-pressed')).toBe('false');
    expect(pitch.getAttribute('aria-disabled')).toBe('true');
    expect(pitch.getAttribute('aria-description')).toBe('Not for this one.');
    await click(pitch);
    expect(onPitch).not.toHaveBeenCalled();
    expect(button('Pitch range')).toBeUndefined();
  });

  it('keep a speaker’s range, and put back one that is none', async () => {
    const { onRanges } = await mount();
    await click(button('Pitch range'));
    expect(box('Ana, lowest pitch').value).toBe('100');
    expect(box('No speaker, highest pitch').value).toBe('500');
    await fill(box('No speaker, highest pitch'), '250');
    expect(onRanges).toHaveBeenLastCalledWith({
      Ana: { floor: 100, ceiling: 300 },
      '': { floor: 75, ceiling: 250 },
    });
    await fill(box('Ana, lowest pitch'), '400');
    expect(onRanges).toHaveBeenCalledTimes(1);
    expect(box('Ana, lowest pitch').value).toBe('100');
  });
});
