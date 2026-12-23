// The bell's one feed: the reader's notifications and the server's current
// announcements in one list, the dot, marking one or all read, and the dialog
// for an important announcement. Mounted as the shell mounts them, on the
// real client with a fake transport that holds each reader's read state as
// the server does.
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all, byText } from '../../test/renderComponent.jsx';
import { fakeClient } from '../../../../plaid-client-js/src/testing.js';
import { useAnnouncements } from './useAnnouncements.js';
import { useNotifications } from '../notifications/useNotifications.js';
import { AnnouncementsBell } from './AnnouncementsBell.jsx';
import { ImportantAnnouncement } from './ImportantAnnouncement.jsx';
import { notifyError } from '../../lib/notify.js';

vi.mock('../../lib/notify.js', () => ({ notifyError: vi.fn(), notifySuccess: vi.fn() }));

const PAST = '2020-01-01T00:00:00.000000000Z';
const FUTURE = '2999-01-01T00:00:00.000000000Z';

// An announcement posted on day `day` of December.
const note = (id, day, over = {}) => ({
  id,
  title: `Title ${id}`,
  body: `Body of **${id}**`,
  important: false,
  expiresAt: null,
  createdAt: `2026-12-${day}T10:00:00.000000000Z`,
  createdBy: 'admin@example.com',
  updatedAt: `2026-12-${day}T10:00:00.000000000Z`,
  read: false,
  readAt: null,
  ...over,
});

// A notification sent on day `day` of December.
const notice = (id, day, over = {}) => ({
  id,
  recipient: 'user1@example.com',
  project: 'p1',
  projectName: 'Tsez',
  kind: 'test.plain',
  title: `Title ${id}`,
  body: null,
  link: null,
  data: null,
  createdAt: `2026-12-${day}T10:00:00.000000000Z`,
  createdBy: 'admin@example.com',
  read: false,
  readAt: null,
  ...over,
});

