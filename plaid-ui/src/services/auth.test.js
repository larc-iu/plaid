import { describe, it, expect, beforeEach, vi } from 'vitest';

// A JWT is three dot-separated base64url parts and this module reads only the
// middle one, so a hand-built payload is enough.
const tokenFor = (userId) => `h.${btoa(JSON.stringify({ 'user/id': userId }))}.s`;

const PROFILE = { displayName: 'Ada', isAdmin: true, avatarHash: 'abc123' };

const clientFor = (userId) => ({
  token: tokenFor(userId),
  users: { get: vi.fn(async () => PROFILE) },
});

const login = vi.fn();
// GET /users/:id on a client the module made, as the real client sends it: a
// 401 tells the client's onAuthError, then rejects.
const readAccount = vi.hoisted(() => vi.fn());
const lookupInvite = vi.fn();
const redeemInvite = vi.fn();

vi.mock('@larc-iu/plaid-client', () => {
  class PlaidClient {
    constructor(baseUrl, token, options) {
      this.baseUrl = baseUrl;
      this.token = token;
      this.options = options;
      this.retryListeners = [];
      this.users = { get: (id) => readAccount(this, id) };
    }
    onRetry(listener) {
      this.retryListeners.push(listener);
    }
    static login = (...args) => login(...args);
    static lookupInvite = (...args) => lookupInvite(...args);
    static redeemInvite = (...args) => redeemInvite(...args);
  }
  return { default: PlaidClient };
});

const notify = vi.hoisted(() => ({ withAction: vi.fn(() => 'toast-1'), success: vi.fn() }));
vi.mock('../lib/notify.js', () => ({
  notifyWithAction: notify.withAction,
  notifySuccess: notify.success,
}));
const dismiss = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { dismiss } }));
const unsaved = vi.hoisted(() => ({ draft: null }));
vi.mock('../hooks/useUnsavedDraft.js', () => ({ hasUnsavedDraft: () => unsaved.draft }));

const { authService, configureAuth, onSignOut } = await import('./auth.js');
configureAuth({ loginRoute: '#/login' });

const session = () => ({
  token: localStorage.getItem('token'),
  userId: localStorage.getItem('userId'),
  displayName: localStorage.getItem('displayName'),
  isAdmin: localStorage.getItem('isAdmin'),
  avatarHash: localStorage.getItem('avatarHash'),
});

// The module keeps its client (and a token adopted into it) between tests:
// each starts signed out, whatever ran before it.
const startSignedOut = () => {
  vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  authService.logout();
};

