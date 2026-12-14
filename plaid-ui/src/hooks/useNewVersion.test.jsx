import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderComponent } from '../test/renderComponent.jsx';
import { isNewBuild } from '../lib/build.js';
import { CHECK_PERIOD_MS, useNewVersion } from './useNewVersion.js';

// Whether the server serves another build than the page runs: asked every
// CHECK_PERIOD_MS while the tab is in view, when it is shown again, and when
// the browser is back online.

const mount = async (props) => {
  const seen = { isNew: null };
  const Probe = () => {
    seen.isNew = useNewVersion(props);
    return null;
  };
  const view = await renderComponent(<Probe />);
  return { view, seen };
};

const tick = (view, ms) =>
  view.step(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const fire = (view, target, type) =>
  view.step(async () => {
    target.dispatchEvent(new Event(type));
    await vi.advanceTimersByTimeAsync(0);
  });

let visibility = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('isNewBuild', () => {
  it('is true only when both builds are known and differ', () => {
    expect(isNewBuild('a1', 'b2')).toBe(true);
    expect(isNewBuild('a1', 'a1')).toBe(false);
    expect(isNewBuild(null, 'b2')).toBe(false);
    expect(isNewBuild('a1', null)).toBe(false);
    expect(isNewBuild(null, null)).toBe(false);
  });
});

describe('useNewVersion', () => {
  it('asks every five minutes while the tab is in view, not at mount', async () => {
    expect(CHECK_PERIOD_MS).toBe(5 * 60 * 1000);
    const readBuild = vi.fn().mockResolvedValue('a1');
    const { view, seen } = await mount({ pageBuild: 'a1', readBuild });
    await tick(view, 0);
    expect(readBuild).not.toHaveBeenCalled();
    await tick(view, CHECK_PERIOD_MS - 1);
    expect(readBuild).not.toHaveBeenCalled();
    await tick(view, 1);
    expect(readBuild).toHaveBeenCalledTimes(1);
    await tick(view, CHECK_PERIOD_MS);
    expect(readBuild).toHaveBeenCalledTimes(2);
    // The same build: nothing to say.
    expect(seen.isNew).toBe(false);
    await view.unmount();
  });

  it('does not ask on the timer while the tab is hidden', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    visibility = 'hidden';
    const { view, seen } = await mount({ pageBuild: 'a1', readBuild });
    await tick(view, CHECK_PERIOD_MS * 3);
    expect(readBuild).not.toHaveBeenCalled();
    expect(seen.isNew).toBe(false);
    await view.unmount();
  });

  it('asks when the tab is shown again', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    visibility = 'hidden';
    const { view, seen } = await mount({ pageBuild: 'a1', readBuild });
    await fire(view, document, 'visibilitychange');
    expect(readBuild).not.toHaveBeenCalled();
    visibility = 'visible';
    await fire(view, document, 'visibilitychange');
    expect(readBuild).toHaveBeenCalledTimes(1);
    expect(seen.isNew).toBe(true);
    await view.unmount();
  });

  it('asks when the browser is back online', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    const { view, seen } = await mount({ pageBuild: 'a1', readBuild });
    await fire(view, window, 'online');
    expect(readBuild).toHaveBeenCalledTimes(1);
    expect(seen.isNew).toBe(true);
    await view.unmount();
  });

  it('takes a failed read as no answer and asks again next time', async () => {
    const readBuild = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('b2');
    const { view, seen } = await mount({ pageBuild: 'a1', readBuild });
    await tick(view, CHECK_PERIOD_MS);
    expect(seen.isNew).toBe(false);
    // A server that names no build is no answer either.
    await tick(view, CHECK_PERIOD_MS);
    expect(seen.isNew).toBe(false);
    await tick(view, CHECK_PERIOD_MS);
    expect(readBuild).toHaveBeenCalledTimes(3);
    expect(seen.isNew).toBe(true);
    await view.unmount();
  });

  it('once true, stays true and asks no more', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    const { view, seen } = await mount({ pageBuild: 'a1', readBuild });
    await tick(view, CHECK_PERIOD_MS);
    expect(seen.isNew).toBe(true);
    await tick(view, CHECK_PERIOD_MS * 3);
    await fire(view, document, 'visibilitychange');
    await fire(view, window, 'online');
    expect(readBuild).toHaveBeenCalledTimes(1);
    expect(seen.isNew).toBe(true);
    await view.unmount();
  });

  it('is off where the page has no build (a dev or e2e page)', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    const { view, seen } = await mount({ pageBuild: null, readBuild });
    await tick(view, CHECK_PERIOD_MS * 2);
    await fire(view, document, 'visibilitychange');
    await fire(view, window, 'online');
    expect(readBuild).not.toHaveBeenCalled();
    expect(seen.isNew).toBe(false);
    await view.unmount();
  });

  it('stops asking once unmounted', async () => {
    const readBuild = vi.fn().mockResolvedValue('a1');
    const { view } = await mount({ pageBuild: 'a1', readBuild });
    await view.unmount();
    await vi.advanceTimersByTimeAsync(CHECK_PERIOD_MS * 2);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    expect(readBuild).not.toHaveBeenCalled();
  });
});
