import { describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { useOnceBuilt } from './screenState.js';

// A press while the build is behind the last setting runs once it has
// caught up, and only if the action may still run (round 19 LOW-2: a box's
// blur on the press sets what it held, and the build follows).
const Press = ({ building, ready, action }) => {
  const [press, waiting] = useOnceBuilt({ building }, () => ready, action);
  return (
    <button type="button" data-waiting={waiting || undefined} onClick={press}>
      Import
    </button>
  );
};

describe('useOnceBuilt', () => {
  it('runs at once where the build has caught up', async () => {
    const action = vi.fn();
    const view = await renderComponent(<Press building={false} ready action={action} />);
    await view.step(() => view.container.querySelector('button').click());
    expect(action).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('waits for the build, then runs once, and not where the action may no longer run', async () => {
    const action = vi.fn();
    const view = await renderComponent(<Press building ready action={action} />);
    const button = () => view.container.querySelector('button');
    await view.step(() => button().click());
    await view.step(() => button().click());
    expect(action).not.toHaveBeenCalled();
    expect(button().dataset.waiting).toBe('true');
    await view.rerender(<Press building={false} ready action={action} />);
    expect(action).toHaveBeenCalledTimes(1);
    expect(button().dataset.waiting).toBeUndefined();
    // Pressed again while behind, then no longer ready: nothing runs.
    await view.rerender(<Press building ready action={action} />);
    await view.step(() => button().click());
    await view.rerender(<Press building={false} ready={false} action={action} />);
    expect(action).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
