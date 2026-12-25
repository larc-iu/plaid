import { describe, it, expect, afterEach } from 'vitest';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { renderComponent, all, texts } from '../../test/renderComponent.jsx';
import { DocumentTabStrip } from './DocumentTabStrip.jsx';
import { appRoutes } from '../../lib/uiConfig.js';

// The band over an open document, in every app. The app hands it its tabs as
// data, and the routes it links to come from the app's descriptor (the vitest
// setup file names one, as `main.jsx` does).

const PROJECT = { id: 'p1', name: 'Ay', maintainers: ['u'], writers: [], readers: [] };
const TABS = [
  { value: 'edit', label: 'Text', to: '/projects/p1/documents/d1/edit' },
  { value: 'details', label: 'Details', to: '/projects/p1/documents/d1/details' },
];
const MORE_TABS = [
  { value: 'edit', label: 'Text', to: '/projects/p1/documents/d1/edit' },
  { value: 'comments', label: 'Comments', to: '/projects/p1/documents/d1/comments' },
  { value: 'export', label: 'Export', to: '/projects/p1/documents/d1/export', more: true },
  { value: 'details', label: 'Details', to: '/projects/p1/documents/d1/details', more: true },
];

// Where the router stands, for a test that picks from More.
let path = null;
const setPath = (next) => {
  path = next;
};
const Where = () => {
  const { pathname } = useLocation();
  useEffect(() => setPath(pathname), [pathname]);
  return null;
};

let view = null;
const mount = async (props, at = '/projects/p1/documents/d1/details') => {
  view = await renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <DocumentTabStrip projectId="p1" project={PROJECT} tabs={TABS} {...props} />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return view;
};

const back = () => view.container.querySelector('[data-testid="tab-row-project"]');
const more = () => view.container.querySelector('[data-testid="tab-row-more"]');
const menuItems = () => all(document.body, '[role="menuitem"]');
const openMore = () =>
  view.step(() =>
    more().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })),
  );

afterEach(async () => {
  if (view) await view.unmount();
  view = null;
});

