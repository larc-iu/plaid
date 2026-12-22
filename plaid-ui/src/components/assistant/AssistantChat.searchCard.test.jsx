import { describe, it, expect, vi, beforeEach } from 'vitest';

// The searches a reply wrote for the reader: drawn by the app's own card, in
// the reply they belong to and in the Markdown export.
vi.mock('../../utils/feedback.js', () => ({
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  humanizeError: (e, fallback) => e?.message || fallback,
}));

const { jobs, serviceCache } = await import('./jobs.js');
const chat = await import('../../test/assistantChat.jsx');
const { conversationToMarkdown } = await import('./exportMarkdown.js');
const { ADAPTER, META, chatClient, mountChat } = chat;

const reply = (fields = {}) => ({
  kind: 'assistant',
  text: 'Every verb.',
  plan: null,
  searches: [
    { project: 'p1', pattern: 'w[pos="v"]', hits: 2 },
    { project: 'p1', pattern: 'w[pos="n"]', hits: 3 },
  ],
  ...fields,
});
const conv = (item) => ({
  messages: [{ role: 'user', content: 'write me a search' }],
  display: [{ kind: 'user', text: 'write me a search' }, item],
});
const SearchCard = ({ card }) => <div data-testid="search">{`${card.pattern} ${card.hits}`}</div>;
const drawn = async (item, adapter) => {
  const m = await mountChat(chatClient({ meta: META, conv: conv(item), answer: 'x' }), { adapter });
  await chat.flush(m, 6);
  return m.container;
};

beforeEach(() => {
  jobs.clear();
  serviceCache.clear();
});

describe('the searches of a reply', () => {
  it('are drawn by the app’s card, also under a reply with no words', async () => {
    const adapter = { ...ADAPTER, SearchCard };
    const c = await drawn(reply({ text: '' }), adapter);
    expect([...c.querySelectorAll('[data-testid="search"]')].map((e) => e.textContent)).toEqual([
      'w[pos="v"] 2',
      'w[pos="n"] 3',
    ]);
    expect(c.textContent).not.toContain('(The assistant sent no text.)');
  });

  it('are left out where the app draws none', async () => {
    const c = await drawn(reply({ text: '' }), ADAPTER);
    expect(c.textContent).toContain('(The assistant sent no text.)');
  });

  it('are in the Markdown export as code', () => {
    const md = conversationToMarkdown(
      conv(reply()),
      { title: 'A thread' },
      { adapter: ADAPTER, projectId: 'p1', projectName: 'A' },
    );
    expect(md).toContain('Every verb.\n\n```\nw[pos="v"]\n```\n\n```\nw[pos="n"]\n```\n');
  });
});
