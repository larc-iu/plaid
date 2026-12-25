import { describe, it, expect, vi } from 'vitest';
import { HashRouter, MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '../test/renderComponent.jsx';
import { useDetailParam } from './useDetailParam.js';
import { useHistoryParam } from './useHistoryParam.js';
import { useTabParam } from './useTabParam.js';

// The router draws an address in a transition, so a second click can come
// before the first one's address is drawn. Both are made in one step here.

const TABS = ['baseline', 'tokenize', 'analyze'];
const seen = {};

const Probe = () => {
  [, seen.setTab] = useTabParam(TABS, 'baseline');
  [, seen.setNote] = useDetailParam('note');
  seen.history = useHistoryParam({ selectedId: null, ready: false, open: vi.fn() });
  seen.at = useLocation();
  seen.navigate = useNavigate();
  return null;
};

const mount = (at) =>
  renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <Probe />
    </MemoryRouter>,
  );

describe('two changes of the address before the first is drawn', () => {
  it('a tab, then a History entry, keeps the tab', async () => {
    const m = await mount('/d?tab=analyze');
    await m.step(() => {
      seen.setTab('tokenize');
      seen.history.select('e1');
    });
    expect(seen.at.search).toBe('?tab=tokenize&history=e1');
    await m.unmount();
  });

  it('a tab, then an open detail, keeps the tab', async () => {
    const m = await mount('/d');
    await m.step(() => {
      seen.setTab('analyze');
      seen.setNote('n1');
    });
    expect(seen.at.search).toBe('?tab=analyze&note=n1');
    await m.unmount();
  });

  it('a page left for another is not come back to', async () => {
    const m = await mount('/d?tab=analyze');
    await m.step(() => {
      seen.navigate('/other');
      seen.history.clear();
    });
    expect(seen.at.pathname + seen.at.search).toBe('/other');
    await m.unmount();
  });

  it('reads the address of the hash router the apps run under', async () => {
    window.location.hash = '#/d?tab=analyze';
    const m = await renderComponent(
      <HashRouter>
        <Probe />
      </HashRouter>,
    );
    await m.step(() => {
      seen.setTab('tokenize');
      seen.history.select('e1');
    });
    expect(seen.at.search).toBe('?tab=tokenize&history=e1');
    await m.unmount();
  });
});