const newestFirst = (rows) =>
  [...rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map((r) => ({ ...r }));

const refused = () => Object.assign(new Error('HTTP 500'), { status: 500 });

// The server: both lists newest first, and marks that stick. `refuse` names
// the marks that answer 500 (`read-all`, or an announcement's id). The rows
// are shared by every client made from it, as one reader's state is shared by
// browsers. It answers the announcements whole, the flag noted: the page must
// not show an expired one even when a list carries it.
const server = ({ notes = [], notices = [], refuse = [] } = {}) => {
  const state = { notes: notes.map((r) => ({ ...r })), notices: notices.map((r) => ({ ...r })) };
  state.client = () =>
    fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/announcements') {
          return { entries: newestFirst(state.notes), nextCursor: null };
        }
        if (method === 'GET' && path === '/api/v1/notifications') {
          const entries = newestFirst(state.notices);
          return { entries, nextCursor: null, unreadCount: entries.filter((r) => !r.read).length };
        }
        const posted = path.match(/^\/api\/v1\/announcements\/([^/]+)\/read$/);
        if (method === 'POST' && posted) {
          if (refuse.includes(posted[1])) throw refused();
          const row = state.notes.find((r) => r.id === posted[1]);
          row.read = true;
          return { ...row };
        }
        const one = path.match(/^\/api\/v1\/notifications\/([^/]+)\/read$/);
        if (method === 'POST' && one) {
          const row = state.notices.find((r) => r.id === one[1]);
          row.read = true;
          return { ...row };
        }
        if (method === 'POST' && path === '/api/v1/notifications/read-all') {
          if (refuse.includes('read-all')) throw refused();
          const n = state.notices.filter((r) => !r.read).length;
          for (const r of state.notices) r.read = true;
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
    <>
      <header>
        <AnnouncementsBell announcements={announcements} notifications={notifications} />
      </header>
      <ImportantAnnouncement announcements={announcements} />
    </>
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
const feed = () => panel().querySelector('ul[aria-labelledby="bell-feed"]');
const rows = () => (feed() ? all(feed(), ':scope > li') : []);
const title = (li) => li.querySelector('[data-notice-title]').textContent;
const titles = () => rows().map(title);
const unreadTitles = () =>
  rows()
    .filter((li) => li.dataset.unread)
    .map(title);
const row = (name) => rows().find((li) => title(li) === name);
const posts = (client) => client.requests.filter((r) => r.method === 'POST').map((r) => r.path);
const dialog = () =>
  [...document.querySelectorAll('[role="dialog"]')].find(
    (d) => !d.closest('[data-radix-popper-content-wrapper]'),
  ) ?? null;

const openPanel = async (view) => {
  await view.step(() => bell().click());
  await settle(view);
};

const clickMarkAll = async (view) => {
  await view.step(() => byText(panel(), 'button', 'Mark all read').click());
  await settle(view);
};

describe('the bell’s feed', () => {
  it('is one list, newest first across both kinds, with no heading but its name', async () => {
    const s = server({
      notes: [note('a1', '01', { read: true }), note('a3', '03')],
      notices: [notice('n2', '02', { body: 'Out of memory.' }), notice('n4', '04', { read: true })],
    });
    const view = await mount(s.client());
    await openPanel(view);
    expect(titles()).toEqual(['Title n4', 'Title a3', 'Title n2', 'Title a1']);
    expect(unreadTitles()).toEqual(['Title a3', 'Title n2']);
    expect(all(panel(), 'ul')).toHaveLength(1);
    expect(panel().querySelector('#bell-feed').textContent).toBe('Notifications');
    expect(all(panel(), 'h1, h2, h3, h4').map((h) => h.textContent)).toEqual(['Notifications']);
    expect(panel().textContent).not.toMatch(/announcement/i);

    // One row shape: the announcement's body as Markdown and no project, the
    // notice's body as text and its project, and the day on both.
    const a3 = row('Title a3');
    expect(a3.querySelector('strong')?.textContent).toBe('a3');
    expect(a3.querySelector('time').getAttribute('dateTime')).toBe(
      '2026-12-03T10:00:00.000000000Z',
    );
    expect(a3.textContent).not.toContain('Tsez');
    const n2 = row('Title n2');
    expect(n2.textContent).toContain('Out of memory.');
    expect(n2.textContent).toContain('Tsez');
    // An unread row's control says so to a screen reader, and only those.
    expect(a3.querySelector('button').textContent).toContain('Unread');
    expect(n2.querySelector('button').textContent).toContain('Unread');
    expect(row('Title a1').textContent).not.toContain('Unread');
    expect(row('Title n4').textContent).not.toContain('Unread');
    await view.unmount();
  });

  it('lights the dot while anything is unread, of either kind', async () => {
    const onlyNote = server({
      notes: [note('a1', '01')],
      notices: [notice('n1', '02', { read: true })],
    });
    let view = await mount(onlyNote.client());
    expect(dot()).not.toBeNull();
    expect(bell().getAttribute('aria-label')).toBe('Notifications, unread');
    await view.unmount();

    const onlyNotice = server({
      notes: [note('a1', '01', { read: true })],
      notices: [notice('n1', '02')],
    });
    view = await mount(onlyNotice.client());
    expect(dot()).not.toBeNull();
    await view.unmount();

    const none = server({
      notes: [note('a1', '01', { read: true })],
      notices: [notice('n1', '02', { read: true })],
    });
    view = await mount(none.client());
    expect(dot()).toBeNull();
    expect(bell().getAttribute('aria-label')).toBe('Notifications');
    await view.unmount();
  });

  it('marks nothing read when the panel opens, and reads both lists again', async () => {
    const s = server({ notes: [note('a1', '01')], notices: [notice('n1', '02')] });
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);
    expect(posts(client)).toEqual([]);
    expect(unreadTitles()).toEqual(['Title n1', 'Title a1']);
    expect(dot()).not.toBeNull();
    const reads = (path) =>
      client.requests.filter((r) => r.method === 'GET' && r.path === path).length;
    expect(reads('/api/v1/announcements')).toBe(2);
    expect(reads('/api/v1/notifications')).toBe(2);
    // Closed and opened again, still unread.
    await view.step(() => bell().click());
    await openPanel(view);
    expect(unreadTitles()).toEqual(['Title n1', 'Title a1']);
    await view.unmount();
  });

  it('marks one announcement read when its row is clicked, and only that one', async () => {
    const s = server({ notes: [note('a1', '01'), note('a2', '02')] });
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);
    await view.step(() => row('Title a1').querySelector('button').click());
    await settle(view);
    expect(posts(client)).toEqual(['/api/v1/announcements/a1/read']);
    expect(unreadTitles()).toEqual(['Title a2']);
    expect(dot()).not.toBeNull();

    // Anywhere on the row.
    await view.step(() => row('Title a2').querySelector('time').click());
    await settle(view);
    expect(posts(client)).toEqual([
      '/api/v1/announcements/a1/read',
      '/api/v1/announcements/a2/read',
    ]);
    expect(dot()).toBeNull();
    // A read row has no control and asks nothing more of the server.
    expect(row('Title a2').querySelector('button')).toBeNull();
    await view.step(() => row('Title a2').click());
    await settle(view);
    expect(posts(client)).toHaveLength(2);
    expect(s.notes.every((r) => r.read)).toBe(true);
    await view.unmount();
  });

  it('marks an announcement read when a link in its body is followed', async () => {
    const s = server({
      notes: [note('a1', '01', { body: 'See [the schedule](https://example.com/s).' })],
    });
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);
    const link = row('Title a1').querySelector('.md-body a');
    expect(link.getAttribute('href')).toBe('https://example.com/s');
    link.addEventListener('click', (e) => e.preventDefault());
    await view.step(() => link.click());
    await settle(view);
    expect(posts(client)).toEqual(['/api/v1/announcements/a1/read']);
    await view.unmount();
  });

  it('marks every row read with Mark all read, through both endpoints', async () => {
    notifyError.mockClear();
    const s = server({
      notes: [note('a1', '01'), note('a2', '02', { read: true }), note('a3', '03')],
      notices: [notice('n1', '04'), notice('n2', '05', { read: true })],
    });
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);
    await clickMarkAll(view);
    expect(posts(client).sort()).toEqual([
      '/api/v1/announcements/a1/read',
      '/api/v1/announcements/a3/read',
      '/api/v1/notifications/read-all',
    ]);
    expect(unreadTitles()).toEqual([]);
    expect(dot()).toBeNull();
    expect(byText(panel(), 'button', 'Mark all read')).toBeNull();
    expect(s.notes.every((r) => r.read)).toBe(true);
    expect(s.notices.every((r) => r.read)).toBe(true);
    expect(notifyError).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('marks the announcements read when the notifications’ endpoint fails, and says so once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    notifyError.mockClear();
    const s = server({
      notes: [note('a1', '01'), note('a2', '02')],
      notices: [notice('n1', '03')],
      refuse: ['read-all'],
    });
    const view = await mount(s.client());
    await openPanel(view);
    await clickMarkAll(view);
    expect(s.notes.every((r) => r.read)).toBe(true);
    expect(s.notices[0].read).toBe(false);
    // The refused one is drawn unread again, as the server has it.
    expect(unreadTitles()).toEqual(['Title n1']);
    expect(dot()).not.toBeNull();
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0][1]).toBe('Failed to mark all read');
    await view.unmount();
  });

  it('marks the notifications read when an announcement’s mark fails, and says so once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    notifyError.mockClear();
    const s = server({
      notes: [note('a1', '01'), note('a2', '02')],
      notices: [notice('n1', '03')],
      refuse: ['a1', 'a2'],
    });
    const view = await mount(s.client());
    await openPanel(view);
    await clickMarkAll(view);
    expect(s.notices[0].read).toBe(true);
    expect(s.notes.some((r) => r.read)).toBe(false);
    expect(unreadTitles()).toEqual(['Title a2', 'Title a1']);
    expect(notifyError).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('is quiet when one row’s mark is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    notifyError.mockClear();
    const s = server({ notes: [note('a1', '01')], refuse: ['a1'] });
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);
    await view.step(() => row('Title a1').querySelector('button').click());
    await settle(view);
    expect(posts(client)).toEqual(['/api/v1/announcements/a1/read']);
    expect(notifyError).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
    expect(unreadTitles()).toEqual(['Title a1']);
    await view.unmount();
  });

  it('keeps the newer list when an older read answers last', async () => {
    let first = true;
    let releaseFirst;
    const client = fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/announcements') {
          if (first) {
            first = false;
            return new Promise((r) => {
              releaseFirst = () => r({ entries: [], nextCursor: null });
            });
          }
          return { entries: [note('a1', '01')], nextCursor: null };
        }
        return method === 'POST' ? {} : undefined;
      },
    });
    const view = await mount(client);
    await openPanel(view);
    expect(titles()).toEqual(['Title a1']);
    await view.step(async () => releaseFirst());
    await settle(view);
    expect(titles()).toEqual(['Title a1']);
    await view.unmount();
  });

  it('leaves out an announcement that has expired, and its dot', async () => {
    const s = server({
      notes: [
        note('a1', '01', { expiresAt: PAST }),
        note('a2', '02', { read: true, expiresAt: FUTURE }),
      ],
    });
    const client = s.client();
    const view = await mount(client);
    expect(dot()).toBeNull();
    await openPanel(view);
    expect(titles()).toEqual(['Title a2']);
    expect(client.requests.every((r) => r.query['include-expired'] === undefined)).toBe(true);
    await view.unmount();
  });

  it('says so in one line when there is nothing, or when a list did not load', async () => {
    const empty = await mount(server().client());
    await openPanel(empty);
    expect(feed()).toBeNull();
    expect(panel().textContent).toContain('No notifications.');
    expect(byText(panel(), 'button', 'Mark all read')).toBeNull();
    await empty.unmount();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const half = fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/announcements') {
          return { entries: [note('a1', '01')], nextCursor: null };
        }
        if (method === 'GET' && path === '/api/v1/notifications') throw refused();
        return undefined;
      },
    });
    const view = await mount(half);
    await openPanel(view);
    expect(titles()).toEqual(['Title a1']);
    expect(panel().textContent).toContain('Not all loaded.');
    await view.unmount();

    const down = fakeClient({
      answer: () => {
        throw refused();
      },
    });
    const none = await mount(down);
    await openPanel(none);
    expect(panel().textContent).toContain('Not loaded.');
    expect(panel().textContent).not.toContain('Not all loaded.');
    await none.unmount();
  });
});