describe('authService', () => {
  beforeEach(() => {
    startSignedOut();
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  it('writes the whole session on login', async () => {
    login.mockResolvedValue(clientFor('ada@example.com'));

    const result = await authService.login('ada@example.com', 'pw');

    expect(result).toEqual({
      success: true,
      user: {
        id: 'ada@example.com',
        displayName: 'Ada',
        isAdmin: true,
        avatarHash: 'abc123',
      },
    });
    expect(session()).toEqual({
      token: tokenFor('ada@example.com'),
      userId: 'ada@example.com',
      displayName: 'Ada',
      isAdmin: 'true',
      avatarHash: 'abc123',
    });
  });

  // The comment on establishSession promises this: a redeemed session must be
  // indistinguishable from a logged-in one.
  it('leaves a redeemed invite in the same state as a login', async () => {
    login.mockResolvedValue(clientFor('ada@example.com'));
    await authService.login('ada@example.com', 'pw');
    const afterLogin = session();

    localStorage.clear();
    redeemInvite.mockResolvedValue({ client: clientFor('ada@example.com') });
    const result = await authService.redeemInvite('CODE', {
      email: 'ada@example.com',
      password: 'pw',
      displayName: 'Ada',
    });

    expect(result.user.id).toBe('ada@example.com');
    expect(session()).toEqual(afterLogin);
  });

  // core-users-services-r6#5: the next ordinary sign-out said the session had
  // expired, and the next sign-in went to the page the expired one ended on.
  it('forgets why the last session ended once a redeemed link signs in', async () => {
    window.location.hash = '#/projects/p1';
    authService.logout('expired');
    expect(sessionStorage.getItem('plaid:return-to')).toBe('/projects/p1');
    redeemInvite.mockResolvedValue({ client: clientFor('ada@example.com') });
    await authService.redeemInvite('CODE', { password: 'pw' });
    authService.logout();
    expect(sessionStorage.getItem('plaid:logout-reason')).toBe(null);
    expect(sessionStorage.getItem('plaid:return-to')).toBe(null);
  });

  it('says which project a redeemed invite joined', async () => {
    redeemInvite.mockResolvedValue({ client: clientFor('ada@example.com'), projectId: 'p1' });
    const result = await authService.redeemInvite('CODE', {
      email: 'ada@example.com',
      password: 'pw',
    });
    expect(result.projectId).toBe('p1');
  });

  it('reads back a stored session, and nothing without a token', () => {
    expect(authService.getCurrentUser()).toBe(null);
    expect(authService.isAuthenticated()).toBe(false);

    localStorage.setItem('token', tokenFor('ada@example.com'));
    localStorage.setItem('userId', 'ada@example.com');
    localStorage.setItem('displayName', 'Ada');
    localStorage.setItem('isAdmin', 'false');

    expect(authService.getCurrentUser()).toEqual({
      id: 'ada@example.com',
      displayName: 'Ada',
      isAdmin: false,
      avatarHash: null,
    });
    expect(authService.isAuthenticated()).toBe(true);
  });

  it('refuses to sign out to a route no app named', () => {
    configureAuth({ loginRoute: null });
    expect(() => authService.logout()).toThrow(/loginRoute/);
    configureAuth({ loginRoute: '#/login' });
  });

  // What an app keeps in the browser for this login goes before the page
  // reloads: the reload would cut an unfinished IndexedDB write short.
  it('lets go of what an app keeps for the login before leaving the page', async () => {
    localStorage.setItem('token', tokenFor('ada@example.com'));
    window.location.hash = '#/projects/p1';
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    let done;
    const hook = vi.fn(() => new Promise((resolve) => (done = resolve)));
    const off = onSignOut(hook);
    try {
      authService.logout();
      expect(hook).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem('token')).toBe(null);
      await Promise.resolve();
      expect(window.location.hash).toBe('#/projects/p1');
      expect(reload).not.toHaveBeenCalled();
      done();
      await vi.waitFor(() => expect(reload).toHaveBeenCalled());
      expect(window.location.hash).toBe('#/login');
    } finally {
      off();
    }
  });

  it('leaves the page anyway when a hook fails or never answers', async () => {
    vi.useFakeTimers();
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const offs = [
      onSignOut(() => {
        throw new Error('boom');
      }),
      onSignOut(() => new Promise(() => {})),
    ];
    try {
      authService.logout();
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(window.location.hash).toBe('#/login');
    } finally {
      offs.forEach((off) => off());
      vi.useRealTimers();
    }
  });

  // Every tab of the browser shares one IndexedDB: a tab left open would
  // otherwise write the counts back after another tab signed out.
  it('lets go of what this tab keeps when another tab signs out', () => {
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const hook = vi.fn();
    const off = onSignOut(hook);
    try {
      localStorage.setItem('token', tokenFor('ada@example.com'));
      authService.getClient();
      const again = `${tokenFor('ada@example.com')}2`;
      localStorage.setItem('token', again);
      window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: again }));
      expect(hook).not.toHaveBeenCalled();
      localStorage.removeItem('token');
      window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: null }));
      expect(hook).toHaveBeenCalledTimes(1);
      expect(hook).toHaveBeenCalledWith({ elsewhere: true });
    } finally {
      off();
    }
  });

  it('runs no hook once it is taken back', () => {
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const hook = vi.fn();
    onSignOut(hook)();
    authService.logout();
    expect(hook).not.toHaveBeenCalled();
  });

  it('clears every session key on logout and records the reason', () => {
    localStorage.setItem('token', tokenFor('ada@example.com'));
    localStorage.setItem('userId', 'ada@example.com');
    localStorage.setItem('displayName', 'Ada');
    localStorage.setItem('isAdmin', 'true');
    localStorage.setItem('avatarHash', 'abc123');
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});

    authService.logout('expired');

    expect(session()).toEqual({
      token: null,
      userId: null,
      displayName: null,
      isAdmin: null,
      avatarHash: null,
    });
    expect(sessionStorage.getItem('plaid:logout-reason')).toBe('expired');
    expect(window.location.hash).toBe('#/login');
  });

  it('keeps where an expired session was, for after sign-in', () => {
    window.location.hash = '#/projects/p1/documents/d1?tab=analyze';
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    authService.logout('expired');
    expect(sessionStorage.getItem('plaid:return-to')).toBe('/projects/p1/documents/d1?tab=analyze');
  });

  it('keeps nothing on a sign-out a person asked for', async () => {
    window.location.hash = '#/projects/p1';
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    // Every beforeEach signs out through the shared module, and the page's
    // signing-out mark never resets, so this sign-out runs on fresh modules.
    vi.resetModules();
    const fresh = await import('./auth.js');
    fresh.configureAuth({ loginRoute: '#/login' });
    const { isSigningOut } = await import('../lib/returnTo.js');
    expect(isSigningOut()).toBe(false);
    fresh.authService.logout();
    expect(sessionStorage.getItem('plaid:return-to')).toBe(null);
    // and the guard writes no page for the sign-in to go to
    expect(isSigningOut()).toBe(true);
  });

  it('rebuilds a client from a stored token, and none without one', () => {
    expect(authService.getClient()).toBe(null);

    localStorage.setItem('token', tokenFor('ada@example.com'));
    const client = authService.getClient();
    expect(client.token).toBe(tokenFor('ada@example.com'));
  });

  it('looks an invite up without authenticating', async () => {
    lookupInvite.mockResolvedValue({ email: 'ada@example.com' });
    await authService.lookupInvite('CODE');
    expect(lookupInvite).toHaveBeenCalledWith(expect.any(String), 'CODE');
  });
});

