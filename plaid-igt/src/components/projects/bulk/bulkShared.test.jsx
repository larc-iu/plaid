import { describe, it, expect } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { anyWriteInFlight } from '@ui/hooks/useSavingGuard.js';
import { useRun } from './bulkShared.js';

// An apply is held as a run is: leaving the page asks first, and the dialog
// that offers a new build waits (both read anyWriteInFlight's holds).

const mount = async () => {
  let r;
  const Run = () => {
    r = useRun('x');
    return null;
  };
  const view = await renderComponent(<Run />);
  return { view, run: (...a) => view.step(() => r.run(...a)) };
};

describe('useRun', () => {
  it('holds the page while an apply is on, and lets go when it ends or fails', async () => {
    const { view, run } = await mount();
    const held = [];
    await run('Apply', async () => held.push(anyWriteInFlight()));
    expect(held).toEqual([true]);
    expect(anyWriteInFlight()).toBe(false);
    await run('Apply', async () => {
      throw new Error('HTTP 500');
    });
    expect(anyWriteInFlight()).toBe(false);
    await view.unmount();
  });

  it('holds nothing for a preview', async () => {
    const { view, run } = await mount();
    const held = [];
    await run('Preview', async () => held.push(anyWriteInFlight()));
    expect(held).toEqual([false]);
    await view.unmount();
  });
});
