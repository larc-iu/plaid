import { useEffect } from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderComponent } from '../test/renderComponent.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { useAuth } from './useAuth.js';

const { CLIENT, authService } = vi.hoisted(() => {
  const CLIENT = { name: 'the client' };
  return {
    CLIENT,
    authService: {
      getCurrentUser: vi.fn(() => null),
      getClient: vi.fn(() => CLIENT),
      login: vi.fn(),
      redeemInvite: vi.fn(),
      logout: vi.fn(),
      refreshAccount: vi.fn(async () => null),
      staysThoughLost: vi.fn(() => false),
    },
  };
});

vi.mock('../services/auth.js', () => ({ authService }));

let seen = null;
// Published from an effect rather than from the render body: a render that
// writes to the world outside it is the thing the lint rules are there to stop.
const Probe = () => {
  const auth = useAuth();
  useEffect(() => {
    seen = auth;
  });
  return null;
};

const mount = () =>
  renderComponent(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );

describe('AuthProvider', () => {
  beforeEach(() => {
    seen = null;
    vi.clearAllMocks();
    localStorage.clear();
    authService.getCurrentUser.mockReturnValue(null);
    authService.getClient.mockReturnValue(CLIENT);
    authService.refreshAccount.mockResolvedValue(null);
  });

  it('has no client while signed out, and refuses to invent one', async () => {
    await mount();
    expect(seen.isAuthenticated).toBe(false);
    expect(seen.client).toBe(null);
    expect(() => seen.getClient()).toThrow('Not authenticated');
  });

  it('answers both ways once signed in', async () => {
    authService.getCurrentUser.mockReturnValue({ id: 'ada@example.com', displayName: 'Ada' });
    await mount();
    expect(seen.isAuthenticated).toBe(true);
    expect(seen.client).toBe(CLIENT);
    expect(seen.getClient()).toBe(CLIENT);
  });

  it('picks the client up on login and drops it on logout', async () => {
    authService.login.mockResolvedValue({ user: { id: 'ada@example.com', displayName: 'Ada' } });
    const { step } = await mount();
    expect(seen.client).toBe(null);

    await step(() => seen.login('ada@example.com', 'pw'));
    expect(seen.client).toBe(CLIENT);

    await step(() => seen.logout('expired'));
    expect(authService.logout).toHaveBeenCalledWith('expired');
    expect(seen.client).toBe(null);
    expect(() => seen.getClient()).toThrow('Not authenticated');
  });

  it('reports a failed sign-in rather than throwing', async () => {
    authService.login.mockRejectedValue(Object.assign(new Error('nope'), { status: 401 }));
    const { step } = await mount();

    let result;
    await step(async () => {
      result = await seen.login('ada@example.com', 'wrong');
    });
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
    expect(seen.isAuthenticated).toBe(false);
  });

  it('names the invite link in a 404 from redemption', async () => {
    authService.redeemInvite.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
    const { step } = await mount();

    let result;
    await step(async () => {
      result = await seen.redeemInvite('CODE', { email: 'a@b.com', password: 'pw' });
    });
    expect(result).toMatchObject({ success: false, error: 'This invitation link is not valid.' });
  });

  it('hands on why a redemption found the link dead', async () => {
    authService.redeemInvite.mockRejectedValue(
      Object.assign(new Error('HTTP 410'), {
        status: 410,
        responseData: { status: 'used', error: 'That invite has already been used.' },
      }),
    );
    const { step } = await mount();

    let result;
    await step(async () => {
      result = await seen.redeemInvite('CODE', { email: 'a@b.com', password: 'pw' });
    });
    expect(result).toMatchObject({ success: false, status: 410, deadStatus: 'used' });
  });

  it('hands on the project a redeemed invite joined', async () => {
    authService.redeemInvite.mockResolvedValue({ user: { id: 'a@b.com' }, projectId: 'p1' });
    const { step } = await mount();
    let result;
    await step(async () => {
      result = await seen.redeemInvite('CODE', { email: 'a@b.com', password: 'pw' });
    });
    expect(result).toEqual({ success: true, projectId: 'p1' });
  });

  // H12-4: an admin whose Admin switch was turned off kept the Admin link and
  // screens after a reload, because isAdmin was read from what sign-in cached.
  it('reads the account again on load, so a removed Admin switch takes effect', async () => {
    authService.getCurrentUser.mockReturnValue({
      id: 'bea@example.com',
      displayName: 'Bea',
      isAdmin: true,
    });
    authService.refreshAccount.mockResolvedValue({
      id: 'bea@example.com',
      displayName: 'Bea',
      isAdmin: false,
    });
    localStorage.setItem('userId', 'bea@example.com');
    localStorage.setItem('isAdmin', 'true');
    const { step } = await mount();
    await step(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(authService.refreshAccount).toHaveBeenCalledTimes(1);
    expect(authService.refreshAccount).toHaveBeenCalledWith('bea@example.com');
    expect(seen.user.isAdmin).toBe(false);
    expect(localStorage.getItem('isAdmin')).toBe('false');
  });

  // A document read again with the sign-in lost signed out over typed text.
  it('stays signed in on screen for a refused read while the page holds unsent text', async () => {
    authService.getCurrentUser.mockReturnValue({ id: 'bea@example.com', displayName: 'Bea' });
    authService.staysThoughLost.mockReturnValue(true);
    const { step } = await mount();
    await step(() => seen.logout('expired'));
    expect(authService.logout).not.toHaveBeenCalled();
    expect(seen.user.displayName).toBe('Bea');
    await step(() => seen.logout());
    expect(authService.logout).toHaveBeenCalledTimes(1);
    authService.staysThoughLost.mockReturnValue(false);
  });

  // core-users-services-r4#3
  it('takes a name and picture changed in another browser on the next load', async () => {
    const cached = { id: 'bea@example.com', displayName: 'Bea', isAdmin: false, avatarHash: null };
    authService.getCurrentUser.mockReturnValue(cached);
    authService.refreshAccount.mockResolvedValue({
      ...cached,
      displayName: 'Bea B',
      avatarHash: 'abc',
    });
    localStorage.setItem('userId', 'bea@example.com');
    localStorage.setItem('displayName', 'Bea');
    const { step } = await mount();
    await step(() => new Promise((r) => setTimeout(r, 0)));
    expect(seen.user).toMatchObject({ displayName: 'Bea B', avatarHash: 'abc' });
    expect(localStorage.getItem('displayName')).toBe('Bea B');
    expect(localStorage.getItem('avatarHash')).toBe('abc');
  });

  // ui-shared-r4#4: the upload's callback was made before the name was saved.
  it('keeps a name saved while a picture was uploading', async () => {
    authService.getCurrentUser.mockReturnValue({ id: 'bea@example.com', displayName: 'Bea' });
    const { step } = await mount();
    const whenPicked = seen.updateUser;
    await step(() => seen.updateUser({ displayName: 'Bea B' }));
    await step(() => whenPicked({ avatarHash: 'abc' }));
    expect(seen.user).toMatchObject({ displayName: 'Bea B', avatarHash: 'abc' });
  });

  // x-two-tabs-r5#1: tab 1 is still Ana while Ben has signed in in tab 2.
  it('leaves what is stored for whoever another tab signed in', async () => {
    authService.getCurrentUser.mockReturnValue({ id: 'ana@example.com', displayName: 'Ana' });
    localStorage.setItem('userId', 'ben@example.com');
    localStorage.setItem('displayName', 'Ben');
    localStorage.setItem('avatarHash', 'ben-picture');
    const { step } = await mount();
    await step(() => seen.updateUser({ displayName: 'Ana A', avatarHash: null }));
    expect(seen.user.displayName).toBe('Ana A');
    expect(localStorage.getItem('displayName')).toBe('Ben');
    expect(localStorage.getItem('avatarHash')).toBe('ben-picture');
  });

  it('keeps the cached account and signs no one out when the read answers nothing', async () => {
    authService.getCurrentUser.mockReturnValue({
      id: 'bea@example.com',
      displayName: 'Bea',
      isAdmin: true,
    });
    const { step } = await mount();
    await step(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(authService.refreshAccount).toHaveBeenCalledTimes(1);
    expect(authService.logout).not.toHaveBeenCalled();
    expect(seen.user.isAdmin).toBe(true);
  });
});
