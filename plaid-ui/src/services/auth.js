import PlaidClient from '@larc-iu/plaid-client';
import { toast } from 'sonner';
import { notifySuccess, notifyWithAction } from '../lib/notify.js';
import { hasUnsavedDraft } from '../hooks/useUnsavedDraft.js';
import { anyDocumentSaving, anyWriteInFlight } from '../hooks/useSavingGuard.js';
import { signedInAgain } from '../lib/signInAgain.js';
import { markSigningOut, rememberReturnTo, takeReturnTo } from '../lib/returnTo.js';
import { t } from '../lib/i18n.js';

// The session every app in this repo holds: one backend, one JWT, one set of
// localStorage keys. The keys are deliberately NOT prefixed with `appPrefix`,
// unlike everything else this package writes: plaid-igt and plaid-ud share the
// server's tokens, and the e2e helpers seed the same names for both.

// Get base URL from environment or use default
const BASE_URL = import.meta.env.VITE_API_URL || window.location.origin;

let client = null;
let limitsRequest = null;

// Where the app's sign-in page is, as a hash route. The app names it, the way
// it names `createProtectedRoute`'s `loginPath`: a routing table is an app's
// own, and a default here would be one app's table living in the package.
// No default, so a forgotten call is loud rather than a silent no-op.
let loginRoute = null;

/** Tell the session where sign-in is. Call once, at startup, from main.jsx. */
export const configureAuth = ({ loginRoute: route }) => {
  loginRoute = route;
};

const signInRoute = () => {
  if (!loginRoute) {
    throw new Error(
      'plaid-ui: no loginRoute. Call configureAuth({loginRoute}) from the app entry.',
    );
  }
  return loginRoute;
};

// What an app keeps in the browser for the login, and must let go of when it
// signs out (plaid-igt's precedent counts in IndexedDB). The package knows
// nothing of what is kept, only that each hook runs before the page leaves.
const signOutHooks = new Set();

// How long signing out waits on the hooks. A browser store that never
// answers must not keep a person from signing out.
const SIGN_OUT_WAIT_MS = 2000;

/**
 * Run `fn` when this tab signs out, before the page reloads. It may return a
 * promise, which is waited on for a short while. It also runs, with
 * `{ elsewhere: true }`, when another tab of the browser signs out or signs
 * someone else in. Returns a function that takes the hook back.
 */
export const onSignOut = (fn) => {
  signOutHooks.add(fn);
  return () => signOutHooks.delete(fn);
};

