import { describe, it, expect, vi, beforeEach } from 'vitest';

// A link to the Assistant tab that hands over a first message
// (`assistantDraftState`): the tab opens a new conversation with the text in
// the box, sent only when the reader sends it. Without one the tab opens as
// it always did.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { MemoryRouter } = await import('react-router-dom');
const { renderComponent } = await import('../../test/renderComponent.jsx');
const { ADAPTER, chatClient, flush } = await import('../../test/assistantChat.jsx');
const { AssistantTab } = await import('./AssistantTab.jsx');
const { assistantDraftState } = await import('./conversationParam.js');
const { jobs, lastOpen, serviceCache } = await import('./jobs.js');

const mount = (client, state) =>
  renderComponent(
    <MemoryRouter initialEntries={[{ pathname: '/projects/p1', search: '?tab=assistant', state }]}>
      <AssistantTab
        projectId="p1"
        projectName="Lamkang A"
        client={client}
        userId="u1"
        canWrite
        adapter={ADAPTER}
      />
    </MemoryRouter>,
  );

const box = (m) => m.container.querySelector('textarea');

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  lastOpen.clear();
  serviceCache.clear();
});

describe('a first message handed to the Assistant tab', () => {
  it('is in the box of a new conversation, and nothing is sent', async () => {
    const client = chatClient({});
    const text = 'Clean up “Story 1”: pause marks stand as words, “<p:>”.';
    const m = await mount(client, assistantDraftState(text));
    await flush(m, 10);
    expect(box(m).value).toBe(text);
    expect(client.messages.requestService).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('is not there when the link handed none', async () => {
    const client = chatClient({});
    const m = await mount(client, null);
    await flush(m, 10);
    expect(box(m).value).toBe('');
    await m.unmount();
  });
});
