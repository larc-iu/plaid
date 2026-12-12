import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { isNewBuild } from '../../lib/build.js';
import { NewVersionLine } from './NewVersionLine.jsx';

// The line that says the server serves a newer build than the page runs.

const LINE = 'A new version of Plaid is available.';

// The tab is shown again.
const shown = async (view) =>
  view.step(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe('isNewBuild', () => {
  it('is true only when both builds are known and differ', () => {
    expect(isNewBuild('a1', 'b2')).toBe(true);
    expect(isNewBuild('a1', 'a1')).toBe(false);
    // A run from source has no build, and a server that says none is no news.
    expect(isNewBuild(null, 'b2')).toBe(false);
    expect(isNewBuild('a1', null)).toBe(false);
    expect(isNewBuild(null, null)).toBe(false);
  });
});

describe('NewVersionLine', () => {
  it('asks when the tab is shown again, and shows the line once the server serves another build', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    const view = await renderComponent(<NewVersionLine pageBuild="a1" readBuild={readBuild} />);
    // Nothing asked on a timer or at mount.
    expect(readBuild).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe('');

    await shown(view);
    expect(readBuild).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain(LINE);
    // From `lg` up the sentence beside Reload, below it Reload alone, named
    // and titled by the sentence. CSS picks one: jsdom has both.
    const [wide, narrow] = view.container.querySelectorAll('button');
    expect(wide.textContent.trim()).toBe('Reload');
    expect(wide.parentElement.className).toMatch(/\bhidden\b.*\blg:flex\b/);
    expect(wide.parentElement.textContent).toContain(LINE);
    expect(narrow.textContent.trim()).toBe('Reload');
    expect(narrow.className).toContain('lg:hidden');
    expect(narrow.getAttribute('aria-label')).toBe(LINE);
    expect(narrow.getAttribute('title')).toBe(LINE);
    // In the header's flow, never over the page, and quiet.
    expect(view.container.innerHTML).not.toMatch(/\bfixed\b|destructive|red-|bg-error/);

    // It stays, and nothing more is asked.
    await shown(view);
    expect(readBuild).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain(LINE);
    await view.unmount();
  });

  it('shows nothing while the server serves the page’s own build, or cannot be read', async () => {
    const readBuild = vi
      .fn()
      .mockResolvedValueOnce('a1')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('b2');
    const view = await renderComponent(<NewVersionLine pageBuild="a1" readBuild={readBuild} />);
    await shown(view);
    expect(view.container.textContent).toBe('');
    await shown(view);
    expect(view.container.textContent).toBe('');
    // A failed read is asked again the next time.
    await shown(view);
    expect(readBuild).toHaveBeenCalledTimes(3);
    expect(view.container.textContent).toContain(LINE);
    await view.unmount();
  });

  it('is off where the page has no build', async () => {
    const readBuild = vi.fn().mockResolvedValue('b2');
    const view = await renderComponent(<NewVersionLine pageBuild={null} readBuild={readBuild} />);
    await shown(view);
    expect(readBuild).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe('');
    await view.unmount();
  });
});