// Every hook, each allowed to fail, settled or timed out together.
const runSignOutHooks = (info = {}) => {
  const settled = [...signOutHooks].map((fn) => {
    try {
      return Promise.resolve(fn(info)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  });
  return Promise.race([
    Promise.all(settled),
    new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
  ]);
};

// JWT parsing utility
function parseJwtPayload(token) {
  try {
    // JWT tokens have 3 parts separated by dots: header.payload.signature
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Invalid JWT token format');
    }

    // Decode the payload (second part)
    const payload = parts[1];
    // Add padding if needed for base64 decoding
    const paddedPayload = payload + '='.repeat((4 - (payload.length % 4)) % 4);
    const decodedPayload = atob(paddedPayload);

    return JSON.parse(decodedPayload);
  } catch (error) {
    console.error('Failed to parse JWT payload:', error);
    return null;
  }
}

// Extract user ID from JWT token
function getUserIdFromToken(token) {
  const payload = parseJwtPayload(token);
  return payload?.['user/id'] || null; // Note: Clojure namespaced keyword becomes "user/id"
}

// ---- a sign-in that stops working ----------------------------------------
//
// A 401 means the token expired, was revoked, or outlived a password change
// or a deactivated account. With nothing unsent it signs out as before. With a write
// refused, a draft typed, or a document still sending, the page stays: a
// notice offers sign-in in a new tab, and when that tab signs the same user
// in, every client this tab made takes the new token and carries on.
//
// A sign-out in another tab, or someone else signing in there, ends this
// tab's sign-in too (`endedElsewhere`): whoever sits down next must find no
// tab that still reads and writes as the last person.

// The token this tab signed in with. localStorage holds whatever tab signed
// in last, which need not be this tab's user.
const sessionToken = () => authService.getClient()?.token || null;

// Every client this session made, held weakly: an editor makes one per
// document it opens.
const sessionClients = new Set();
const track = (c) => {
  sessionClients.add(new WeakRef(c));
  return c;
};
const liveClients = () => {
  const out = [];
  for (const ref of sessionClients) {
    const c = ref.deref();
    if (c) out.push(c);
    else sessionClients.delete(ref);
  }
  return out;
};

// { user, toastId } while this tab's sign-in is lost, else null.
let signInLost = null;

// Whether leaving this page now would lose something not sent.
const unsentHere = () => !!hasUnsavedDraft() || anyDocumentSaving() || anyWriteInFlight();

// The person this tab is signed in as, or was when its sign-in was lost.
const thisUser = () => {
  if (signInLost) return signInLost.user;
  return client?.token ? getUserIdFromToken(client.token) : null;
};

// The person the browser's stored sign-in is for, which any tab may have made.
const storedUser = () => {
  const token = localStorage.getItem('token');
  return token ? getUserIdFromToken(token) : null;
};

const signInUrl = () =>
  `${window.location.origin}${window.location.pathname}${window.location.search}#${signInRoute().replace(/^#/, '')}`;

// The page stays for what is unsent on it, and says how to go on.
// `user` is this tab's, from its own client: localStorage is shared by every
// tab of the origin, and another may have signed someone else in already.
const loseSignIn = (user) => {
  const toastId = notifyWithAction(t('Your sign-in is no longer valid.'), t('Signed out'), {
    kind: 'error',
    duration: Infinity,
    label: t('Sign in'),
    onClick: (event) => {
      // The notice stays until the new tab has signed in.
      event?.preventDefault?.();
      window.open(signInUrl(), '_blank', 'noopener');
    },
  });
  signInLost = { user, toastId };
};

const onAuthError = (error) => {
  if (signInLost) return;
  const unsent = (error?.method && error.method !== 'GET') || unsentHere();
  if (!unsent) {
    // Another tab has signed in since, as someone else (`adoptToken` took it
    // otherwise). That sign-in is the browser's: this page comes up on it.
    const stored = localStorage.getItem('token');
    if (stored && stored !== sessionToken()) window.location.reload();
    else authService.logout('expired');
    return;
  }
  loseSignIn(thisUser());
};

// Another tab signing the same user in hands this one its token. With no
// sign-in lost here it is taken quietly: a password changed there has ended
// this tab's token, and its next read would sign the browser out.
const adoptToken = (token) => {
  for (const c of liveClients()) {
    c.token = token;
    c._authErrorFired = false;
  }
  if (!signInLost) return;
  const { toastId } = signInLost;
  signInLost = null;
  if (!toastId) return;
  toast.dismiss(toastId);
  signedInAgain();
  notifySuccess(t('Signed in'));
};

// The browser is signed out, or signed in as someone else, by another tab.
// No client of this tab may send as its old user again. The page goes too,
// to the sign-in page or up as whoever is signed in now, except where
// something on it is unsent: then it stays with the notice, and only the same
// person signing in again lets it send.
const endedElsewhere = () => {
  const user = thisUser();
  const hooks = runSignOutHooks({ elsewhere: true });
  for (const c of liveClients()) c.token = null;
  if (signInLost) return;
  if (unsentHere()) {
    loseSignIn(user);
    return;
  }
  // Lost with no notice, for a read refused while the page goes.
  signInLost = { user, toastId: null };
  hooks.then(() => {
    if (!signInLost) return;
    // As after a Sign out here: the next person does not land on this page.
    // An invite needs no sign-in, so it stays open.
    if (!localStorage.getItem('token') && !window.location.hash.startsWith('#/invite/')) {
      markSigningOut();
      window.location.hash = signInRoute();
    }
    window.location.reload();
  });
};

// Compares this tab's sign-in with the browser's.
const checkStoredSignIn = () => {
  const user = thisUser();
  if (!user) return;
  if (storedUser() === user) adoptToken(localStorage.getItem('token'));
  else endedElsewhere();
};
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === 'token' || e.key === null) checkStoredSignIn();
  });
  // A page the browser kept whole for Back heard nothing meanwhile.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) checkStoredSignIn();
  });
}

