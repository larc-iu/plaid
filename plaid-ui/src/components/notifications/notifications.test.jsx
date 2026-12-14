// The reader's notifications in the shell's bell: the dot, the rows, following
// a link, Mark all read, and a kind an app renders itself. Mounted as the
// shell mounts them, on the real client with a fake transport that holds the
// reader's notifications as the server does.
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all, byText } from '../../test/renderComponent.jsx';
import { fakeClient } from '../../../../plaid-client-js/src/testing.js';
import { useAnnouncements } from '../announcements/useAnnouncements.js';
import { AnnouncementsBell } from '../announcements/AnnouncementsBell.jsx';
import { useNotifications } from './useNotifications.js';
import { noticeHref, noticeText, registerNotificationKind } from './notificationKinds.js';
import { FOLLOW_WAIT_MS } from './NotificationItem.jsx';

const notice = (id, over = {}) => ({
  id,
  recipient: 'user1@example.com',
  project: 'p1',
  projectName: 'Tsez',
  kind: 'test.plain',
  title: `Title ${id}`,
  body: null,
  link: null,
  data: null,
  createdAt: `2026-12-1${id.slice(-1)}T10:00:00.000000000Z`,
  createdBy: 'admin@example.com',
  read: false,
  readAt: null,
  ...over,
});

