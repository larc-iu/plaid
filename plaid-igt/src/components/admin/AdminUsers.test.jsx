import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';
import { AdminUsers } from './AdminUsers';

// The create and edit dialogs ask the server for its password minimum.
vi.mock('@ui/hooks/usePasswordMinimum.js', async (orig) => ({
  ...(await orig()),
  usePasswordMinimum: () => null,
}));

// An account's page has an address (`?user=<id>` beside `?tab=users`), so a
// name in the directory is a real link: middle-click and cmd-click open the
// account in a new tab, and a pasted address opens it. Luke, 2026-10-08.

const USERS = [
  { id: 'ada@example.com', displayName: 'Ada Lovelace' },
  { id: 'bob@example.com', displayName: null },
];

const fakeClient = () => ({
  users: {
    list: vi.fn(async () => USERS),
    get: vi.fn(async (id) => {
      const u = USERS.find((x) => x.id === id);
      if (!u) throw Object.assign(new Error('Not found'), { status: 404 });
      return u;
    }),
    avatarUrl: () => null,
    auditPage: vi.fn(async () => ({ entries: [], nextCursor: null })),
  },
  projects: { list: vi.fn(async () => []) },
  apiTokens: { list: vi.fn(async () => []) },
  audit: { tally: vi.fn(async () => []) },
  admin: {
    userDataSizes: vi.fn(async () => [{ userId: 'ada@example.com', entries: 3, bytes: 1500 }]),
  },
});

const at = (url, client = fakeClient()) =>
  renderComponent(
    <MemoryRouter initialEntries={[url]}>
      <ConfirmProvider>
        <AdminUsers client={client} currentUser={{ id: 'root@example.com', isAdmin: true }} />
      </ConfirmProvider>
    </MemoryRouter>,
  ).then((r) => ({ ...r, client }));

describe('an account has an address', () => {
  it('draws each name as a link to the account, keeping the tab', async () => {
    const { container, unmount } = await at('/admin?tab=users');
    const link = byText(container, 'tbody a', 'Ada Lovelace');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/admin?tab=users&user=ada%40example.com');
    await unmount();
  });

  it('opens the account the address names', async () => {
    const { container, client, unmount } = await at('/admin?tab=users&user=ada%40example.com');
    expect(client.users.get).toHaveBeenCalledWith('ada@example.com');
    expect(container.querySelector('h2').textContent).toContain('Ada Lovelace');
    const back = byText(container, 'a', 'All accounts');
    expect(back.getAttribute('href')).toBe('/admin?tab=users');
    await unmount();
  });

  it('opens the account when its name is clicked', async () => {
    const { container, client, step, unmount } = await at('/admin?tab=users');
    await step(async () => byText(container, 'tbody a', 'Ada Lovelace').click());
    expect(client.users.get).toHaveBeenCalledWith('ada@example.com');
    expect(container.querySelector('h2').textContent).toContain('Ada Lovelace');
    await unmount();
  });

  it('says so when the address names no account', async () => {
    const { container, unmount } = await at('/admin?tab=users&user=nobody%40example.com');
    expect(container.textContent).toContain('There is no account at this address.');
    expect(byText(container, 'a', 'All accounts')).not.toBeNull();
    await unmount();
  });
});

