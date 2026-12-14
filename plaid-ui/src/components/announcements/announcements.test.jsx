// The shell's announcements: the bell's dot and panel, the full list, and the
// dialog for an important one. Mounted as the shell mounts them, on the real
// client with a fake transport that holds each reader's read state as the
// server does.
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

const note = (id, over = {}) => ({
  id,
  title: `Title ${id}`,
  body: `Body of **${id}**`,
  important: false,
  expiresAt: null,
  createdAt: `2026-12-0${id.slice(-1)}T10:00:00.000000000Z`,
  createdBy: 'admin@example.com',
  updatedAt: `2026-12-0${id.slice(-1)}T10:00:00.000000000Z`,
  read: false,
  readAt: null,
  ...over,
});

// The server: the list newest first, and a mark that sticks. `rows` is shared
// by every client made from it, as one reader's state is shared by browsers.
// It answers the list whole, the flag noted: the page must not show an
// expired one even when a list carries it (one that expired since).
const server = (rows) => {
  const state = { rows: rows.map((r) => ({ ...r })) };
  state.client = () =>
    fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/announcements') {
          const sorted = [...state.rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
          return { entries: sorted.map((r) => ({ ...r })), nextCursor: null };
        }
        const read = path.match(/^\/api\/v1\/announcements\/([^/]+)\/read$/);
        if (method === 'POST' && read) {
          const row = state.rows.find((r) => r.id === read[1]);
          row.read = true;
          return { ...row };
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
        <AnnouncementsBell
          client={client}
          announcements={announcements}
          notifications={notifications}
        />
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
const titles = (root) => all(root, 'article h3').map((h) => h.textContent);
const readCalls = (client) =>
  client.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/read')).map((r) => r.path);
const dialog = () =>
  [...document.querySelectorAll('[role="dialog"]')].find(
    (d) => !d.closest('[data-radix-popper-content-wrapper]'),
  ) ?? null;

const openPanel = async (view) => {
  await view.step(() => bell().click());
  await settle(view);
};

describe('the bell', () => {
  it('has a dot for a current announcement not yet read, and none once all are read', async () => {
    const s = server([note('a1', { read: true }), note('a2')]);
    const view = await mount(s.client());
    expect(dot()).not.toBeNull();
    await view.unmount();

    s.rows[1].read = true;
    const again = await mount(s.client());
    expect(bell()).not.toBeNull();
    expect(dot()).toBeNull();
    await again.unmount();
  });

  it('says in its name when something is unread', async () => {
    const s = server([note('a1')]);
    const view = await mount(s.client());
    expect(bell().getAttribute('aria-label')).toBe('Notifications, unread');
    expect(bell().getAttribute('title')).toBe('Notifications');
    await openPanel(view);
    expect(bell().getAttribute('aria-label')).toBe('Notifications');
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
          return { entries: [note('a1')], nextCursor: null };
        }
        return method === 'POST' ? {} : undefined;
      },
    });
    const view = await mount(client);
    await openPanel(view);
    expect(titles(panel())).toEqual(['Title a1']);
    await view.step(async () => releaseFirst());
    await settle(view);
    expect(titles(panel())).toEqual(['Title a1']);
    await view.unmount();
  });

  it('is quiet when a mark is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    notifyError.mockClear();
    const client = fakeClient({
      answer: ({ method, path }) => {
        if (method === 'GET' && path === '/api/v1/announcements') {
          return { entries: [note('a1')], nextCursor: null };
        }
        if (method === 'POST') throw Object.assign(new Error('HTTP 404'), { status: 404 });
        return undefined;
      },
    });
    const view = await mount(client);
    await openPanel(view);
    expect(readCalls(client)).toEqual(['/api/v1/announcements/a1/read']);
    expect(notifyError).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
    await view.unmount();
  });

  it('has no dot for an unread one that has expired', async () => {
    const s = server([note('a1', { expiresAt: PAST })]);
    const view = await mount(s.client());
    expect(dot()).toBeNull();
    await view.unmount();
  });

  it('marks what the panel shows read, and draws it as new while it stays open', async () => {
    const s = server([note('a1', { read: true }), note('a2'), note('a3')]);
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);

    // Newest first, the two unread drawn as new, the body as Markdown.
    expect(titles(panel())).toEqual(['Title a3', 'Title a2', 'Title a1']);
    const unread = all(panel(), 'article[data-unread]').map(
      (a) => a.querySelector('h3').textContent,
    );
    expect(unread).toEqual(['Title a3', 'Title a2']);
    expect(panel().querySelector('article strong')?.textContent).toBe('a3');

    // Read on the server, one call each, and the dot gone at once.
    expect(readCalls(client).sort()).toEqual([
      '/api/v1/announcements/a2/read',
      '/api/v1/announcements/a3/read',
    ]);
    expect(dot()).toBeNull();
    // The panel read the list again on opening.
    const lists = client.requests.filter(
      (r) => r.method === 'GET' && r.path === '/api/v1/announcements',
    );
    expect(lists.length).toBe(2);
    await view.unmount();
  });

  it('says so in one line when there are none', async () => {
    const view = await mount(server([]).client());
    await openPanel(view);
    expect(panel().textContent).toContain('No announcements.');
    expect(all(panel(), 'article')).toEqual([]);
    await view.unmount();
  });

  it('leaves an expired one out of the panel and shows it, marked, in the full list', async () => {
    const s = server([
      note('a1', { expiresAt: PAST, read: true }),
      note('a2', { expiresAt: FUTURE }),
    ]);
    const client = s.client();
    const view = await mount(client);
    await openPanel(view);
    expect(titles(panel())).toEqual(['Title a2']);
    // The panel asks for the current ones only.
    expect(client.requests.every((r) => r.query['include-expired'] === undefined)).toBe(true);

    await view.step(() => byText(panel(), 'button', 'All announcements').click());
    await settle(view);
    const list = dialog();
    expect(list.textContent).toContain('All announcements');
    expect(titles(list)).toEqual(['Title a2', 'Title a1']);
    const [current, expired] = all(list, 'article');
    expect(current.textContent).not.toContain('Expired');
    expect(expired.textContent).toContain('Expired');
    const pageRead = client.requests.at(-1);
    expect(pageRead.query['include-expired']).toBe('true');
    expect(pageRead.query.limit).toBe('25');
    await view.unmount();
  });

  it('pages the full list with Show more', async () => {
    const pages = {
      '': { entries: [note('a2')], nextCursor: 'c1' },
      c1: { entries: [note('a1')], nextCursor: null },
    };
    const client = fakeClient({
      answer: ({ method, path, query }) => {
        if (method !== 'GET' || path !== '/api/v1/announcements') return undefined;
        if (query['include-expired'] !== 'true') return { entries: [], nextCursor: null };
        return pages[query.cursor ?? ''];
      },
    });
    const view = await mount(client);
    await openPanel(view);
    await view.step(() => byText(panel(), 'button', 'All announcements').click());
    await settle(view);
    expect(titles(dialog())).toEqual(['Title a2']);
    await view.step(() => byText(dialog(), 'button', 'Show more').click());
    await settle(view);
    expect(titles(dialog())).toEqual(['Title a2', 'Title a1']);
    expect(byText(dialog(), 'button', 'Show more')).toBeNull();
    await view.unmount();
  });
});