// The server: the reader's notices newest first, and marks that stick.
const server = (rows) => {
  const state = { rows: rows.map((r) => ({ ...r })) };
  state.client = fakeClient({
    answer: ({ method, path }) => {
      if (method === 'GET' && path === '/api/v1/notifications') {
        const sorted = [...state.rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        return {
          entries: sorted.map((r) => ({ ...r })),
          nextCursor: null,
          unreadCount: sorted.filter((r) => !r.read).length,
        };
      }
      const read = path.match(/^\/api\/v1\/notifications\/([^/]+)\/read$/);
      if (method === 'POST' && read) {
        const row = state.rows.find((r) => r.id === read[1]);
        row.read = true;
        return { ...row };
      }
      if (method === 'POST' && path === '/api/v1/notifications/read-all') {
        const n = state.rows.filter((r) => !r.read).length;
        for (const r of state.rows) r.read = true;
        return { count: n };
      }
      return undefined;
    },
  });
  return state;
};

const Shell = ({ client }) => {
  const announcements = useAnnouncements(client);
  const notifications = useNotifications(client);
  return (
    <header>
      <AnnouncementsBell announcements={announcements} notifications={notifications} />
    </header>
  );
};

const settle = async (view) => {
  for (let i = 0; i < 4; i++) await view.step(() => new Promise((r) => setTimeout(r, 0)));
};

const mount = async (client) => {
  const view = await renderComponent(<Shell client={client} />);
  await settle(view);
  return view;
};

const bell = () => document.querySelector('header button[title="Notifications"]');
const dot = () => bell().querySelector('[data-testid="bell-unread"]');
const panel = () => document.querySelector('[data-radix-popper-content-wrapper]');
const rows = () => all(panel(), 'ul[aria-labelledby="bell-feed"] > li');
const rowTitles = () => rows().map((li) => li.querySelector('[data-notice-title]').textContent);
const unreadTitles = () =>
  rows()
    .filter((li) => li.dataset.unread)
    .map((li) => li.querySelector('[data-notice-title]').textContent);
const posts = (client) => client.requests.filter((r) => r.method === 'POST').map((r) => r.path);

const openPanel = async (view) => {
  await view.step(() => bell().click());
  await settle(view);
};

describe('notifications in the bell', () => {
  it('lights the dot while one is unread, and lists them newest first with body, project and day', async () => {
    const s = server([
      notice('n1', { read: true }),
      notice('n2', { body: 'Out of memory.\nTry a smaller batch.' }),
    ]);
    const view = await mount(s.client);
    expect(dot()).not.toBeNull();
    expect(bell().getAttribute('aria-label')).toBe('Notifications, unread');
    await openPanel(view);
    expect(rowTitles()).toEqual(['Title n2', 'Title n1']);
    expect(unreadTitles()).toEqual(['Title n2']);
    const [first] = rows();
    expect(first.textContent).toContain('Out of memory.');
    expect(first.textContent).toContain('Tsez');
    expect(first.querySelector('time').getAttribute('dateTime')).toBe(
      '2026-12-12T10:00:00.000000000Z',
    );
    // Opening the panel marks no notification read.
    expect(posts(s.client)).toEqual([]);
    expect(dot()).not.toBeNull();
    await view.unmount();
  });

  it('has no dot when every one is read, and says so when there are none', async () => {
    const view = await mount(server([notice('n1', { read: true })]).client);
    expect(dot()).toBeNull();
    await view.unmount();

    const empty = await mount(server([]).client);
    await openPanel(empty);
    expect(panel().textContent).toContain('No notifications.');
    expect(byText(panel(), 'button', 'Mark all read')).toBeNull();
    await empty.unmount();
  });

  it('follows a link into this app as an anchor and marks the notice read', async () => {
    const s = server([notice('n1', { link: '/igt/projects/p1?tab=models' })]);
    const view = await mount(s.client);
    await openPanel(view);
    const link = rows()[0].querySelector('a');
    expect(link.getAttribute('href')).toBe('#/projects/p1?tab=models');
    await view.step(() => link.click());
    await settle(view);
    expect(posts(s.client)).toEqual(['/api/v1/notifications/n1/read']);
    expect(dot()).toBeNull();
    // The panel closed on the way.
    expect(panel()).toBeNull();
    await view.unmount();
  });

  it('marks a notice without a link read when its row is clicked', async () => {
    const s = server([notice('n1')]);
    const view = await mount(s.client);
    await openPanel(view);
    await view.step(() => rows()[0].querySelector('button').click());
    await settle(view);
    expect(posts(s.client)).toEqual(['/api/v1/notifications/n1/read']);
    expect(unreadTitles()).toEqual([]);
    expect(dot()).toBeNull();
    // The button is gone, and focus is on its row, still in the panel.
    expect(rows()[0].querySelector('button')).toBeNull();
    expect(document.activeElement).toBe(rows()[0]);
    await view.unmount();
  });

  it('marks all read with one control', async () => {
    const s = server([notice('n1'), notice('n2'), notice('n3', { read: true })]);
    const view = await mount(s.client);
    await openPanel(view);
    expect(unreadTitles()).toEqual(['Title n2', 'Title n1']);
    await view.step(() => byText(panel(), 'button', 'Mark all read').click());
    await settle(view);
    expect(posts(s.client)).toEqual(['/api/v1/notifications/read-all']);
    expect(unreadTitles()).toEqual([]);
    expect(dot()).toBeNull();
    expect(byText(panel(), 'button', 'Mark all read')).toBeNull();
    await view.unmount();
  });

  it('is quiet when a mark is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/notifications') {
          return { entries: [notice('n1')], nextCursor: null, unreadCount: 1 };
        }
        if (method === 'POST') throw Object.assign(new Error('HTTP 404'), { status: 404 });
        return undefined;
      },
    });
    const view = await mount(client);
    await openPanel(view);
    await view.step(() => rows()[0].querySelector('button').click());
    await settle(view);
    expect(console.error).toHaveBeenCalled();
    // Taken back: drawn unread again, the dot with it.
    expect(unreadTitles()).toEqual(['Title n1']);
    expect(dot()).not.toBeNull();
    await view.unmount();
  });

  it('shows a kind an app registered in the app’s words, and any other as sent', async () => {
    registerNotificationKind('test.rendered', (n) => ({
      title: `Rendered ${n.data.runs}`,
      body: `In ${n.projectName}`,
    }));
    const s = server([
      notice('n1', { kind: 'test.rendered', data: { runs: 3 }, title: 'Sent title' }),
      notice('n2', { kind: 'test.unknown', title: 'As sent', body: 'Sent body' }),
    ]);
    const view = await mount(s.client);
    await openPanel(view);
    expect(rowTitles()).toEqual(['As sent', 'Rendered 3']);
    expect(rows()[0].textContent).toContain('Sent body');
    expect(rows()[1].textContent).toContain('In Tsez');
    expect(rows()[1].textContent).not.toContain('Sent title');
    await view.unmount();
  });
});