// H12-6: a deactivated account's menu offered a password reset link, which the
// server refuses until the account is reactivated.
describe('a deactivated account', () => {
  it('is offered Reactivate and no password reset link', async () => {
    const client = fakeClient();
    client.users.list = vi.fn(async () => [
      { id: 'gone@example.com', displayName: 'Gone', deactivatedAt: '2026-11-17T10:00:00Z' },
    ]);
    const { container, step, unmount } = await at('/admin?tab=users', client);
    await step(async () => {});
    const trigger = container.querySelector('button[aria-label="Account actions"]');
    await step(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((i) =>
      i.textContent.trim(),
    );
    expect(items).toContain('Reactivate');
    expect(items).not.toContain('Create password reset link');
    await unmount();
  });
});

describe('the private data column', () => {
  it("shows each account's private data size, blank for none", async () => {
    const { container, client, step, unmount } = await at('/admin?tab=users');
    await step(async () => {});
    expect(client.admin.userDataSizes).toHaveBeenCalled();
    const heads = [...container.querySelectorAll('th')].map((th) => th.textContent.trim());
    const col = heads.indexOf('Private data');
    expect(col).toBeGreaterThan(-1);
    const cell = (name) =>
      [...container.querySelectorAll('tbody tr')]
        .find((tr) => tr.textContent.includes(name))
        .querySelectorAll('td')[col].textContent;
    expect(cell('Ada Lovelace')).toBe('1.5 KB');
    expect(cell('bob@example.com')).toBe('');
    await unmount();
  });

  it('lists the accounts when the sizes cannot be read, the column blank', async () => {
    const client = fakeClient();
    client.admin.userDataSizes = vi.fn(async () => {
      throw Object.assign(new Error('Server error'), { status: 500 });
    });
    const { container, step, unmount } = await at('/admin?tab=users', client);
    await step(async () => {});
    const rows = [...container.querySelectorAll('tbody tr')];
    expect(rows.map((tr) => tr.textContent).some((t) => t.includes('Ada Lovelace'))).toBe(true);
    expect(rows.map((tr) => tr.textContent).join('')).not.toContain('KB');
    await unmount();
  });
});

describe('the last seen column', () => {
  it('shows when each account last made a request, blank for never, and sorts never as oldest', async () => {
    localStorage.clear();
    const client = fakeClient();
    client.users.list = vi.fn(async () => [
      { ...USERS[0], lastSeenAt: new Date(Date.now() - 2 * 86400000).toISOString() },
      { ...USERS[1], lastSeenAt: null },
      { id: 'cy@example.com', displayName: 'Cy', lastSeenAt: new Date().toISOString() },
    ]);
    const { container, step, unmount } = await at('/admin?tab=users', client);
    await step(async () => {});
    const heads = [...container.querySelectorAll('th')].map((th) => th.textContent.trim());
    const col = heads.indexOf('Last seen');
    expect(col).toBeGreaterThan(-1);
    const rows = () => [...container.querySelectorAll('tbody tr')];
    const cell = (name) =>
      rows()
        .find((tr) => tr.textContent.includes(name))
        .querySelectorAll('td')[col];
    expect(cell('Ada Lovelace').textContent).toBe('2 days ago');
    expect(cell('Ada Lovelace').querySelector('span').title).not.toBe('');
    expect(cell('bob@example.com').textContent).toBe('');

    const header = container.querySelectorAll('th')[col].querySelector('button');
    await step(() => header.click());
    const order = () =>
      rows().map((tr) => tr.querySelectorAll('td')[1].textContent.trim().split('@')[0]);
    // Ascending: never first, then the oldest.
    expect(order()).toEqual(['bob', 'ada', 'cy']);
    await unmount();
  });
});

describe('an open account', () => {
  it('shows an edit made from it, and the next edit starts from that', async () => {
    const ada = { ...USERS[0], isAdmin: false };
    const client = fakeClient();
    client.users.get = vi.fn(async () => ({ ...ada }));
    client.users.update = vi.fn(async (_id, change) =>
      Object.assign(ada, { isAdmin: true, change }),
    );
    const { container, step, unmount } = await at(
      '/admin?tab=users&user=ada%40example.com',
      client,
    );
    const press = (label) =>
      step(async () => {
        [...document.querySelectorAll('button')]
          .filter((b) => b.textContent.trim() === label)
          .at(-1)
          .click();
        await new Promise((r) => setTimeout(r, 0));
      });
    const admin = () => document.querySelector('[role="dialog"] [role="switch"]');
    await press('Edit');
    await step(async () => admin().click());
    await press('Save');
    expect(container.textContent).toContain('Admin');
    await press('Edit');
    expect(admin().getAttribute('aria-checked')).toBe('true');
    await unmount();
  });
});