// A 401 is an expired or revoked token, or a deactivated account.
// With something unsent the page stays and says so, and a sign-in in another
// tab hands this one its token. Without, it signs out as it always did.
describe('a 401', () => {
  beforeEach(() => {
    startSignedOut();
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    window.location.hash = '#/projects/p1';
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  });
  const signedIn = (userId = 'ada@example.com') => {
    localStorage.setItem('token', tokenFor(userId));
    localStorage.setItem('userId', userId);
    localStorage.setItem('displayName', 'Ada');
    authService.getClient();
    return authService.newClient();
  };
  const refuse = (c, method) =>
    c.options.onAuthError(Object.assign(new Error('HTTP 401'), { status: 401, method }));
  const otherTabSignsIn = (token) => {
    localStorage.setItem('token', token);
    window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: token }));
  };
  const otherTabSignsOut = () => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: null }));
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('on a read with nothing unsent signs out to the sign-in page', () => {
    const c = signedIn();
    refuse(c, 'GET');
    expect(window.location.hash).toBe('#/login');
    expect(localStorage.getItem('token')).toBe(null);
    expect(notify.withAction).not.toHaveBeenCalled();
  });

  it('on a write keeps the page, and a sign-in in another tab carries on with its token', () => {
    const c = signedIn();
    const other = authService.newClient();
    c._authErrorFired = true;
    refuse(c, 'PATCH');
    expect(window.location.hash).toBe('#/projects/p1');
    expect(localStorage.getItem('token')).toBe(tokenFor('ada@example.com'));
    expect(notify.withAction).toHaveBeenCalledTimes(1);
    expect(notify.withAction.mock.calls[0][0]).toBe('Your sign-in is no longer valid.');
    // A second refusal says nothing more.
    refuse(other, 'PATCH');
    expect(notify.withAction).toHaveBeenCalledTimes(1);

    // Another user signing in elsewhere is not this tab's sign-in.
    otherTabSignsIn(tokenFor('bob@example.com'));
    expect(c.token).toBe(null);
    expect(window.location.reload).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();

    const fresh = `${tokenFor('ada@example.com')}2`;
    otherTabSignsIn(fresh);
    expect(c.token).toBe(fresh);
    expect(other.token).toBe(fresh);
    expect(c._authErrorFired).toBe(false);
    expect(dismiss).toHaveBeenCalledWith('toast-1');
  });

  it('makes a client apart on the same token, tracked and telling its retries to the shared one', () => {
    const c = signedIn();
    c._noteRetry = vi.fn();
    const own = authService.clientApart(c);
    expect(own).not.toBe(c);
    expect(own.token).toBe(c.token);
    own.retryListeners.forEach((l) => l({ attempt: 1 }));
    expect(c._noteRetry).toHaveBeenCalledWith({ attempt: 1 });
    // Tracked: a sign-in in another tab hands it the new token too.
    c._authErrorFired = true;
    refuse(c, 'PATCH');
    const fresh = `${tokenFor('ada@example.com')}3`;
    otherTabSignsIn(fresh);
    expect(own.token).toBe(fresh);
  });

  // localStorage is shared by every tab of the origin, so once another tab
  // signs someone else in it holds THEIR token. This tab is still its own user.
  const anotherTabSignsInAs = (userId) => {
    localStorage.setItem('token', tokenFor(userId));
    localStorage.setItem('userId', userId);
  };
  const freshSession = (userId) => {
    authService.logout();
    window.location.hash = '#/projects/p1';
    localStorage.setItem('token', tokenFor(userId));
    localStorage.setItem('userId', userId);
    return authService.getClient();
  };

  it("makes a new client on this tab's token after another tab signs someone else in", () => {
    freshSession('ada@example.com');
    anotherTabSignsInAs('bob@example.com');
    expect(authService.newClient().token).toBe(tokenFor('ada@example.com'));
  });

  // x-two-tabs-r2#3: the password changed in another tab, which signed in again.
  it('takes a new sign-in of its own user quietly, before any refusal', () => {
    const c = freshSession('ada@example.com');
    const token = `${tokenFor('ada@example.com')}2`;
    localStorage.setItem('token', token);
    otherTabSignsIn(token);
    expect(c.token).toBe(token);
    expect(notify.success).not.toHaveBeenCalled();
  });

  // core-users-services-r6#1, before the page has heard of the other sign-in.
  it('on a read leaves the sign-in another tab made for someone else', () => {
    const c = freshSession('ada@example.com');
    anotherTabSignsInAs('bob@example.com');
    window.location.reload.mockClear();
    refuse(c, 'GET');
    expect(localStorage.getItem('token')).toBe(tokenFor('bob@example.com'));
    expect(window.location.reload).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/projects/p1');
  });

  // Ada signs out in one tab and Bob signs in: a tab of Ada's left open went on
  // reading and writing as her, under whoever sat at the browser.
  it('ends when another tab signs out, and goes to the sign-in page', async () => {
    const c = freshSession('ada@example.com');
    window.location.reload.mockClear();
    otherTabSignsOut();
    expect(c.token).toBe(null);
    // A read refused while the page goes is not an expired session.
    refuse(c, 'GET');
    await settle();
    expect(window.location.hash).toBe('#/login');
    expect(window.location.reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('plaid:logout-reason')).toBe(null);
    expect(sessionStorage.getItem('plaid:return-to')).toBe(null);
  });

  it('ends when another tab signs someone else in, and comes up as them', async () => {
    const c = freshSession('ada@example.com');
    const own = authService.newClient();
    window.location.reload.mockClear();
    otherTabSignsIn(tokenFor('bob@example.com'));
    expect([c.token, own.token]).toEqual([null, null]);
    await settle();
    expect(window.location.reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('token')).toBe(tokenFor('bob@example.com'));
  });

  it('keeps the page for typed text, sends nothing as anyone, and its Sign out leaves the other sign-in', async () => {
    const c = freshSession('ada@example.com');
    window.location.reload.mockClear();
    unsaved.draft = 'The gloss you have typed';
    try {
      otherTabSignsOut();
      otherTabSignsIn(tokenFor('bob@example.com'));
    } finally {
      unsaved.draft = null;
    }
    await settle();
    expect(c.token).toBe(null);
    expect(authService.newClient().token).toBe(null);
    expect(window.location.reload).not.toHaveBeenCalled();
    expect(notify.withAction).toHaveBeenCalledTimes(1);
    unsaved.draft = 'The gloss you have typed';
    expect(authService.staysThoughLost()).toBe(true);
    unsaved.draft = null;
    expect(authService.staysThoughLost()).toBe(false);
    authService.logout();
    expect(localStorage.getItem('token')).toBe(tokenFor('bob@example.com'));
    expect(window.location.reload).toHaveBeenCalledTimes(1);
  });

  it('leaves an open invite page where it is when another tab signs out', async () => {
    freshSession('ada@example.com');
    window.location.hash = '#/invite/CODE';
    otherTabSignsOut();
    await settle();
    expect(window.location.hash).toBe('#/invite/CODE');
  });

  it("waits for this tab's user, not whoever another tab signed in before the 401", () => {
    const c = freshSession('ada@example.com');
    anotherTabSignsInAs('bob@example.com');
    refuse(c, 'PATCH');
    expect(notify.withAction).toHaveBeenCalledTimes(1);
    otherTabSignsIn(`${tokenFor('bob@example.com')}4`);
    expect(c.token).toBe(null);
    expect(dismiss).not.toHaveBeenCalled();
    // Ada signing in again elsewhere is what this tab waits for.
    otherTabSignsIn(`${tokenFor('ada@example.com')}4`);
    expect(c.token).toBe(`${tokenFor('ada@example.com')}4`);
  });

  it('on a read keeps the page while something typed is unsaved', () => {
    const c = signedIn();
    unsaved.draft = 'The gloss you have typed';
    try {
      refuse(c, 'GET');
    } finally {
      unsaved.draft = null;
    }
    expect(window.location.hash).toBe('#/projects/p1');
    expect(notify.withAction).toHaveBeenCalledTimes(1);
    otherTabSignsIn(`${tokenFor('ada@example.com')}3`);
    expect(c.token).toBe(`${tokenFor('ada@example.com')}3`);
  });
});

