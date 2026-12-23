import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all, byText } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';
import { fakeClient } from '../../../../plaid-client-js/src/testing.js';
import { AdminAnnouncements } from './AdminAnnouncements';

// Admin > Announcements: every announcement, expired ones too, and the form
// that posts, changes and deletes one. Every write shows in the list before
// the server answers.

vi.mock('@ui/lib/notify.js', () => ({ notifyError: vi.fn(), notifySuccess: vi.fn() }));
// The rich text editor has its own tests (guidelineMarkdown.test.js). Here it
// is a box of Markdown.
vi.mock('@ui/components/guidelines/GuidelineEditor.jsx', () => ({
  GuidelineEditor: ({ value, onChange }) => (
    <textarea aria-label="Body" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const typeInto = (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

const ROWS = [
  {
    id: 'a2',
    title: 'Maintenance on Friday',
    body: 'The server is **down** from 9.',
    important: true,
    expiresAt: '2999-01-01T09:00:00.000000000Z',
    createdAt: '2026-12-02T10:00:00.000000000Z',
    createdBy: 'admin@example.com',
    updatedAt: '2026-12-02T10:00:00.000000000Z',
    read: false,
    readAt: null,
  },
  {
    id: 'a1',
    title: 'Old news',
    body: 'Gone.',
    important: false,
    expiresAt: '2020-01-01T00:00:00.000000000Z',
    createdAt: '2026-12-01T10:00:00.000000000Z',
    createdBy: 'admin@example.com',
    updatedAt: '2026-12-01T10:00:00.000000000Z',
    read: true,
    readAt: null,
  },
];

// A server that answers the list and /info, and holds each write until the
// test lets it go, so the list can be read before the answer.
const server = () => {
  const held = [];
  const client = fakeClient({
    answer: ({ method, path, body }) => {
      if (method === 'GET' && path === '/api/v1/info')
        return { limits: { announcementTitleLength: 50 } };
      if (method === 'GET' && path === '/api/v1/announcements') {
        return { entries: ROWS.map((r) => ({ ...r })), nextCursor: null };
      }
      if (method === 'GET') return undefined;
      return new Promise((resolve) => held.push({ method, path, body, resolve }));
    },
  });
  return { client, held };
};

const settle = async (view) => {
  for (let i = 0; i < 4; i++) await view.step(() => new Promise((r) => setTimeout(r, 0)));
};

const mount = async (client) => {
  const view = await renderComponent(
    <MemoryRouter initialEntries={['/admin?tab=announcements']}>
      <ConfirmProvider>
        <AdminAnnouncements client={client} currentUser={{ id: 'admin@example.com' }} />
      </ConfirmProvider>
    </MemoryRouter>,
  );
  await settle(view);
  return view;
};

const rowTitles = () =>
  all(document.body, 'tbody tr').map((tr) => tr.querySelector('td').textContent);
const row = (title) =>
  all(document.body, 'tbody tr').find((tr) => tr.querySelector('td').textContent === title);
const dialog = () => document.querySelector('[role="dialog"]');
const titleInput = () => dialog().querySelector('#announcement-title');
const expiresInput = () => dialog().querySelector('#announcement-expires');
const bodyInput = () => dialog().querySelector('textarea[aria-label="Body"]');
const importantBox = () => dialog().querySelector('input[type="checkbox"]');
const click = (view, el) => view.step(() => el.click());

describe('Admin announcements', () => {
  it('lists every announcement, expired ones too, with when each expires', async () => {
    const { client } = server();
    const view = await mount(client);
    expect(all(document.body, 'thead th').map((th) => th.textContent.trim())).toEqual([
      'Title',
      'Posted',
      'Expires',
      'Important',
      '',
    ]);
    expect(rowTitles()).toEqual(['Maintenance on Friday', 'Old news']);
    const list = client.requests.find((r) => r.path === '/api/v1/announcements');
    expect(list.query['include-expired']).toBe('true');
    expect(row('Old news').textContent).toContain('Expired');
    expect(row('Maintenance on Friday').querySelectorAll('td')[3].textContent).toBe('Yes');
    await view.unmount();
  });

  it('posts a new one, shown in the list before the server answers', async () => {
    const { client, held } = server();
    const view = await mount(client);
    await click(view, byText(document.body, 'button', 'New announcement'));
    await settle(view);
    // The title is capped where it is typed, at what the server publishes.
    expect(titleInput().getAttribute('maxlength')).toBe('50');
    const post = () => byText(dialog(), 'button', 'Post');
    expect(post().disabled).toBe(true);

    await view.step(() => typeInto(titleInput(), 'Welcome'));
    await view.step(() => typeInto(bodyInput(), 'Read the *guide*.'));
    await view.step(() => typeInto(expiresInput(), '2030-06-01T09:30'));
    await click(view, importantBox());
    await click(view, post());

    expect(dialog()).toBeNull();
    expect(rowTitles()[0]).toBe('Welcome');
    expect(held).toHaveLength(1);
    const sent = held[0];
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/api/v1/announcements');
    expect(sent.body).toMatchObject({
      title: 'Welcome',
      body: 'Read the *guide*.',
      important: true,
      'expires-at': new Date('2030-06-01T09:30').toISOString(),
    });
    // The id the page minted is the one sent.
    expect(sent.body.id).toMatch(/^[0-9a-f-]{36}$/);
    await view.step(async () => sent.resolve({ ...ROWS[0], ...sent.body, id: sent.body.id }));
    expect(rowTitles()).toContain('Welcome');
    await view.unmount();
  });

  it('edits one, changes shown at once, and clears its expiry', async () => {
    const { client, held } = server();
    const view = await mount(client);
    await click(view, byText(row('Maintenance on Friday'), 'button', 'Edit'));
    await settle(view);
    expect(titleInput().value).toBe('Maintenance on Friday');
    expect(bodyInput().value).toBe('The server is **down** from 9.');
    expect(importantBox().checked).toBe(true);
    expect(expiresInput().value).not.toBe('');

    await view.step(() => typeInto(titleInput(), 'Maintenance on Saturday'));
    await click(view, byText(dialog(), 'button', 'Clear'));
    expect(expiresInput().value).toBe('');
    await click(view, byText(dialog(), 'button', 'Save'));

    expect(dialog()).toBeNull();
    expect(rowTitles()).toEqual(['Maintenance on Saturday', 'Old news']);
    expect(row('Maintenance on Saturday').querySelectorAll('td')[2].textContent).toBe('Never');
    expect(held).toHaveLength(1);
    expect(held[0].method).toBe('PATCH');
    expect(held[0].path).toBe('/api/v1/announcements/a2');
    // Only what changed is sent.
    expect(held[0].body).toEqual({ title: 'Maintenance on Saturday', 'expires-at': null });
    await view.unmount();
  });

  it('leaves an untouched expiry alone, and sends nothing for an edit that changes nothing', async () => {
    const { client, held } = server();
    const view = await mount(client);
    await click(view, byText(row('Maintenance on Friday'), 'button', 'Edit'));
    await settle(view);
    await click(view, byText(dialog(), 'button', 'Save'));
    expect(dialog()).toBeNull();
    expect(held).toHaveLength(0);

    await click(view, byText(row('Maintenance on Friday'), 'button', 'Edit'));
    await settle(view);
    await click(view, importantBox());
    await click(view, byText(dialog(), 'button', 'Save'));
    expect(held.map((h) => h.body)).toEqual([{ important: false }]);
    await view.unmount();
  });

  it('deletes one after asking, gone from the list before the server answers', async () => {
    const { client, held } = server();
    const view = await mount(client);
    await click(view, byText(row('Old news'), 'button', 'Delete'));
    await settle(view);
    const ask = document.querySelector('[role="alertdialog"]');
    expect(ask.textContent).toContain('Delete this announcement?');
    expect(ask.textContent).toContain('"Old news" is removed for every user.');
    expect(held).toHaveLength(0);
    await click(view, byText(ask, 'button', 'Delete'));
    await settle(view);
    expect(rowTitles()).toEqual(['Maintenance on Friday']);
    expect(held.map((h) => `${h.method} ${h.path}`)).toEqual(['DELETE /api/v1/announcements/a1']);
    await view.unmount();
  });

  it('puts the list back and opens the form again on what was typed when a post is refused', async () => {
    const { client, held } = server();
    const view = await mount(client);
    await click(view, byText(document.body, 'button', 'New announcement'));
    await settle(view);
    await view.step(() => typeInto(titleInput(), 'Welcome'));
    await view.step(() => typeInto(bodyInput(), 'Hello.'));
    await click(view, byText(dialog(), 'button', 'Post'));
    expect(rowTitles()[0]).toBe('Welcome');
    await view.step(async () => {
      held[0].resolve(Promise.reject(Object.assign(new Error('HTTP 400'), { status: 400 })));
    });
    await settle(view);
    expect(rowTitles()).toEqual(['Maintenance on Friday', 'Old news']);
    expect(titleInput().value).toBe('Welcome');
    expect(bodyInput().value).toBe('Hello.');
    await view.unmount();
  });
});

describe('an announcement being written', () => {
  const escape = (view) =>
    view.step(() =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    );
  const openNew = async (view) => {
    await click(view, byText(document.body, 'button', 'New announcement'));
    await settle(view);
  };
  const fill = async (view, title, body) => {
    await view.step(() => typeInto(titleInput(), title));
    await view.step(() => typeInto(bodyInput(), body));
  };

  it('is asked about before Esc closes it, and an empty one is not', async () => {
    const { client } = server();
    const view = await mount(client);
    await openNew(view);
    await escape(view);
    await settle(view);
    expect(dialog()).toBeNull();

    await openNew(view);
    await fill(view, 'Welcome', 'Text');
    await escape(view);
    await settle(view);
    expect(document.body.textContent).toContain('The announcement you have typed is not saved.');
    expect(titleInput()?.value ?? document.querySelector('#announcement-title').value).toBe(
      'Welcome',
    );
    await click(view, byText(document.body, 'button', 'Leave'));
    await settle(view);
    expect(document.querySelector('#announcement-title')).toBeNull();
    await view.unmount();
  });

  it('is posted once when the answer to the first press was lost, with what was typed since', async () => {
    const { client, held } = server();
    const view = await mount(client);
    await openNew(view);
    await fill(view, 'Welcome', 'Text');
    client.announcements.create = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('no answer'), { status: 0 }))
      .mockRejectedValueOnce(
        Object.assign(new Error('taken'), { status: 409, responseData: { error: 'id-taken' } }),
      );
    await click(view, byText(dialog(), 'button', 'Post'));
    await settle(view);
    await view.step(() => typeInto(bodyInput(), 'Better text'));
    await click(view, byText(dialog(), 'button', 'Post'));
    await settle(view);
    const [first, second] = client.announcements.create.mock.calls.map((c) => c[2].id);
    expect(second).toBe(first);
    expect(held.map((h) => [h.method, h.path, h.body.body])).toEqual([
      ['PATCH', `/api/v1/announcements/${first}`, 'Better text'],
    ]);
    await view.unmount();
  });

  it('says that an expiry is no date', async () => {
    const { notifyError } = await import('@/utils/feedback');
    const { client, held } = server();
    const view = await mount(client);
    await openNew(view);
    await fill(view, 'Welcome', 'Text');
    // jsdom clears such a value from the box, where a browser keeps it.
    expiresInput().type = 'text';
    await view.step(() => typeInto(expiresInput(), '20261-01-05T10:00'));
    await click(view, byText(dialog(), 'button', 'Post'));
    expect(held).toEqual([]);
    expect(dialog()).not.toBeNull();
    expect(notifyError).toHaveBeenCalledWith('Enter a valid date and time.', 'Expires');
    await view.unmount();
  });
});