describe('DocumentTabStrip', () => {
  it('draws the way back, the name and every tab as a link, with no breadcrumb', async () => {
    await mount({ document: { name: 'One' } });
    // The project screens have the breadcrumb. This band is unlike them.
    expect(view.container.querySelector('nav[aria-label="Breadcrumb"]')).toBeNull();
    expect(view.container.textContent).not.toContain('Projects');
    expect(back().tagName).toBe('A');
    expect(back().getAttribute('href')).toBe(appRoutes().documents('p1'));
    expect(back().textContent).toBe('Ay');
    expect(texts(view.container, '[role="tab"]')).toEqual(['Text', 'Details']);
    // The tab standing on this path is the one that is on.
    const active = all(view.container, '[role="tab"]').find(
      (t) => t.getAttribute('data-state') === 'active',
    );
    expect(active.textContent).toBe('Details');
  });

  it('draws the tabs as a segmented track, not the underlined row', async () => {
    await mount({ document: { name: 'One' } });
    const list = view.container.querySelector('[role="tablist"]');
    expect(list.getAttribute('data-variant')).toBe('segmented');
    expect(list.className).toContain('bg-muted');
    expect(list.className).not.toContain('border-b');
    for (const tab of all(view.container, '[role="tab"]')) {
      expect(tab.className).toContain('data-[state=active]:bg-background');
      expect(tab.className).not.toContain('border-b-2');
    }
  });

  // The page body says Loading… once. The link holds an ellipsis and the
  // heading the band's height, so nothing under the band moves down when the
  // names arrive. The tabs beside them do move along.
  it('holds the places of a project and a document not read yet, without a word', async () => {
    await mount({ project: null, document: null });
    expect(back().textContent).toBe('…');
    const heading = view.container.querySelector('h1');
    expect(heading.textContent.trim()).toBe('');
    expect(heading.getAttribute('aria-busy')).toBe('true');
    expect(view.container.textContent).not.toContain('Loading…');
  });

  it('says nothing is loading for a document that failed to load', async () => {
    await mount({ document: null, failed: true });
    expect(back().textContent).toBe('Ay');
    expect(view.container.querySelector('h1')).toBeNull();
    expect(view.container.textContent).not.toContain('Loading…');
    await view.unmount();
    await mount({ project: null, document: null, failed: true });
    expect(back().textContent).toBe('Project');
    expect(view.container.textContent).not.toContain('Loading…');
  });

  // PB-20: a document the reader cannot open has no tabs to go to, and no
  // History to open.
  it('draws no tab row and no actions for a document that failed to load', async () => {
    await mount({
      document: null,
      failed: true,
      tabs: MORE_TABS,
      actions: <button type="button">History</button>,
    });
    expect(view.container.querySelector('[data-testid="document-tab-row"]')).toBeNull();
    expect(all(view.container, '[role="tab"]')).toEqual([]);
    expect(more()).toBeNull();
    expect(view.container.textContent).not.toContain('History');
    // The way back to the project stays.
    expect(back().getAttribute('href')).toBe(appRoutes().documents('p1'));
  });

  it('names the document in a modest heading after the way back and before the tabs', async () => {
    await mount({ document: { name: 'قصة' } });
    const h1 = view.container.querySelector('h1');
    expect(h1.textContent).toBe('قصة');
    expect(h1.getAttribute('title')).toBe('قصة');
    expect(h1.className).toContain('text-lg');
    expect(h1.className).toContain('truncate');
    // A name is data in any script, and the heading is the box that cuts it
    // short: it takes the name's direction, so an Arabic name loses its last
    // words, not its first. The band around it stays left to right.
    expect(h1.getAttribute('dir')).toBe('auto');
    expect(h1.closest('[data-testid="document-tab-row"]').hasAttribute('dir')).toBe(false);
    expect(back().getAttribute('dir')).toBe('auto');
    const order = [
      ...view.container.querySelectorAll('[data-testid="tab-row-project"], h1, [role="tablist"]'),
    ].map((e) => e.tagName.toLowerCase());
    expect(order).toEqual(['a', 'h1', 'div']);
  });

  it('draws the status and the actions at the end of the band', async () => {
    await mount({
      document: { name: 'One' },
      status: <span data-testid="status">Saved</span>,
      actions: <button data-testid="history">History</button>,
    });
    const row = view.container.querySelector('[data-testid="document-tab-row"]');
    const status = row.querySelector('[data-testid="status"]');
    const history = row.querySelector('[data-testid="history"]');
    expect(history).not.toBeNull();
    const end = row.lastElementChild;
    expect(end.className).toContain('ms-auto');
    expect(end.contains(status)).toBe(true);
    expect(end.contains(history)).toBe(true);
    // Saved, then History.
    expect(status.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('counts a tab only when there is something to count', async () => {
    const tabs = [
      { value: 'comments', label: 'Comments', to: '/c', count: 3 },
      { value: 'details', label: 'Details', to: '/d', count: 0 },
    ];
    await mount({ document: { name: 'One' }, tabs });
    expect(texts(view.container, '[role="tab"]')).toEqual(['Comments3', 'Details']);
  });

  it('takes the active tab from the caller where the URL keeps it in the query', async () => {
    const tabs = [
      { value: 'analyze', label: 'Analyze', to: '/projects/p1/documents/d1?tab=analyze' },
      { value: 'details', label: 'Details', to: '/projects/p1/documents/d1?tab=details' },
    ];
    await mount(
      { document: { name: 'One' }, tabs, active: 'analyze' },
      '/projects/p1/documents/d1',
    );
    const active = all(view.container, '[role="tab"]').find(
      (t) => t.getAttribute('data-state') === 'active',
    );
    expect(active.textContent).toBe('Analyze');
    expect(all(view.container, '[role="tab"]').map((t) => t.getAttribute('href'))).toEqual([
      '/projects/p1/documents/d1?tab=analyze',
      '/projects/p1/documents/d1?tab=details',
    ]);
  });

  // The whole band is pinned, so the way back and the name are there however
  // far down the document the reader is.
  it('pins the whole band when sticky, under the header offset', async () => {
    await mount({ document: { name: 'One' }, sticky: true });
    const row = view.container.querySelector('[data-testid="document-tab-row"]');
    expect(row.className).toContain('sticky');
    expect(row.className).toContain('top-[var(--plaid-sticky-top,0px)]');
    expect(row.contains(back())).toBe(true);
    expect(row.contains(view.container.querySelector('h1'))).toBe(true);
    // The strip lays out in its parent's box, or the band could not stay
    // pinned past the strip's own height.
    expect(row.parentElement.className).toBe('contents');
    expect(row.hasAttribute('data-pinned')).toBe(true);
  });

  // The page's scroll padding reads the root's own attribute, not a search of
  // the page for the row (html:has), which ran on every change to the page.
  it('marks the root while its row is pinned, and only then', async () => {
    const root = window.document.documentElement;
    await mount({ document: { name: 'One' }, sticky: true });
    expect(root.hasAttribute('data-plaid-pinned-row')).toBe(true);
    await view.unmount();
    view = null;
    expect(root.hasAttribute('data-plaid-pinned-row')).toBe(false);
    await mount({ document: { name: 'One' } });
    expect(root.hasAttribute('data-plaid-pinned-row')).toBe(false);
  });

  it('pads the band by the inset when the page runs to the edge', async () => {
    await mount({ document: { name: 'One' }, sticky: true, inset: 'px-6' });
    const row = view.container.querySelector('[data-testid="document-tab-row"]');
    expect(row.parentElement.children).toHaveLength(1);
    expect(row.className.split(' ')).toContain('px-6');
  });

  // A narrow window wraps the band, so the scroll padding that keeps a
  // deep-linked row out from under it takes its measured height, not a
  // one-line guess.
  it("hands the pinned band's measured height to the page, and takes it back", async () => {
    const observers = [];
    const Real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb) {
        this.cb = cb;
        this.targets = [];
        observers.push(this);
      }
      observe(el) {
        this.targets.push(el);
      }
      disconnect() {
        this.targets = [];
      }
    };
    const root = window.document.documentElement;
    try {
      await mount({ document: { name: 'One' }, sticky: true });
      const row = view.container.querySelector('[data-testid="document-tab-row"]');
      const watcher = observers.find((o) => o.targets.includes(row));
      expect(watcher).toBeTruthy();
      Object.defineProperty(row, 'offsetHeight', { configurable: true, value: 93 });
      watcher.cb([]);
      expect(root.style.getPropertyValue('--plaid-tab-row-height')).toBe('93px');
      await view.unmount();
      view = null;
      expect(root.style.getPropertyValue('--plaid-tab-row-height')).toBe('');

      // A strip that is not pinned measures nothing.
      await mount({ document: { name: 'One' } });
      const flat = view.container.querySelector('[data-testid="document-tab-row"]');
      expect(observers.some((o) => o.targets.includes(flat))).toBe(false);
      expect(root.style.getPropertyValue('--plaid-tab-row-height')).toBe('');
    } finally {
      globalThis.ResizeObserver = Real;
    }
  });

  it('turns every tab and More into a disabled button while the body is busy', async () => {
    await mount(
      { document: { name: 'One' }, disabled: true, tabs: MORE_TABS },
      '/projects/p1/documents/d1/edit',
    );
    const tabs = all(view.container, '[role="tab"]');
    expect(tabs.every((t) => t.tagName === 'BUTTON' && t.disabled)).toBe(true);
    expect(more().disabled).toBe(true);
  });

  // A press on the tab already showing changes no tab, and it is still the
  // reader's pick (FLK1-2): the shell hears it through `onPick`.
  it('says a tab was pressed, the one showing too, and a key in the row', async () => {
    const picks = [];
    await mount({ document: { name: 'One' }, onPick: (e) => picks.push(e.type) });
    const showing = all(view.container, '[role="tab"]').find(
      (t) => t.getAttribute('data-state') === 'active',
    );
    await view.step(() =>
      showing.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })),
    );
    await view.step(() =>
      showing.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' })),
    );
    expect(picks).toEqual(['pointerdown', 'keydown']);
  });
});

