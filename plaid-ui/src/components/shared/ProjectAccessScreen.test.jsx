import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText } from '../../test/renderComponent.jsx';
import { projectRoleOptions } from '../../domain/projectRoles.js';

// The access screen's account administration, which is the half of it an admin
// can get wrong in a way nobody sees until someone cannot sign in.

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  promise: vi.fn(),
}));
vi.mock('sonner', () => ({ toast }));
// The invite table and the directory search each fetch on mount; neither is
// what these tests are about.
vi.mock('./ProjectInvites.jsx', () => ({ ProjectInvites: () => null }));
vi.mock('./UserSearch.jsx', () => ({ UserSearch: () => null }));
// The password minimum comes from the server. Held here, so no test reaches
// for a real server and none passes only because that request failed.
const limits = vi.hoisted(() => ({ passwordMinLength: 8 }));
vi.mock('../../services/auth.js', () => ({ authService: { serverLimits: async () => limits } }));

const { ProjectAccessScreen } = await import('./ProjectAccessScreen.jsx');

const ROLE_OPTIONS = projectRoleOptions({
  readerHint: 'Reads it.',
  writerHint: 'Also writes it.',
});

const PROJECT = { id: 'p1', name: 'Ay', maintainers: ['u'], writers: [], readers: [] };
const USER = { id: 'u', displayName: 'You', isAdmin: true };

const fakeClient = (overrides = {}) => {
  const client = {
    projects: {
      get: vi.fn().mockResolvedValue(PROJECT),
      addWriter: vi.fn().mockResolvedValue(null),
    },
    users: {
      get: vi.fn(async (id) => ({ id, displayName: id, isAdmin: false })),
      avatarUrl: () => null,
      create: vi.fn().mockResolvedValue({ id: 'grace@example.com' }),
      listPage: vi.fn().mockResolvedValue({ entries: [] }),
      ...overrides,
    },
  };
  // A batch view whose writes are the client's own, settled together.
  client.batched = vi.fn(async (fn) => {
    const sent = [];
    const view = {
      users: { create: (...a) => sent.push(client.users.create(...a)) },
      projects: { addWriter: (...a) => sent.push(client.projects.addWriter(...a)) },
    };
    await fn(view);
    return Promise.all(sent);
  });
  return client;
};

const mount = (client) =>
  renderComponent(
    <MemoryRouter>
      <ProjectAccessScreen
        project={PROJECT}
        projectId="p1"
        client={client}
        user={USER}
        onDataUpdate={vi.fn()}
        roleOptions={ROLE_OPTIONS}
      />
    </MemoryRouter>,
  );

const field = (id) => document.body.querySelector(`#${id}`);

// Typing into a controlled input: React skips onChange when the DOM value is
// assigned directly, so it goes through the native setter first.
const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));

const openCreate = async (view) => {
  await view.step(() => click(byText(view.container, 'button', 'Create user')));
};

const submit = async (view) => {
  await view.step(async () => {
    click(byText(document.querySelector('[role="dialog"]'), 'button', 'Create user'));
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(() => {
  toast.error.mockClear();
  toast.success.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('creating an account from the access screen', () => {
  it('says what a refused create means rather than quoting the request', async () => {
    // The toast is what the admin reads, so a raw client message would put the
    // request URL and the ids it carried on screen.
    const client = fakeClient({
      create: vi
        .fn()
        .mockRejectedValue(
          Object.assign(
            new Error('HTTP 503 Service Unavailable at http://localhost:8085/api/v1/users'),
            { status: 503 },
          ),
        ),
    });
    const view = await mount(client);
    await openCreate(view);
    await view.step(() => typeInto(field('user-admin-email'), 'grace@example.com'));
    await view.step(() => typeInto(field('user-admin-password'), 'hopper123'));
    await view.step(() => typeInto(field('user-admin-password-confirm'), 'hopper123'));
    await submit(view);

    expect(client.users.create).toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Failed to create the account', {
      description: 'Failed to reach the server. Check your connection and try again.',
    });
    await view.unmount();
  });

  // H1-7: the account was made and the members table did not change.
  it('adds the new account to the project as a writer', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await openCreate(view);
    expect(field('user-admin-role').textContent).toContain('Writer');
    await view.step(() => typeInto(field('user-admin-email'), 'grace@example.com'));
    await view.step(() => typeInto(field('user-admin-password'), 'hopper123'));
    await view.step(() => typeInto(field('user-admin-password-confirm'), 'hopper123'));
    await submit(view);

    expect(client.batched).toHaveBeenCalledTimes(1);
    expect(client.projects.addWriter).toHaveBeenCalledWith('p1', 'grace@example.com');
    expect(toast.success).toHaveBeenCalledWith('User created', {
      description: 'User "grace@example.com" created and added as a writer',
    });
    await view.unmount();
  });

  it('will not send a password shorter than the server allows', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await openCreate(view);
    await view.step(() => typeInto(field('user-admin-email'), 'grace@example.com'));
    await view.step(() => typeInto(field('user-admin-password'), 'hopper1'));
    await view.step(() => typeInto(field('user-admin-password-confirm'), 'hopper1'));
    await submit(view);

    expect(client.users.create).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Check the password', {
      description: 'Password must be at least 8 characters',
    });
    await view.unmount();
  });

  it('will not send a password that was typed differently twice', async () => {
    // Whoever types it is not the person who will use it: an admin cannot tell
    // a mistyped password from a correct one, and the account is unreachable
    // until somebody mints a reset link.
    const client = fakeClient();
    const view = await mount(client);
    await openCreate(view);
    await view.step(() => typeInto(field('user-admin-email'), 'grace@example.com'));
    await view.step(() => typeInto(field('user-admin-password'), 'hopper123'));
    await view.step(() => typeInto(field('user-admin-password-confirm'), 'hopper124'));
    await submit(view);

    expect(client.users.create).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Check the password', {
      description: 'The two passwords do not match',
    });
    await view.unmount();
  });
});

describe('editing an account from the access screen', () => {
  // ui-shared-r4#1: the row kept the old Admin state, so turning Admin off
  // again compared equal, sent nothing, and still said "User updated".
  it('shows the saved Admin state, and takes it away again on the next save', async () => {
    const stored = { id: 'u', displayName: 'You', isAdmin: false };
    const client = fakeClient({
      get: vi.fn(async () => ({ ...stored })),
      update: vi.fn(async (_id, _password, _name, isAdmin) => {
        if (isAdmin !== undefined) stored.isAdmin = isAdmin;
      }),
    });
    const view = await mount(client);
    const saveWithAdmin = async (on) => {
      const menu = view.container.querySelector('button[aria-label="User actions"]');
      await view.step(() =>
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
      );
      await view.step(() => click(byText(document.body, '[role="menuitem"]', 'Edit user')));
      const box = field('edit-admin');
      if ((box.getAttribute('aria-checked') === 'true') !== on) await view.step(() => click(box));
      await view.step(async () => {
        click(byText(document.querySelector('[role="dialog"]'), 'button', 'Save'));
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    await saveWithAdmin(true);
    expect(view.container.querySelector('tbody tr').textContent).toContain('Admin');
    await saveWithAdmin(false);
    expect(stored.isAdmin).toBe(false);
    expect(view.container.querySelector('tbody tr').textContent).not.toContain('Admin');
    await view.unmount();
  });
});