describe('an important announcement', () => {
  it('opens in a dialog, oldest first, one at a time, and OK marks it read', async () => {
    const s = server([
      note('a1', { important: true }),
      note('a2'),
      note('a3', { important: true }),
      note('a4', { important: true, read: true }),
    ]);
    const client = s.client();
    const view = await mount(client);

    expect(dialog().querySelector('h2').textContent).toBe('Title a1');
    expect(dialog().querySelector('strong').textContent).toBe('a1');
    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(readCalls(client)).toEqual(['/api/v1/announcements/a1/read']);

    expect(dialog().querySelector('h2').textContent).toBe('Title a3');
    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(readCalls(client)).toEqual([
      '/api/v1/announcements/a1/read',
      '/api/v1/announcements/a3/read',
    ]);
    expect(dialog()).toBeNull();
    // The one that is not important is still unread, for the bell.
    expect(dot()).not.toBeNull();
    await view.unmount();
  });

  it('is closed by OK alone: no close button, and Esc or a click outside leave it open and unread', async () => {
    const s = server([note('a1', { important: true })]);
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
    expect(readCalls(client)).toEqual([]);

    await view.step(() => byText(dialog(), 'button', 'OK').click());
    await settle(view);
    expect(dialog()).toBeNull();
    expect(readCalls(client)).toEqual(['/api/v1/announcements/a1/read']);
    await view.unmount();
  });

  it('does not come back after OK, on this page or in another browser', async () => {
    const s = server([note('a1', { important: true })]);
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
    const s = server([note('a1', { important: true, expiresAt: PAST })]);
    const view = await mount(s.client());
    expect(dialog()).toBeNull();
    await view.unmount();
  });
});
