import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// Two counts of files no project lists: deleted ones, which the next start
// removes, and ones the database has no record of (an older backup was put
// back), which the server never deletes. The operator must not take the second
// for the first.

vi.mock('@ui/components/shared/ConfirmProvider', () => ({ useConfirm: () => async () => true }));

const { AdminServer } = await import('./AdminServer.jsx');

const client = (media) => ({
  admin: {
    server: vi.fn(async () => ({
      version: '1',
      jvm: {},
      database: {},
      media: { files: 5, bytes: 4096, ...media },
      settings: {},
      backup: { enabled: false, retention: 7, time: '03:00', directory: '/b', backups: [] },
    })),
    locks: vi.fn(async () => ({ entries: [] })),
    rateLimits: vi.fn(async () => ({ logins: [], ips: [], invites: [] })),
  },
});

const fact = (label) =>
  [...document.querySelectorAll('dt')].find((d) => d.textContent === label)?.nextElementSibling
    .textContent;

const show = async (media) => {
  const view = await renderComponent(
    <MemoryRouter>
      <AdminServer client={client(media)} />
    </MemoryRouter>,
  );
  await view.step(async () => {});
  return view;
};

describe('the Server tab, Media', () => {
  it('shows files the database has no record of apart from deleted ones', async () => {
    const view = await show({
      orphans: 1,
      orphanBytes: 1024,
      unclaimed: 2,
      unclaimedBytes: 2048,
    });
    expect(fact('Unreferenced')).toBe('1 files, 1.0 KB, collected at next restart');
    expect(fact('Not in the database')).toBe('2 files, 2.0 KB, never deleted');
    await view.unmount();
  });

  it('says None when there are none', async () => {
    const view = await show({ orphans: 0, orphanBytes: 0, unclaimed: 0, unclaimedBytes: 0 });
    expect(fact('Not in the database')).toBe('None');
    await view.unmount();
  });
});