describe('an important announcement', () => {
  it('opens in a dialog, oldest first, one at a time, OK marks it read, and it is in the feed', async () => {
    const s = server({
      notes: [
        note('a1', '01', { important: true }),
        note('a2', '02'),
        note('a3', '03', { important: true }),
        note('a4', '04', { important: true, read: true }),
      ],
    });
    const client = s.client();
    const view = await mount(client);

    expect(dialog().querySelector('h2').textContent).toBe('Title a1');
    expect(dialog().querySelector('strong').textContent).toBe('a1');
    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(posts(client)).toEqual(['/api/v1/announcements/a1/read']);

    expect(dialog().querySelector('h2').textContent).toBe('Title a3');
    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(posts(client)).toEqual([
      '/api/v1/announcements/a1/read',
      '/api/v1/announcements/a3/read',
    ]);
    expect(dialog()).toBeNull();
    // The one that is not important is still unread, for the bell.
    expect(dot()).not.toBeNull();

    // In the feed like any other row, read once OK was pressed.
    await openPanel(view);
    expect(titles()).toEqual(['Title a4', 'Title a3', 'Title a2', 'Title a1']);
    expect(unreadTitles()).toEqual(['Title a2']);
    await view.unmount();
  });

  it('is closed by OK alone: no close button, and Esc or a click outside leave it open and unread', async () => {
    const s = server({ notes: [note('a1', '01', { important: true })] });
    const client = s.client();
    const view = await mount(client);
    const ok = byText(dialog(), 'button', 'OK');
    // Opening does not put a key typed elsewhere on OK.
    expect(document.activeElement).not.toBe(ok);
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(all(dialog(), 'button').map((b) => b.textContent.trim())).toEqual(['OK']);

    await view.step(() =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    await settle(view);
    const overlay = document.querySelector('[data-state="open"].fixed.inset-0');
    if (overlay) {
      await view.step(() => {
        overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        overlay.click();
      });
      await settle(view);
    }
    expect(dialog()).not.toBeNull();
    expect(posts(client)).toEqual([]);

    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(dialog()).toBeNull();
    expect(posts(client)).toEqual(['/api/v1/announcements/a1/read']);
    await view.unmount();
  });

  // ui-shared-r4#2: deleted while it was on screen, its mark was refused, so it
  // was unread again and OK opened it again, with no other way out.
  it('goes at OK even where the server refuses the mark', async () => {
    const s = server({ notes: [note('a1', '01', { important: true })], refuse: ['a1'] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = await mount(s.client());
    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(dialog()).toBeNull();
    // The bell still has it unread.
    expect(dot()).not.toBeNull();
    await view.unmount();
    vi.restoreAllMocks();
  });

  it('does not come back after OK, on this page or in another browser', async () => {
    const s = server({ notes: [note('a1', '01', { important: true })] });
    const view = await mount(s.client());
    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(dialog()).toBeNull();
    // The panel reads the list again: still not shown.
    await openPanel(view);
    expect(byText(document.body, 'button', 'OK')).toBeNull();
    await view.unmount();

    // Another browser: a new client, the read state from the server.
    const other = await mount(s.client());
    expect(dialog()).toBeNull();
    await other.unmount();
  });

  it('is not shown once it has expired', async () => {
    const s = server({ notes: [note('a1', '01', { important: true, expiresAt: PAST })] });
    const view = await mount(s.client());
    expect(dialog()).toBeNull();
    await view.unmount();
  });
});