describe('More, on the document band', () => {
  it('keeps a `more` tab out of the row and lists it in the menu, as a link', async () => {
    await mount({ document: { name: 'One' }, tabs: MORE_TABS }, '/projects/p1/documents/d1/edit');
    expect(texts(view.container, '[role="tab"]')).toEqual(['Text', 'Comments']);
    expect(more().textContent).toBe('More');
    expect(more().getAttribute('aria-haspopup')).toBe('menu');
    await openMore();
    const items = menuItems();
    expect(items.map((i) => i.textContent)).toEqual(['Export', 'Details']);
    expect(items.every((i) => i.tagName === 'A')).toBe(true);
    expect(items.map((i) => i.getAttribute('href'))).toEqual([
      '/projects/p1/documents/d1/export',
      '/projects/p1/documents/d1/details',
    ]);
  });

  // The reader sees where they are: the `more` tab they are on is in the row,
  // last before More, and the menu lists the rest.
  it('draws the active `more` tab in the row, just before More', async () => {
    await mount(
      { document: { name: 'One' }, tabs: MORE_TABS },
      '/projects/p1/documents/d1/details',
    );
    expect(texts(view.container, '[role="tab"]')).toEqual(['Text', 'Comments', 'Details']);
    const active = all(view.container, '[role="tab"]').find(
      (t) => t.getAttribute('data-state') === 'active',
    );
    expect(active.textContent).toBe('Details');
    await openMore();
    expect(menuItems().map((i) => i.textContent)).toEqual(['Export']);
  });

  it('draws no More where no tab carries `more`', async () => {
    await mount({ document: { name: 'One' } });
    expect(more()).toBeNull();
  });

  it('goes to the tab picked from the menu, and says it was a pick', async () => {
    const picks = [];
    await mount(
      { document: { name: 'One' }, tabs: MORE_TABS, onPick: (e) => picks.push(e.type) },
      '/projects/p1/documents/d1/edit',
    );
    await openMore();
    const details = menuItems().find((i) => i.textContent === 'Details');
    await view.step(() =>
      details.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
      ),
    );
    await view.step(() => {});
    expect(path).toBe('/projects/p1/documents/d1/details');
    expect(picks).toContain('click');
    // The pick closes the menu, as any menu item does.
    expect(menuItems()).toEqual([]);
  });

  // Cmd-click is the browser's: a new browser tab, and this one stays.
  // The router draws the picked tab a moment later, and a click on the tab
  // still showing, made in that moment, means going back to it.
  it('goes back to the tab still showing when it is pressed right after a pick', async () => {
    await mount({ document: { name: 'One' }, tabs: MORE_TABS }, '/projects/p1/documents/d1/edit');
    await openMore();
    const showing = all(view.container, '[role="tab"]')[0];
    await view.step(() => {
      menuItems()[1].click();
      showing.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(path).toBe('/projects/p1/documents/d1/edit');
  });

  it('leaves a modified click on an item to the browser', async () => {
    await mount({ document: { name: 'One' }, tabs: MORE_TABS }, '/projects/p1/documents/d1/edit');
    await openMore();
    const details = menuItems().find((i) => i.textContent === 'Details');
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    // jsdom does not follow links, so the event is only looked at.
    await view.step(() => details.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(false);
    expect(path).toBe('/projects/p1/documents/d1/edit');
  });

  // umr's repair on open turns the strip disabled once the body has mounted,
  // and a menu the reader opened before that must not move the screen on.
  it('closes an open menu when the strip turns disabled, and keeps it shut after', async () => {
    const strip = (disabled) => (
      <MemoryRouter initialEntries={['/projects/p1/documents/d1/edit']}>
        <DocumentTabStrip
          projectId="p1"
          project={PROJECT}
          document={{ name: 'One' }}
          tabs={MORE_TABS}
          disabled={disabled}
        />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    );
    view = await renderComponent(strip(false));
    await openMore();
    expect(menuItems()).toHaveLength(2);
    await view.rerender(strip(true));
    expect(menuItems()).toEqual([]);
    await view.rerender(strip(false));
    expect(menuItems()).toEqual([]);
    expect(path).toBe('/projects/p1/documents/d1/edit');
  });
});
