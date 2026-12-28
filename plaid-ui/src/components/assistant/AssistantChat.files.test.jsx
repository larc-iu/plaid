import { describe, it, expect, vi, beforeEach } from 'vitest';
import { all } from '../../test/renderComponent.jsx';

// The files of a conversation and the project's: one kept in the project, and
// one of the project's attached to a message.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  dismissToast: vi.fn(),
}));

const { jobs, lastOpen, serviceCache, typed } = await import('./jobs.js');
const chat = await import('../../test/assistantChat.jsx');
const { chatClient, mountChat, typeAndSend } = chat;
const flush = (m, times = 8) => chat.flush(m, times);

const CONV = {
  messages: [
    { role: 'user', content: 'clean it' },
    { role: 'assistant', content: 'Done.' },
  ],
  display: [
    {
      kind: 'user',
      text: 'clean it',
      files: [{ id: 'q1', name: 'grammar.pdf', bytes: 9, lines: 1, chunks: 1 }],
    },
    {
      kind: 'assistant',
      text: 'Done.',
      files: [{ id: 'r1', name: 'clean.csv', bytes: 8, lines: 2, chunks: 2, made: true }],
    },
  ],
};
const withFiles = (files) => {
  const client = chatClient({ conv: CONV, answer: 'Yes.' });
  const part = (file, n) => `igt:assistant:p1:file:c1:${file}:part:${n}`;
  client.records.set(part('q1', 0), 'Page 1.\n');
  client.records.set(part('r1', 0), 'form,');
  client.records.set(part('r1', 1), 'ka\n');
  client.files = {
    create: vi.fn(async (_p, file, { id }) => ({ id, name: file.name })),
    ...files,
  };
  return client;
};
const openMenu = async (m, label) => {
  await m.step(() =>
    m.container
      .querySelector(`[aria-label="${label}"]`)
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  return all(document.body, '[role="menuitem"]');
};

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  lastOpen.clear();
  typed.clear();
  serviceCache.clear();
});

describe('a file of the conversation', () => {
  it('is kept in the project with the bytes Download gives, on the click alone', async () => {
    const client = withFiles();
    const m = await mountChat(client);
    await flush(m);
    const made = await openMenu(m, 'Actions for clean.csv');
    expect(made.map((el) => el.textContent)).toEqual(['Download', 'Keep in project files']);
    expect(client.files.create).not.toHaveBeenCalled();
    await m.step(() => made[1].click());
    await flush(m);
    const asked = await openMenu(m, 'Actions for grammar.pdf');
    expect(asked.map((el) => el.textContent)).toEqual(['Keep text in project files']);
    await m.step(() => asked[0].click());
    await flush(m);
    const kept = client.files.create.mock.calls.map(([projectId, file]) => [projectId, file.name]);
    expect(kept).toEqual([
      ['p1', 'clean.csv'],
      ['p1', 'grammar.pdf.txt'],
    ]);
    const bytes = await client.files.create.mock.calls[0][1].arrayBuffer();
    expect(Buffer.from(bytes).toString()).toBe('\uFEFFform,ka\n');
  });

  it('has no menu for someone who cannot add files to the project', async () => {
    const m = await mountChat(withFiles(), { canWrite: false });
    await flush(m);
    expect(m.container.textContent).toContain('grammar.pdf');
    expect(m.container.querySelector('[title="Download clean.csv"]')).not.toBeNull();
    expect(m.container.querySelector('[aria-label^="Actions for"]')).toBeNull();
  });
});

describe('a file of the project', () => {
  it('is attached as an uploaded one is, for a reader too', async () => {
    const client = withFiles({
      list: vi.fn(async () => [
        { id: 'p7', name: 'style.md', size: 9, createdAt: '2026-12-01T10:00:00Z' },
      ]),
      download: vi.fn(async () => new Blob(['# Glosses'])),
    });
    const m = await mountChat(client, { canWrite: false });
    await flush(m);
    expect(client.files.list).not.toHaveBeenCalled();
    await m.step(() =>
      m.container.querySelector('[aria-label="Attach from project files"]').click(),
    );
    await flush(m);
    expect(client.files.download).not.toHaveBeenCalled();
    await m.step(() => document.querySelector('[role="dialog"] li button').click());
    await flush(m);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(m.container.querySelector('[aria-label="Remove style.md"]')).not.toBeNull();
    await typeAndSend(m, 'does this follow it?');
    await flush(m);
    const { ops } = client.assistant;
    expect(ops.find((o) => o.op === 'attach')).toMatchObject({
      file: { name: 'style.md' },
    });
    expect(ops.findLast((o) => o.op === 'send').files).toMatchObject([
      { name: 'style.md', bytes: 9, lines: 1, chunks: 1 },
    ]);
  });
});
