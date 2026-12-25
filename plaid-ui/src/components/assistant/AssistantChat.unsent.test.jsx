import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';

// The message being typed, its files and its reference: what a send carries,
// and that text a person typed is not lost on the way.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { renderComponent } = await import('../../test/renderComponent.jsx');
const { AssistantChat } = await import('./AssistantChat.jsx');
const { jobs, lastOpen, serviceCache, typed } = await import('./jobs.js');
const chat = await import('../../test/assistantChat.jsx');
const { ADAPTER, META, chatClient, mountChat, typeAndSend } = chat;
const flush = (m, times = 8) => chat.flush(m, times);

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

const sends = (client) => client.assistant.ops.filter((o) => o.op === 'send');

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  lastOpen.clear();
  typed.clear();
  serviceCache.clear();
});

describe('the reference Ask put on a message', () => {
  it.each([
    ['s1', 'Is this glossed like s12?'],
    ['a', 'What does this mean?'],
    ['s1', 'Why this gloss?'],
  ])('goes in front of the message whatever it holds (%s, %s)', async (ref, typed) => {
    const client = chatClient({ conv: CONV, answer: 'Yes.' });
    const m = await mountChat(client, { focus: { ref, label: ref }, onClearFocus: vi.fn() });
    await flush(m);
    await typeAndSend(m, typed);
    await flush(m);
    expect(sends(client).at(-1).text).toBe(`${ref}: ${typed}`);
    await m.unmount();
  });
});

const box = (m) => m.container.querySelector('textarea');
const type = (m, value) =>
  m.step(() => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(
      box(m),
      value,
    );
    box(m).dispatchEvent(new Event('input', { bubbles: true }));
  });
const attach = async (m, name = 'notes.txt') => {
  const input = m.container.querySelector('input[type="file"]');
  const file = new File(['a note'], name, { type: 'text/plain' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await m.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
};

// The chat with a conversation its surface holds, and a way to open another.
const held = {};
const Surface = ({ client, projectId = 'p1', start = 'c1', ...props }) => {
  const [convId, setConvId] = useState(start);
  held.open = setConvId;
  return (
    <MemoryRouter initialEntries={['/projects/p1']}>
      <AssistantChat
        projectId={projectId}
        client={client}
        userId="u1"
        canWrite
        adapter={ADAPTER}
        conversationId={convId}
        onConversationId={(id) => setConvId(id)}
        {...props}
      />
    </MemoryRouter>
  );
};
const withTwo = (over = {}) => {
  const client = chatClient({ conv: CONV, answer: 'Yes.', ...over });
  client.records.set('igt:assistant:p1:meta:c2', { ...META, id: 'c2', title: 'Second' });
  client.records.set('igt:assistant:p1:conv:c2', {
    messages: [],
    display: [{ kind: 'user', text: 'the second one' }],
  });
  return client;
};

describe('a message being typed', () => {
  it('is there again, with its files, when the panel comes back', async () => {
    const client = chatClient({ conv: CONV, answer: 'Yes.' });
    let m = await mountChat(client);
    await flush(m);
    await type(m, 'half a question');
    await attach(m);
    await flush(m);
    await m.unmount();
    m = await mountChat(client);
    await flush(m);
    expect(box(m).value).toBe('half a question');
    expect(m.container.textContent).toContain('notes.txt');
    await typeAndSend(m, 'half a question, whole');
    await flush(m);
    expect(sends(client).at(-1).files).toHaveLength(1);
    await m.unmount();
    m = await mountChat(client);
    await flush(m);
    expect(box(m).value).toBe('');
    expect(m.container.textContent).not.toContain('Remove notes.txt');
    await m.unmount();
  });

  it('is gone once sent, though the panel was hidden while its file was stored', async () => {
    const client = chatClient({ conv: CONV, answer: 'Yes.' });
    const real = client.messages.requestService.getMockImplementation();
    let stored;
    client.messages.requestService.mockImplementation((p, s, data, ...rest) =>
      data.op === 'attach'
        ? new Promise((resolve) => {
            stored = () => resolve(real(p, s, data, ...rest));
          })
        : real(p, s, data, ...rest),
    );
    let m = await mountChat(client);
    await flush(m);
    await attach(m);
    await flush(m);
    await typeAndSend(m, 'read this');
    await flush(m);
    await m.unmount();
    stored();
    m = await renderComponent(<div />);
    await flush(m);
    await m.unmount();
    expect(sends(client)).toHaveLength(1);
    m = await mountChat(client);
    await flush(m);
    expect(box(m).value).toBe('');
    expect(m.container.textContent).not.toContain('Remove notes.txt');
    await m.unmount();
  });

  it('stays with its project', async () => {
    const client = chatClient({ conv: CONV, where: { p2: [chat.SERVICE] } });
    const m = await renderComponent(<Surface client={client} />);
    await flush(m);
    await type(m, 'about the first');
    await m.rerender(<Surface client={client} projectId="p2" />);
    await flush(m);
    expect(box(m).value).toBe('');
    await m.rerender(<Surface client={client} projectId="p1" />);
    await flush(m);
    expect(box(m).value).toBe('about the first');
    await m.unmount();
  });

  it('has the browser ask before a reload takes it', async () => {
    const leave = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const m = await mountChat(chatClient({ conv: CONV }));
    await flush(m);
    expect(leave()).toBe(false);
    await type(m, 'half');
    expect(leave()).toBe(true);
    await type(m, '');
    expect(leave()).toBe(false);
    await m.unmount();
  });
});

describe('a message turned down while another conversation is on screen', () => {
  const turnDown = async (start, result) => {
    const client = withTwo();
    const real = client.messages.requestService.getMockImplementation();
    let answer;
    client.messages.requestService.mockImplementation((pid, sid, data, ...rest) =>
      data.op === 'send'
        ? new Promise((resolve, reject) => (answer = { resolve, reject }))
        : real(pid, sid, data, ...rest),
    );
    const m = await renderComponent(<Surface client={client} start={start} />);
    await flush(m);
    await typeAndSend(m, 'and this?');
    await flush(m);
    await m.step(() => held.open('c2'));
    await flush(m);
    await m.step(() => (result ? answer.resolve(result) : answer.reject(new Error('no'))));
    await flush(m);
    expect(box(m).value).toBe('');
    return m;
  };

  it('is back in the box, with the reason, in its own conversation', async () => {
    const m = await turnDown('c1', { kind: 'refused', why: 'busy', message: 'Busy there.' });
    await m.step(() => held.open('c1'));
    await flush(m);
    expect(box(m).value).toBe('and this?');
    expect(m.container.textContent).toContain('Busy there.');
    await m.unmount();
  });

  it('is back in a new conversation when it was a first message, and lists none', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen = [];
    const m = await turnDown(null, null);
    await m.rerender(
      <Surface client={withTwo()} renderSidebar={(c) => void seen.push(c.listProps.rows)} />,
    );
    await flush(m);
    expect(seen.at(-1).map((r) => r.title)).not.toContain('and this?');
    await m.step(() => held.open(null));
    await flush(m);
    expect(box(m).value).toBe('and this?');
    await m.unmount();
  });
});

describe('a first message never taken', () => {
  it('leaves one new conversation in the list, and no row for the message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = chatClient({ conv: CONV });
    const real = client.messages.requestService.getMockImplementation();
    client.messages.requestService.mockImplementation((pid, sid, data, ...rest) =>
      data.op === 'send' ? Promise.reject(new Error('no')) : real(pid, sid, data, ...rest),
    );
    let rows;
    const m = await renderComponent(
      <Surface
        client={client}
        start={null}
        renderSidebar={(c) => void (rows = c.listProps.rows)}
      />,
    );
    await flush(m);
    await typeAndSend(m, 'first words');
    await flush(m);
    expect(rows.map((r) => r.title)).toEqual(['New conversation', 'A thread']);
    expect(box(m).value).toBe('first words');
    await m.unmount();
  });
});

