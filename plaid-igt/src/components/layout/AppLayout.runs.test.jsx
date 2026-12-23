import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TASKS } from '@larc-iu/plaid-client';
import { drawn } from '@ui/test/toasts.jsx';
import { endRunElsewhere } from '@ui/test/awayRun.jsx';

// A service run that ends while the person is on another page of this app is
// announced there, in the app's own words for its counts, with a link to the
// document (plaid-ui useAwayRuns).

const toasts = vi.hoisted(() => []);
vi.mock('sonner', () => {
  const record = (kind) => (title, options) => toasts.push({ kind, title, ...options });
  const toast = record('info');
  for (const kind of ['success', 'error', 'warning']) toast[kind] = record(kind);
  return { toast };
});
const auth = vi.hoisted(() => {
  const client = {};
  return { client, user: { id: 'u', displayName: 'You' }, getClient: () => client };
});
vi.mock('@ui/contexts/useAuth.js', () => ({ useAuth: () => auth }));
vi.mock('@ui/components/assistant/AssistantChrome.jsx', () => ({
  AssistantChrome: ({ children }) => <div>{children({ chip: null })}</div>,
}));
vi.mock('@ui/components/shared/UserButton', () => ({ UserButton: () => null }));
vi.mock('@ui/components/announcements/AnnouncementsBell.jsx', () => ({
  AnnouncementsBell: () => null,
}));
vi.mock('@ui/components/announcements/useAnnouncements.js', () => ({
  useAnnouncements: () => ({ announcements: [] }),
}));
vi.mock('@ui/components/announcements/ImportantAnnouncement.jsx', () => ({
  ImportantAnnouncement: () => null,
}));
vi.mock('@ui/components/notifications/useNotifications.js', () => ({
  useNotifications: () => ({ notifications: [] }),
}));

const { configureUi } = await import('@ui/lib/uiConfig.js');
const { APP_ROUTES } = await import('../../appRoutes.js');
const { AppLayout: Layout } = await import('./AppLayout.jsx');

beforeEach(() => {
  configureUi({
    appPrefix: 'plaid_igt',
    configNamespace: 'igt',
    appName: 'Plaid',
    appRoutes: APP_ROUTES,
  });
  localStorage.clear();
  sessionStorage.clear();
  toasts.length = 0;
});

describe('a run that ends on another page', () => {
  it.each([
    ['Auto-analyze', TASKS.ANALYZE, { wordsWritten: 3 }, 'success', /3 words/],
    ['Transcribe', TASKS.TRANSCRIBE, { segmentsAdded: 2 }, 'success', /Added 2 segments/],
  ])('%s is announced in its own words, with a link', async (label, task, result, kind, words) => {
    await endRunElsewhere({ Layout, client: auth.client, task, label, result });
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe(kind);
    const { text, links } = drawn(toasts[0].description);
    expect(`${toasts[0].title} ${text.join(' ')}`).toMatch(words);
    expect(text.at(-1)).toBe('Story 1');
    expect(links).toEqual([`#${APP_ROUTES.document('p1', 'd1')}`]);
  });
});
