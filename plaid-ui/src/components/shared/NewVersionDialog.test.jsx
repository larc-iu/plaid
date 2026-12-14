import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { CHECK_PERIOD_MS } from '../../hooks/useNewVersion.js';
import { holdRun } from '../../hooks/useSavingGuard.js';
import { setUnsavedDraft } from '../../hooks/useUnsavedDraft.js';
import { BUSY_POLL_MS, NewVersionDialog, SNOOZE_MS } from './NewVersionDialog.jsx';

// The dialog over the whole app once the server serves another build: only
// Reload ends it, it waits for what is on its way to the server, and it lets a
// person with typed text save it first.

const TITLE = 'Plaid was updated';
const PLAIN = 'Reload to keep working.';
const DRAFT = 'Save what you have typed, then reload.';

const dialog = () => document.body.querySelector('[role=dialog]');
const buttons = () => [...(dialog()?.querySelectorAll('button') ?? [])];
const button = (name) => buttons().find((b) => b.textContent.trim() === name);

const tick = (view, ms) =>
  view.step(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

// Mounted, and the server found serving another build at the first check.
const mountNew = async (props = {}) => {
  const reload = vi.fn();
  const readBuild = vi.fn().mockResolvedValue('b2');
  const view = await renderComponent(
    <NewVersionDialog pageBuild="a1" readBuild={readBuild} reload={reload} {...props} />,
  );
  await tick(view, CHECK_PERIOD_MS);
  expect(readBuild).toHaveBeenCalledTimes(1);
  return { view, reload };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('NewVersionDialog', () => {
  it('shows nothing while the server serves the page’s own build', async () => {
    const readBuild = vi.fn().mockResolvedValue('a1');
    const view = await renderComponent(<NewVersionDialog pageBuild="a1" readBuild={readBuild} />);
    await tick(view, CHECK_PERIOD_MS);
    expect(readBuild).toHaveBeenCalledTimes(1);
    expect(dialog()).toBe(null);
    await view.unmount();
  });

  it('shows nothing on a page with no build', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    const view = await renderComponent(<NewVersionDialog pageBuild={null} readBuild={readBuild} />);
    await tick(view, CHECK_PERIOD_MS * 2);
    expect(readBuild).not.toHaveBeenCalled();
    expect(dialog()).toBe(null);
    await view.unmount();
  });

  it('covers the app with one sentence and Reload, and nothing dismisses it', async () => {
    const { view, reload } = await mountNew();
    expect(dialog()).not.toBe(null);
    expect(dialog().textContent).toContain(TITLE);
    expect(dialog().textContent).toContain(PLAIN);
    // One button, Reload, and no close button.
    expect(buttons().map((b) => b.textContent.trim())).toEqual(['Reload']);
    // Calm, not the colours of something broken.
    expect(dialog().innerHTML).not.toMatch(/destructive|red-|bg-error|warning/);
    // Focus is kept in the dialog, on the dialog itself, so a key typed in a
    // cell as it opens presses nothing.
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(dialog());

    // Esc does nothing.
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await view.step(async () => {
      dialog().dispatchEvent(esc);
    });
    expect(dialog()).not.toBe(null);
    // A click outside does nothing.
    await view.step(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      document.body.click();
    });
    expect(dialog()).not.toBe(null);
    // Nor does time.
    await tick(view, SNOOZE_MS * 2);
    expect(dialog()).not.toBe(null);

    await view.step(async () => button('Reload').click());
    expect(reload).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('waits for what is on its way to the server, then opens', async () => {
    const release = holdRun();
    try {
      const { view } = await mountNew();
      expect(dialog()).toBe(null);
      await tick(view, BUSY_POLL_MS * 5);
      expect(dialog()).toBe(null);
      release();
      await tick(view, BUSY_POLL_MS);
      expect(dialog()).not.toBe(null);
      expect(dialog().textContent).toContain(PLAIN);
      await view.unmount();
    } finally {
      release();
    }
  });

  it('waits for an injected busy signal the same way', async () => {
    let busy = true;
    const { view } = await mountNew({ busy: () => busy });
    await tick(view, BUSY_POLL_MS * 3);
    expect(dialog()).toBe(null);
    busy = false;
    await tick(view, BUSY_POLL_MS);
    expect(dialog()).not.toBe(null);
    await view.unmount();
  });

  it('with text typed and not saved, says so and offers Save first, which hides it for two minutes', async () => {
    expect(SNOOZE_MS).toBe(2 * 60 * 1000);
    const token = {};
    setUnsavedDraft(token, 'The comment you have typed');
    try {
      const { view, reload } = await mountNew();
      expect(dialog().textContent).toContain(TITLE);
      expect(dialog().textContent).toContain(DRAFT);
      expect(dialog().textContent).not.toContain(PLAIN);
      expect(buttons().map((b) => b.textContent.trim())).toEqual(['Save first', 'Reload']);

      await view.step(async () => button('Save first').click());
      expect(dialog()).toBe(null);
      await tick(view, SNOOZE_MS - 1);
      expect(dialog()).toBe(null);
      // Back after two minutes, by the same rules: still typed, so the same
      // sentence.
      await tick(view, 1);
      expect(dialog()).not.toBe(null);
      expect(dialog().textContent).toContain(DRAFT);

      // Saved this time: two minutes later it is the plain dialog.
      await view.step(async () => button('Save first').click());
      setUnsavedDraft(token, null);
      await tick(view, SNOOZE_MS);
      expect(dialog().textContent).toContain(PLAIN);
      expect(buttons().map((b) => b.textContent.trim())).toEqual(['Reload']);
      await view.step(async () => button('Reload').click());
      expect(reload).toHaveBeenCalledTimes(1);
      await view.unmount();
    } finally {
      setUnsavedDraft(token, null);
    }
  });

  it('coming back after Save first, waits again for writes on their way', async () => {
    let busy = false;
    const { view } = await mountNew({ busy: () => busy, drafted: () => true });
    await view.step(async () => button('Save first').click());
    // The person saves: the write is out when the two minutes end.
    busy = true;
    await tick(view, SNOOZE_MS);
    expect(dialog()).toBe(null);
    busy = false;
    await tick(view, BUSY_POLL_MS);
    expect(dialog()).not.toBe(null);
    await view.unmount();
  });
});