describe('a file still being read', () => {
  it('lets the message be typed, and sends it once the file is there', async () => {
    const client = chatClient({ conv: CONV, answer: 'Yes.' });
    let read;
    const text = vi
      .spyOn(File.prototype, 'arrayBuffer')
      .mockImplementation(() => new Promise((resolve) => (read = resolve)));
    const m = await mountChat(client);
    await flush(m);
    await attach(m);
    await flush(m);
    expect(box(m).readOnly).toBe(false);
    await typeAndSend(m, 'what is in it');
    await flush(m);
    expect(sends(client)).toHaveLength(0);
    expect(box(m).value).toBe('what is in it');
    await m.step(() => read(new TextEncoder().encode('a note').buffer));
    await flush(m);
    await typeAndSend(m, 'what is in it');
    await flush(m);
    expect(sends(client).at(-1).files).toHaveLength(1);
    text.mockRestore();
    await m.unmount();
  });

  it('is not attached to the new conversation started meanwhile', async () => {
    const client = chatClient({ conv: CONV });
    let read;
    const text = vi
      .spyOn(File.prototype, 'arrayBuffer')
      .mockImplementation(() => new Promise((resolve) => (read = resolve)));
    let start;
    const m = await renderComponent(
      <Surface client={client} renderSidebar={(c) => void (start = c.startNew)} />,
    );
    await flush(m);
    await attach(m);
    await flush(m);
    expect(read).toBeTruthy();
    await m.step(() => start());
    await m.step(() => read(new TextEncoder().encode('a note').buffer));
    await flush(m);
    expect(m.container.querySelector('[aria-label="Remove notes.txt"]')).toBeNull();
    text.mockRestore();
    await m.unmount();
  });
});
