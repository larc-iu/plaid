// The project's tab row and its More menu. Which tabs a project has is the
// app's, as data; the strip decides which are drawn in the row.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { renderComponent, all, texts } from '../../test/renderComponent.jsx';
import { splitMoreTabs } from './moreTabs.js';

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => false) }));
vi.mock('./ConfirmProvider.jsx', () => ({ useConfirm: () => confirm }));
vi.mock('../../contexts/useAuth.js', () => ({ useAuth: () => ({ user: null }) }));

const { ProjectTabStrip } = await import('./ProjectTabStrip.jsx');
const { SubjectContext } = await import('../assistant/subject.js');
const { useUnsavedDraft } = await import('../../hooks/useUnsavedDraft.js');

const PROJECT = { id: 'p1', name: 'Ay', maintainers: ['u'], writers: [], readers: [] };
const tabsFor = (canManage) => [
  { value: 'documents', label: 'Documents', to: '/projects/p1/documents' },
  { value: 'search', label: 'Search', to: '/projects/p1/search' },
  {
    value: 'validate',
    label: 'Validation',
    to: '/projects/p1/validate',
    show: canManage,
    more: true,
  },
  {
    value: 'activity',
    label: 'Activity',
    to: '/projects/p1/activity',
    show: canManage,
    more: true,
  },
  { value: 'settings', label: 'Settings', to: '/projects/p1/general', show: canManage },
];

let path = null;
const setPath = (next) => {
  path = next;
};
const Where = () => {
  const { pathname } = useLocation();
  useEffect(() => setPath(pathname), [pathname]);
  return null;
};

// A screen holding text not yet saved, as a guideline being written is.
const Draft = () => {
  useUnsavedDraft(true);
  return null;
};

let view = null;
const mount = async ({ canManage = true, at = '/projects/p1/documents', draft = false } = {}) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <ProjectTabStrip projectId="p1" project={PROJECT} tabs={tabsFor(canManage)} />
      {draft && <Draft />}
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return view;
};

const more = () => view.container.querySelector('[data-testid="tab-row-more"]');
const menuItems = () => all(document.body, '[role="menuitem"]');
const openMore = () =>
  view.step(() =>
    more().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })),
  );
const flush = () => view.step(() => new Promise((r) => setTimeout(r, 0)));

afterEach(async () => {
  if (view) await view.unmount();
  view = null;
});

describe('splitMoreTabs', () => {
  const tabs = [
    { value: 'a' },
    { value: 'b', more: true },
    { value: 'c' },
    { value: 'd', more: true },
  ];
  it('keeps `more` tabs for the menu', () => {
    const { row, menu } = splitMoreTabs(tabs, 'a');
    expect(row.map((t) => t.value)).toEqual(['a', 'c']);
    expect(menu.map((t) => t.value)).toEqual(['b', 'd']);
  });
  it('draws the active `more` tab last in the row, and lists the rest', () => {
    const { row, menu } = splitMoreTabs(tabs, 'b');
    expect(row.map((t) => t.value)).toEqual(['a', 'c', 'b']);
    expect(menu.map((t) => t.value)).toEqual(['d']);
  });
});

describe('ProjectTabStrip and More', () => {
  it('draws the `more` tabs in the menu, not the row, each a link', async () => {
    await mount();
    expect(texts(view.container, '[role="tab"]')).toEqual(['Documents', 'Search', 'Settings']);
    expect(more().textContent).toBe('More');
    await openMore();
    const items = menuItems();
    expect(items.map((i) => i.textContent)).toEqual(['Validation', 'Activity']);
    expect(items.every((i) => i.tagName === 'A')).toBe(true);
    expect(items.map((i) => i.getAttribute('href'))).toEqual([
      '/projects/p1/validate',
      '/projects/p1/activity',
    ]);
  });

  it('keeps the underlined look of the project row', async () => {
    await mount();
    const list = view.container.querySelector('[role="tablist"]');
    expect(list.getAttribute('data-variant')).toBe('line');
    expect(all(view.container, '[role="tab"]')[0].className).toContain('border-b-2');
  });

  it('draws the `more` tab the reader is on in the row, just before More', async () => {
    await mount({ at: '/projects/p1/activity' });
    expect(texts(view.container, '[role="tab"]')).toEqual([
      'Documents',
      'Search',
      'Settings',
      'Activity',
    ]);
    const active = all(view.container, '[role="tab"]').find(
      (t) => t.getAttribute('data-state') === 'active',
    );
    expect(active.textContent).toBe('Activity');
    await openMore();
    expect(menuItems().map((i) => i.textContent)).toEqual(['Validation']);
  });

  it('draws no More for a reader offered none of its tabs', async () => {
    await mount({ canManage: false });
    expect(texts(view.container, '[role="tab"]')).toEqual(['Documents', 'Search']);
    expect(more()).toBeNull();
  });

  it('goes to the tab picked from the menu', async () => {
    await mount();
    await openMore();
    const item = menuItems().find((i) => i.textContent === 'Validation');
    await view.step(() =>
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })),
    );
    await flush();
    expect(path).toBe('/projects/p1/validate');
    // The pick closes the menu, as any menu item does.
    expect(menuItems()).toEqual([]);
  });

  // The same question a tab asks, and only once: the page's own guard on
  // links stands aside for an item that asks for itself.
  it('asks about unsaved text before it leaves, once, and stays when refused', async () => {
    confirm.mockReset();
    confirm.mockResolvedValue(false);
    await mount({ draft: true });
    await openMore();
    const item = menuItems().find((i) => i.textContent === 'Validation');
    await view.step(() =>
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })),
    );
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(path).toBe('/projects/p1/documents');
  });

  it('opens the tab pressed after a pick when the question is answered late', async () => {
    const answers = [];
    confirm.mockReset();
    confirm.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    await mount({ draft: true });
    await openMore();
    const item = menuItems().find((i) => i.textContent === 'Validation');
    await view.step(() => item.click());
    await flush();
    const search = all(view.container, '[role="tab"]')[1];
    await view.step(() =>
      search.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    );
    await flush();
    await view.step(() => answers.forEach((answer) => answer(true)));
    await flush();
    expect(path).toBe('/projects/p1/search');
  });
});

// igt-services-jobs-r4#1: a plan approved beside a project tab reached no
// screen, so the Documents list kept its old names and lacked the new document.
describe('an assistant plan approved beside a project tab', () => {
  it('is told to the screen that drew the strip', async () => {
    const setSubject = vi.fn();
    const onApplied = vi.fn();
    view = await renderComponent(
      <SubjectContext.Provider value={{ setSubject }}>
        <MemoryRouter initialEntries={['/projects/p1/documents']}>
          <ProjectTabStrip
            projectId="p1"
            project={PROJECT}
            tabs={tabsFor(true)}
            onApplied={onApplied}
          />
        </MemoryRouter>
      </SubjectContext.Provider>,
    );
    const subject = setSubject.mock.calls.findLast(([s]) => typeof s === 'object')[0];
    subject.onApplied();
    expect(onApplied).toHaveBeenCalledTimes(1);
  });
});