// Persist a freshly-authenticated client as the current session. Shared by
// login and invite redemption, which differ only in how they obtained the
// token. Everything after that (identify the user, fetch their profile, write
// localStorage) has to be identical, or a redeemed session ends up subtly
// unlike a logged-in one.
async function establishSession(authedClient) {
  client = authedClient;
  const token = client.token;

  const userId = getUserIdFromToken(token);
  if (!userId) {
    throw new Error('Could not extract user ID from token');
  }

  const userProfile = await client.users.get(userId);

  localStorage.setItem('token', token);
  localStorage.setItem('userId', userId);
  localStorage.setItem('displayName', userProfile.displayName);
  // Note: PlaidClient transforms is-admin to isAdmin
  localStorage.setItem('isAdmin', (userProfile.isAdmin || false).toString());
  // The profile picture's content hash, cached alongside the rest of the
  // session so the header avatar renders on first paint instead of after a
  // round-trip. Empty string means "no picture", which is a real state and has
  // to survive a reload as distinctly as a hash does.
  localStorage.setItem('avatarHash', userProfile.avatarHash || '');

  return {
    success: true,
    user: {
      id: userId,
      displayName: userProfile.displayName,
      isAdmin: userProfile.isAdmin || false,
      avatarHash: userProfile.avatarHash || null,
    },
  };
}