describe('the bell, holding up', () => {
  it('shows the sent title and body where a renderer throws or gives nothing usable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    registerNotificationKind('test.throws', () => {
      throw new Error('broken renderer');
    });
    registerNotificationKind('test.empty', () => ({ title: '  ' }));
    registerNotificationKind('test.null', () => null);
    const s = server([
      notice('n1', { kind: 'test.throws', title: 'Sent one', body: 'Body one' }),
      notice('n2', { kind: 'test.empty', title: 'Sent two' }),
      notice('n3', { kind: 'test.null', title: 'Sent three' }),
    ]);
    const view = await mount(s.client);
    await openPanel(view);
    expect(rowTitles()).toEqual(['Sent three', 'Sent two', 'Sent one']);
    expect(rows()[2].textContent).toContain('Body one');
    expect(console.error).toHaveBeenCalled();
    await view.unmount();
  });

  it('keeps a renderer’s title and drops a body that is not text', () => {
    registerNotificationKind('test.numberBody', () => ({ title: 'Mine', body: 5 }));
    expect(noticeText(notice('n1', { kind: 'test.numberBody' }))).toEqual({
      title: 'Mine',
      body: null,
    });
  });

  it('reads again when the tab becomes visible', async () => {
    const s = server([notice('n1', { read: true })]);
    const view = await mount(s.client);
    const reads = () =>
      s.client.requests.filter((r) => r.method === 'GET' && r.path === '/api/v1/notifications')
        .length;
    expect(reads()).toBe(1);
    expect(dot()).toBeNull();
    s.rows.push(notice('n2'));
    await view.step(() => document.dispatchEvent(new Event('visibilitychange')));
    await settle(view);
    expect(reads()).toBe(2);
    expect(dot()).not.toBeNull();
    await view.unmount();
  });

  it('aligns each row to its start', async () => {
    const s = server([notice('n1'), notice('n2', { link: '/igt/projects/p1' })]);
    const view = await mount(s.client);
    await openPanel(view);
    for (const li of rows()) {
      expect(li.className).toContain('text-start');
      expect(li.className).not.toContain('text-left');
      const title = li.querySelector('a, button');
      expect(title.className).toContain('text-start');
      expect(title.className).not.toContain('text-left');
    }
    await view.unmount();
  });

  it('goes to another app after a short wait when marking read does not answer', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const client = fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/notifications') {
          return {
            entries: [notice('n1', { link: '/ud/projects/p1' })],
            nextCursor: null,
            unreadCount: 1,
          };
        }
        if (method === 'POST') return new Promise(() => {});
        return undefined;
      },
    });
    try {
      const view = await mount(client);
      await openPanel(view);
      await view.step(() => rows()[0].querySelector('a').click());
      await settle(view);
      expect(assign).not.toHaveBeenCalled();
      await view.step(() => new Promise((r) => setTimeout(r, FOLLOW_WAIT_MS + 50)));
      expect(assign).toHaveBeenCalledTimes(1);
      expect(assign).toHaveBeenCalledWith('/ud/#/projects/p1');
      await view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('noticeHref', () => {
  it('opens a page of this app in place and a page of another app where it is served', () => {
    expect(noticeHref('/igt/projects/p1?tab=models')).toEqual({
      href: '#/projects/p1?tab=models',
      here: true,
    });
    expect(noticeHref('/igt')).toEqual({ href: '#/', here: true });
    expect(noticeHref('/ud/projects/p1')).toEqual({ href: '/ud/#/projects/p1', here: false });
    expect(noticeHref('/umr?x=1')).toEqual({ href: '/umr/#/?x=1', here: false });
    expect(noticeHref('/?x=1')).toEqual({ href: '#/?x=1', here: true });
  });

  it('never leaves the site, whatever the link holds', () => {
    const base = 'https://plaid.example/igt/';
    for (const link of ['/\t\\evil.com', '/\n\\evil.com/x', '/\\evil.com', '/ /evil.com']) {
      const { href } = noticeHref(link);
      expect(new URL(href, base).origin).toBe('https://plaid.example');
    }
  });
});
