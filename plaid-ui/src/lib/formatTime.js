// Small time formatters. Ported from plaid-ud.
import { language } from './i18n.js';

const DIVISIONS = [
  { amount: 60, unit: 'second' },
  { amount: 60, unit: 'minute' },
  { amount: 24, unit: 'hour' },
  { amount: 7, unit: 'day' },
  { amount: 4.34524, unit: 'week' },
  { amount: 12, unit: 'month' },
  { amount: Number.POSITIVE_INFINITY, unit: 'year' },
];

// The locale the formatters follow: the interface's language, or in English
// the browser's own conventions, as before there was a choice of language.
export const locale = () => {
  const lng = language();
  return lng === 'en' ? undefined : lng;
};

// One formatter per locale, made when first asked for: the language is not
// known when this module loads.
const formatters = new Map();
const rtf = () => {
  const lng = locale();
  let f = formatters.get(lng);
  if (!f) {
    f = new Intl.RelativeTimeFormat(lng, { numeric: 'auto' });
    formatters.set(lng, f);
  }
  return f;
};

// Compact relative time, e.g. "3 hours ago" / "yesterday". '' for falsy/invalid.
// The one relative time in the app: every list column, the assistant's
// conversations, the comment threads, and the token list read the same way.
export const timeAgo = (iso, now = Date.now()) => {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  let duration = (then - now) / 1000; // seconds; negative = past
  for (const division of DIVISIONS) {
    if (Math.abs(duration) < division.amount) {
      return rtf().format(Math.round(duration), division.unit);
    }
    duration /= division.amount;
  }
  return '';
};

// When a message was sent, as a conversation shows it: the time of day alone
// when it is from the viewer's local day of `now` (ms), else the date and the
// time. '' for falsy/invalid.
export const messageTime = (iso, now) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(now).toDateString() === d.toDateString()
    ? d.toLocaleTimeString(locale(), { timeStyle: 'short' })
    : d.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
};

// Full localized timestamp, for tooltips. '' for falsy/invalid.
export const fullTimestamp = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(locale());
};

// A time inside a stored audit label, e.g. "2026-12-03 14:05:00 UTC". Fixed,
// as the labels are English: everyone who opens the history reads the same
// text, whatever language or time zone it was written in. '' for
// falsy/invalid.
export const auditTime = (iso) => {
  const d = new Date(iso || NaN);
  return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
};

// A localized date and time of day, e.g. "Dec 12, 2026, 3:12 AM". '' for
// falsy/invalid.
export const dateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
};

// `dateTime` with the seconds, e.g. "Dec 12, 2026, 3:12:05 AM", for times a
// minute does not tell apart. '' for falsy/invalid.
export const dateTimeSeconds = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'medium' });
};

// A localized date with no time, e.g. "Dec 12, 2026". '' for falsy/invalid.
export const fullDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(locale(), { dateStyle: 'medium' });
};