export const authService = {
  async login(email, password) {
    try {
      // Use PlaidClient's static login method
      return await establishSession(
        track(await PlaidClient.login(BASE_URL, email, password, { onAuthError })),
      );
    } catch (error) {
      console.error('Login failed:', error);
      throw error;
    }
  },

  // The server's /health, unauthenticated: which build it serves (build.js).
  health() {
    return PlaidClient.health(BASE_URL);
  },

  // The limits the server enforces, read once. Unauthenticated, since the
  // invite page needs the password minimum before anyone has a session. A
  // failed read is not kept, so the next caller asks again.
  serverLimits() {
    if (!limitsRequest) {
      limitsRequest = PlaidClient.info(BASE_URL)
        .then((info) => info?.limits ?? null)
        .catch((err) => {
          limitsRequest = null;
          throw err;
        });
    }
    return limitsRequest;
  },

  // Describe an invite code. Deliberately NOT authenticated: whoever follows
  // an invite link has no account yet, which is the entire point.
  async lookupInvite(code) {
    return PlaidClient.lookupInvite(BASE_URL, code);
  },

  // Redeem an invite and land logged in. The redeemer just chose these
  // credentials, so sending them to the login form to retype them would be a
  // pointless place to lose someone.
  async redeemInvite(code, { email, password, displayName }) {
    const { client: authed, projectId } = await PlaidClient.redeemInvite(
      BASE_URL,
      code,
      { email, password, displayName },
      { onAuthError },
    );
    const session = await establishSession(track(authed));
    // Signed in without the sign-in page, which clears these on its way out:
    // why the last session ended, and where it was.
    try {
      sessionStorage.removeItem('plaid:logout-reason');
    } catch {
      /* storage unavailable */
    }
    takeReturnTo();
    return { ...session, projectId };
  },

  // Whether a read refused now is not a reason to sign out: the notice is up
  // and something here is unsent, or the page is leaving already.
  staysThoughLost: () => !!signInLost && (!signInLost.toastId || unsentHere()),

  logout(reason = null) {
    // Named before anything is cleared, so a missing route is loud.
    const route = signInRoute();
    markSigningOut();
    // Someone else has signed in from another tab since. Theirs is the
    // browser's sign-in now, and stays.
    const mine = thisUser();
    const stored = storedUser();
    const keepStored = !!mine && !!stored && stored !== mine;
    client = null;
    signInLost = null;
    if (keepStored) {
      window.location.reload();
      return;
    }
    // Tell the login page why it is being shown (read once, then cleared).
    try {
      if (reason) sessionStorage.setItem('plaid:logout-reason', reason);
    } catch {
      /* storage unavailable */
    }
    // A session that ran out takes the reader back to this page after sign-in.
    if (reason === 'expired') rememberReturnTo(window.location.hash.replace(/^#/, ''));
    localStorage.removeItem('token');
    localStorage.removeItem('userId');
    localStorage.removeItem('displayName');
    localStorage.removeItem('isAdmin');
    localStorage.removeItem('avatarHash');
    // HashRouter plus a production base ('/igt/', '/ud/') mean sign-in lives in
    // the URL fragment. Navigating to an absolute path misses the SPA, since
    // the server has nothing there under the app's base. Set the fragment off
    // the current path so the base is preserved in both dev ('/') and prod,
    // then hard-reload to clear in-memory React state: the onAuthError path
    // calls logout() outside the AuthContext, so the user state will not reset
    // itself. What an app keeps for the login goes first (`onSignOut`).
    const leave = () => {
      window.location.hash = route;
      window.location.reload();
    };
    if (signOutHooks.size === 0) leave();
    else runSignOutHooks().then(leave);
  },

  getCurrentUser() {
    const displayName = localStorage.getItem('displayName');
    const userId = localStorage.getItem('userId');
    const token = localStorage.getItem('token');
    const isAdmin = localStorage.getItem('isAdmin') === 'true';

    if (!displayName || !userId || !token) return null;

    return {
      // `id` IS the email address the user logs in with; `displayName` is the
      // mutable label shown in the UI.
      id: userId,
      displayName,
      isAdmin: isAdmin,
      avatarHash: localStorage.getItem('avatarHash') || null,
    };
  },

  getToken() {
    return localStorage.getItem('token');
  },

  isAuthenticated() {
    return !!this.getToken();
  },

  getClient() {
    const token = localStorage.getItem('token');
    if (!client && token) {
      // Recreate client from stored token
      client = authService.newClient(token);
    }
    return client;
  },

  // The stored account read again, for what sign-in cached that can change
  // since (the Admin switch). Answers the account, or null when there is no
  // session to read or the read fails for any reason. It never signs out or
  // reloads: its client has no onAuthError, so a token no longer good is found
  // as before, by the next request the person makes. Not on the sign-in or
  // invite pages, which have no session to refresh.
  async refreshAccount(userId) {
    const token = localStorage.getItem('token');
    const hash = window.location.hash.replace(/^#/, '');
    const signIn = (loginRoute || '').replace(/^#/, '');
    if (!token || !userId || (signIn && hash.startsWith(signIn)) || hash.startsWith('/invite/')) {
      return null;
    }
    try {
      return await new PlaidClient(BASE_URL, token).users.get(userId);
    } catch (err) {
      console.warn('Could not read the account again:', err);
      return null;
    }
  },

  // A client of its own on the session's token, for a screen that needs one
  // (an editor's strict-mode client). It answers a 401 as every other does.
  // The token is this tab's, never one another tab signed a different user in with.
  newClient(token = sessionToken()) {
    return track(new PlaidClient(BASE_URL, token, { onAuthError }));
  },

  // A client of its own on `client`'s token, so its writes are an operation
  // of their own: tracked like every other, and its retries told to
  // `client`'s listeners (the retrying pill).
  clientApart(client) {
    const own = this.newClient(client.token);
    own.onRetry?.((info) => client._noteRetry?.(info));
    return own;
  },
};
