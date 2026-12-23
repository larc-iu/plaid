import PlaidClient from '@larc-iu/plaid-client';
import { language, msg } from '../lib/i18n.js';

// The link a redeemer opens: the minting app's own origin and path, with the
// code. The server never learns the app's public URL, so the app that minted
// the invite is the one that names it, and `window.location` is authoritative
// here in a way no server config could be: it is literally where this user is.
export const inviteLinkFor = (code) => {
  const { origin, pathname } = window.location;
  return PlaidClient.inviteUrl(`${origin}${pathname}`, code);
};

// What each status looks like. Colour rather than a shadcn variant, because the
// five are read at a glance down a column and "active" and "revoked" are the
// two that matter. "inactive" is a link whose creator no longer has the access
// it grants, or a reset link for a deactivated account: dead for now, alive
// again if that changes back.
export const INVITE_STATUS_CLASS = {
  active: 'border-success/40 bg-success/10 text-success-foreground',
  used: 'border-border bg-muted text-muted-foreground',
  expired: 'border-border bg-muted text-muted-foreground',
  revoked: 'border-destructive/40 bg-destructive/10 text-destructive',
  inactive: 'border-warning/40 bg-warning/10 text-warning-foreground',
};

/** The hover text a status badge carries, where the word alone does not say
 * it. Messages: the badge calls t(). */
export const INVITE_STATUS_TITLE = {
  inactive: msg(
    'Creator no longer has the access this link grants, or the account it resets is deactivated',
  ),
};

/** Whether a link can still be revoked: one that works, or one that could again. */
export const inviteRevocable = (status) => status === 'active' || status === 'inactive';

/** The three levels an invite can grant on a project, lowest first. */
export const GRANT_ROLES = ['reader', 'writer', 'maintainer'];

/**
 * The two numbers of a new link, as typed, checked against what the server
 * takes: `{ maxUses, ttlDays }`, or `{ problem }`, a message. `Number` and not
 * `parseInt`, which reads 2.5 as 2 and 1e2 as 1.
 */
export const inviteNumbers = (uses, days) => {
  const within = (text, max) => {
    const n = String(text).trim() === '' ? NaN : Number(text);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
  };
  const maxUses = within(uses, Infinity);
  if (maxUses === null)
    return { problem: msg('Number of uses must be a whole number, 1 or more.') };
  const ttlDays = within(days, 365);
  if (ttlDays === null) return { problem: msg('Expiry must be a whole number of days, 1 to 365.') };
  return { maxUses, ttlDays };
};

/** A date as the reader's locale writes it, or nothing at all: in the
 * interface's language, or in English as the browser writes dates. */
export const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const lng = language();
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(lng === 'en' ? undefined : lng);
};
