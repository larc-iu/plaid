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
const { ADAPTER, chatClient, flush, typeAndSend } = await import('../../test/assistantChat.jsx');
const { AssistantTab } = await import('./AssistantTab.jsx');
const { assistantDraftState } = await import('./conversationParam.js');
const { DRAFT_ROWS } = await import('./draftRows.js');
const { jobs, lastOpen, serviceCache, typed } = await import('./jobs.js');

const mount = (client, state, adapter = ADAPTER) =>
  renderComponent(
    <MemoryRouter initialEntries={[{ pathname: '/projects/p1', search: '?tab=assistant', state }]}>
      <AssistantTab
        projectId="p1"
        projectName="Lamkang A"
        client={client}
        userId="u1"
        canWrite
        adapter={adapter}
      />
    </MemoryRouter>,
  );

const box = (m) => m.container.querySelector('textarea');

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  lastOpen.clear();
  serviceCache.clear();
  typed.clear();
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

  it('opens the box tall enough to show it, up to the box’s most', async () => {
    const client = chatClient({});
    const text = ['Help me clean up “Story 1”.', 'What looks odd:', '- a: “x”', '- b: “y”'].join(
      '\n',
    );
    const m = await mount(client, assistantDraftState(text));
    await flush(m, 10);
    expect(Number(box(m).getAttribute('rows'))).toBe(4);
    await m.unmount();
    const long = Array.from({ length: 30 }, (_, i) => `- line ${i}`).join('\n');
    const n = await mount(chatClient({}), assistantDraftState(long));
    await flush(n, 10);
    expect(Number(box(n).getAttribute('rows'))).toBe(DRAFT_ROWS);
    await n.unmount();
  });

  it('sets the box’s height once: typing keeps it, and after a send it is the usual', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `- line ${i}`).join('\n');
    const m = await mount(chatClient({}), assistantDraftState(long));
    await flush(m, 10);
    const rows = () => Number(box(m).getAttribute('rows'));
    expect(rows()).toBe(DRAFT_ROWS);
    await m.step(() => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(
        box(m),
        'short',
      );
      box(m).dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rows()).toBe(DRAFT_ROWS);
    await typeAndSend(m, 'short');
    await flush(m, 10);
    expect(rows()).toBe(2);
    await m.step(() => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(
        box(m),
        long,
      );
      box(m).dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rows()).toBe(2);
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

// A click sent the example with whatever file was attached, and dropped the
// text already typed.
describe('an example question', () => {
  it('is offered only while the box is empty', async () => {
    const examples = ['How many words are there?'];
    const m = await mount(chatClient({}), null, { ...ADAPTER, examples });
    await flush(m, 10);
    const example = () =>
      [...m.container.querySelectorAll('button')].find((b) => b.textContent === examples[0]);
    const type = (value) =>
      m.step(() => {
        Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(
          box(m),
          value,
        );
        box(m).dispatchEvent(new Event('input', { bubbles: true }));
      });
    expect(example().disabled).toBe(false);
    await type('half a question');
    expect(example().disabled).toBe(true);
    await type('');
    expect(example().disabled).toBe(false);
    await m.unmount();
  });
});
