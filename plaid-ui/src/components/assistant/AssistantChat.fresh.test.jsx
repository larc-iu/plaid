import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';

// A screen asks for a new conversation about itself ("Discuss with the
// assistant" on a job's page, subject.js `useStartConversation`). The docked
// panel resumes the project's newest thread when it comes up, and its read of
// the list answers after the request: the new conversation must stand.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { renderComponent } = await import('../../test/renderComponent.jsx');
const { AssistantChat } = await import('./AssistantChat.jsx');
const { jobs, lastOpen, serviceCache } = await import('./jobs.js');
const chat = await import('../../test/assistantChat.jsx');
const { ADAPTER, chatClient } = chat;

const CONV = {
  messages: [
    { role: 'user', content: 'gloss it' },
    { role: 'assistant', content: 'Done.' },
  ],
  display: [
    { kind: 'user', text: 'gloss it' },
    { kind: 'assistant', text: 'Done.' },
  ],
};

// The panel's own state: which conversation is open, and the request.
const Panel = ({ client, projectId = 'p1', fresh, onFreshTaken, opened }) => {
  const [convId, setConvId] = useState(null);
  opened.push(convId);
  return (
    <AssistantChat
      projectId={projectId}
      projectName="Lamkang A"
      client={client}
      userId="u1"
      canWrite
      adapter={ADAPTER}
      conversationId={convId}
      onConversationId={(id) => setConvId(id)}
      resumeNewest
      fresh={fresh}
      onFreshTaken={onFreshTaken}
    />
  );
};

const mount = (client, props) =>
  renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/jobs/j1']}>
      <Panel client={client} {...props} />
    </MemoryRouter>,
  );

const thread = (m) => m.container.querySelector('.overflow-y-auto')?.textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  lastOpen.clear();
  serviceCache.clear();
});

describe('a new conversation a screen asked for', () => {
  it('is what the panel shows when it opens for it, not the newest thread', async () => {
    const client = chatClient({ conv: CONV });
    const taken = vi.fn();
    const opened = [];
    const m = await mount(client, { fresh: 1, onFreshTaken: taken, opened });
    await chat.flush(m, 10);
    expect(taken).toHaveBeenCalledTimes(1);
    expect(opened.every((id) => id === null)).toBe(true);
    expect(thread(m)).not.toContain('gloss it');
    await m.unmount();
  });

  it('replaces the thread the panel was showing', async () => {
    const client = chatClient({ conv: CONV });
    const taken = vi.fn();
    const opened = [];
    const m = await mount(client, { fresh: null, onFreshTaken: taken, opened });
    await chat.flush(m, 10);
    expect(opened.at(-1)).toBe('c1');
    expect(thread(m)).toContain('gloss it');
    await m.rerender(
      <MemoryRouter initialEntries={['/projects/p1/jobs/j1']}>
        <Panel client={client} fresh={2} onFreshTaken={taken} opened={opened} />
      </MemoryRouter>,
    );
    await chat.flush(m, 10);
    expect(taken).toHaveBeenCalledTimes(1);
    expect(opened.at(-1)).toBe(null);
    expect(thread(m)).not.toContain('gloss it');
    await m.unmount();
  });
});

// The mark that keeps the newest thread from being resumed over the new
// conversation outlived the visit: back in the project, the other project's
// conversation stayed, and then read as deleted.
describe('coming back to a project a new conversation was asked for in', () => {
  it("shows that project's own thread, not the one from the project between", async () => {
    const client = chatClient({ conv: CONV, where: { p2: [chat.SERVICE] } });
    client.records.set('igt:assistant:p2:meta:c2', { ...chat.META, id: 'c2' });
    client.records.set('igt:assistant:p2:conv:c2', {
      messages: [],
      display: [{ kind: 'user', text: 'the other project' }],
    });
    const at = (projectId, fresh) => (
      <MemoryRouter initialEntries={['/projects']}>
        <Panel client={client} projectId={projectId} fresh={fresh} opened={[]} />
      </MemoryRouter>
    );
    const m = await renderComponent(at('p1', { seq: 1 }));
    await chat.flush(m, 10);
    await m.rerender(at('p2', null));
    await chat.flush(m, 10);
    expect(thread(m)).toContain('the other project');
    await m.rerender(at('p1', null));
    await chat.flush(m, 10);
    expect(thread(m)).toContain('gloss it');
    await m.unmount();
  });
});

// H-SERVICES-5: the text went and the file stayed, and went out with the next
// conversation's first message.
describe('a file attached to a message not sent', () => {
  const attach = async (m) => {
    const input = m.container.querySelector('input[type="file"]');
    const file = new File(['a note'], 'notes.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await m.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    await chat.flush(m, 10);
    expect(m.container.textContent).toContain('notes.txt');
  };
  const button = (m, text) =>
    [...m.container.querySelectorAll('button')].find((b) => b.textContent.trim() === text);

  it('goes with its text when New conversation is pressed', async () => {
    const m = await chat.mountChat(chatClient({ conv: CONV }), {
      renderActions: ({ startNew }) => <button onClick={startNew}>New</button>,
    });
    await chat.flush(m, 10);
    await attach(m);
    await m.step(() => button(m, 'New').click());
    await chat.flush(m, 10);
    expect(m.container.textContent).not.toContain('notes.txt');
    await m.unmount();
  });

  it('is carried with the text out of a conversation deleted elsewhere', async () => {
    const client = chatClient({ conv: CONV });
    const m = await chat.mountChat(client);
    await chat.flush(m, 10);
    await attach(m);
    client.records.clear();
    await chat.typeAndSend(m, 'Read this');
    await chat.flush(m, 10);
    await m.step(() => button(m, 'New conversation').click());
    await chat.flush(m, 10);
    expect(m.container.querySelector('textarea').value).toBe('Read this');
    expect(m.container.textContent).toContain('notes.txt');
    await m.unmount();
  });
});
