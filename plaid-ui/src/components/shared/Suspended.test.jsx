import { Component, useEffect } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '../../test/renderComponent.jsx';
import { lazyNamed, ModuleLoadError } from '../../lib/lazyNamed.js';
import { Suspended } from './Suspended.jsx';

// A lazy part whose module did not load shows a line with Reload in its
// place. The page's reload itself is checked in a browser
// (plaid-igt/e2e/stale-chunk.spec.js): jsdom cannot stand in for it.

const LINE = 'This part of the page could not be loaded.';

// What an error that is NOT a failed load reaches above the boundary.
class Above extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    return this.state.error ? <p data-above>{this.state.error.message}</p> : this.props.children;
  }
}

const gone = () =>
  Promise.reject(new TypeError('Failed to fetch dynamically imported module: /igt/assets/x.js'));

const go = { to: null };
const Navigator = () => {
  const navigate = useNavigate();
  useEffect(() => {
    go.to = navigate;
  });
  return null;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Suspended', () => {
  it('shows the line with Reload where a part whose module did not load would be', async () => {
    const Part = lazyNamed(gone, 'Part');
    const view = await renderComponent(
      <div>
        <p>Header</p>
        <Suspended>
          <Part />
        </Suspended>
      </div>,
    );
    await view.step(settle);
    expect(view.container.textContent).toContain('Header');
    expect(view.container.textContent).toContain(LINE);
    const button = view.container.querySelector('button');
    expect(button.textContent.trim()).toBe('Reload');
    expect(button.getAttribute('type')).toBe('button');
    // A quiet line, never a red banner.
    expect(view.container.innerHTML).not.toMatch(/destructive|red-|bg-error/);
    await view.unmount();
  });

  it('leaves an error the part throws as it renders to what is above', async () => {
    const Broken = () => {
      throw new Error('a bug in the part');
    };
    const Part = lazyNamed(() => Promise.resolve({ Part: Broken }), 'Part');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = await renderComponent(
      <Above>
        <Suspended>
          <Part />
        </Suspended>
      </Above>,
    );
    await view.step(settle);
    spy.mockRestore();
    expect(view.container.querySelector('[data-above]').textContent).toBe('a bug in the part');
    expect(view.container.textContent).not.toContain(LINE);
    await view.unmount();
  });

  it('turns only the import’s own rejection into a ModuleLoadError', async () => {
    const cause = new TypeError('Failed to fetch');
    const Part = lazyNamed(() => Promise.reject(cause), 'Part');
    // React.lazy's payload holds the factory: read it as React would.
    const error = await Part._payload._result().catch((e) => e);
    expect(error).toBeInstanceOf(ModuleLoadError);
    expect(error.cause).toBe(cause);
  });

  it('drops the line when the address changes, and shows it again on coming back', async () => {
    const Part = lazyNamed(gone, 'Part');
    const Screen = () => (useLocation().search === '?tab=media' ? <Part /> : <p>Analyze</p>);
    const view = await renderComponent(
      <MemoryRouter initialEntries={['/doc?tab=media']}>
        <Navigator />
        <Suspended>
          <Screen />
        </Suspended>
      </MemoryRouter>,
    );
    await view.step(settle);
    expect(view.container.textContent).toContain(LINE);

    await view.step(() => go.to('/doc?tab=analyze'));
    expect(view.container.textContent).toContain('Analyze');
    expect(view.container.textContent).not.toContain(LINE);

    await view.step(() => go.to('/doc?tab=media'));
    await view.step(settle);
    expect(view.container.textContent).toContain(LINE);
    await view.unmount();
  });
});
