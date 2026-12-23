import { useState, useEffect } from 'react';
import { authService } from '../services/auth.js';
import { humanizeError, signInError, statusOf } from '../lib/errors.js';
import { AuthContext } from './useAuth.js';
import { t } from '../lib/i18n.js';

// What sign-in cached of the account, changed since. The store is shared by
// every tab, and another may have signed someone else in: theirs stays.
const storeAccount = (userId, account) => {
  if (localStorage.getItem('userId') !== userId) return;
  if ('displayName' in account) localStorage.setItem('displayName', account.displayName);
  if ('isAdmin' in account) localStorage.setItem('isAdmin', String(!!account.isAdmin));
  if ('avatarHash' in account) localStorage.setItem('avatarHash', account.avatarHash || '');
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Check if user is already logged in
    const currentUser = authService.getCurrentUser();
    if (currentUser) {
      setUser(currentUser);
      // The account was cached at sign-in. An admin switched off since must
      // lose the admin screens on the next load, not at the next sign-in, and
      // a name or picture changed in another browser shows here. A read that
      // fails, or is not made, keeps the cached values.
      authService.refreshAccount(currentUser.id).then((account) => {
        if (!account) return;
        const now = {
          displayName: account.displayName,
          isAdmin: !!account.isAdmin,
          avatarHash: account.avatarHash || null,
        };
        if (Object.keys(now).every((k) => now[k] === currentUser[k])) return;
        storeAccount(currentUser.id, now);
        setUser((u) => (u?.id === currentUser.id ? { ...u, ...now } : u));
      });
    }
    setLoading(false);
  }, []);

  const login = async (email, password) => {
    try {
      const result = await authService.login(email, password);
      setUser(result.user);
      return { success: true };
    } catch (error) {
      return { success: false, error: signInError(error) };
    }
  };

  const redeemInvite = async (code, credentials) => {
    try {
      const result = await authService.redeemInvite(code, credentials);
      setUser(result.user);
      return { success: true, projectId: result.projectId };
    } catch (error) {
      return {
        success: false,
        status: error.status,
        // A 410 names why the link is dead (used, expired, revoked,
        // inactive), as the lookup does.
        deadStatus: statusOf(error) === 410 ? (error.responseData?.status ?? null) : null,
        error:
          statusOf(error) === 404
            ? t('This invitation link is not valid.')
            : humanizeError(error, t('Failed to redeem this invite.')),
      };
    }
  };

  // `reason` ('expired', 'password-changed') lets the login page say why it is showing.
  // A screen whose read was refused asks with 'expired', and the page still
  // stays while it holds something unsent (services/auth.js).
  const logout = (reason = null) => {
    if (reason === 'expired' && authService.staysThoughLost()) return;
    authService.logout(reason);
    setUser(null);
  };

  // Onto the account as it is now, not as the caller's render had it: a name
  // can be saved while a picture uploads.
  const updateUser = (updates) => {
    if (!user) return;
    storeAccount(user.id, updates);
    setUser((u) => (u?.id === user.id ? { ...u, ...updates } : u));
  };

  const client = user ? authService.getClient() : null;

  // Two ways to reach the same client, both of which callers already use.
  // `client` is null while signed out, for a screen that renders either way.
  // `getClient()` refuses instead, for a write path that has no answer without
  // one and would otherwise read a method off null several frames later.
  const getClient = () => {
    if (!client) {
      throw new Error('Not authenticated');
    }
    return client;
  };

  // A handle on the live client for the dev console. The gate is DEV, not
  // VITE_API_URL: that variable names a different API host, which a built
  // deployment may well set, and it is unset in both apps' dev configs.
  useEffect(() => {
    if (import.meta.env.DEV) {
      window.__client = client;
    }
  }, [client]);

  const value = {
    user,
    login,
    redeemInvite,
    logout,
    updateUser,
    isAuthenticated: !!user,
    loading,
    client,
    getClient,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