// The read of the account on load, for the Admin switch (H12-4). The gate
// found it signed out a stored session whose token was no longer good, and on
// the sign-in page that reloaded the page again and again.
describe('reading the account again on load', () => {
  const refused = (c) => {
    const err = Object.assign(new Error('HTTP 401'), { status: 401, method: 'GET' });
    c.options?.onAuthError?.(err);
    throw err;
  };
  beforeEach(() => {
    startSignedOut();
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    window.location.hash = '#/projects';
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  });
  const stored = () => {
    localStorage.setItem('token', 'eyJhbGciOiJIUzI1NiJ9.eyJib2d1cyI6dHJ1ZX0.bad');
    localStorage.setItem('userId', 'a@b.com');
    localStorage.setItem('displayName', 'a@b.com');
    localStorage.setItem('isAdmin', 'true');
  };

  it('answers the account when the read works', async () => {
    stored();
    readAccount.mockResolvedValue({ id: 'a@b.com', isAdmin: false });
    expect(await authService.refreshAccount('a@b.com')).toEqual({ id: 'a@b.com', isAdmin: false });
    expect(readAccount).toHaveBeenCalledTimes(1);
  });

  it('on an invalid token reads once and neither signs out nor reloads', async () => {
    stored();
    readAccount.mockImplementation(async (c) => refused(c));
    expect(await authService.refreshAccount('a@b.com')).toBe(null);
    expect(readAccount).toHaveBeenCalledTimes(1);
    expect(window.location.reload).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#/projects');
    expect(localStorage.getItem('token')).not.toBe(null);
    expect(sessionStorage.getItem('plaid:logout-reason')).toBe(null);
    expect(notify.withAction).not.toHaveBeenCalled();
  });

  it('does not read on the sign-in or invite pages, or with no token', async () => {
    stored();
    for (const hash of ['#/login', '#/invite/abc']) {
      window.location.hash = hash;
      expect(await authService.refreshAccount('a@b.com')).toBe(null);
    }
    localStorage.clear();
    window.location.hash = '#/projects';
    expect(await authService.refreshAccount('a@b.com')).toBe(null);
    expect(readAccount).not.toHaveBeenCalled();
  });
});
