import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The Assistant tab's "Open in side panel": drawn where the window has room for
// the docked panel and an assistant is offered for the project, it opens the
// panel and leaves the tab for the project's first tab. What puts the tab's
// conversation in the panel is the handoff that already existed: the tab's chat
// leaves its conversation in `lastOpen` as it unmounts, and the panel, mounted
// afresh, comes back to it (useResumeConversation), or to its running job
// (`jobFor`). The real chrome, dock, panel and chat, over a fake assistant.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { StrictMode } = await import('react');
const { MemoryRouter, useLocation } = await import('react-router-dom');
const { renderComponent, byText } = await import('../../test/renderComponent.jsx');
const { ADAPTER, META, chatClient, flush, typeAndSend } = await import(
  '../../test/assistantChat.jsx'
);
const { AssistantChrome } = await import('./AssistantChrome.jsx');
const { AssistantSubjectProvider } = await import('./AssistantSubject.jsx');
const { AssistantTab } = await import('./AssistantTab.jsx');
const { saveDockOpen } = await import('./panelWidth.js');
const { jobs, lastOpen, serviceCache } = await import('./jobs.js');

const LABEL = 'Open in side panel';

// c1, the one the tab shows, and c2, newer, which is the one a panel with
// nothing handed over comes back to (`resumeNewest`).
const CONV = (text) => ({
  messages: [{ role: 'user', content: text }],
  display: [
    { kind: 'user', text },
    { kind: 'assistant', text: `Reply to ${text}`, plan: null, status: null },
  ],
});
const fakeClient = ({ online = true } = {}) => {
  const client = chatClient({ conv: CONV('first thread') });
  client.records.set('igt:assistant:p1:meta:c2', {
    ...META,
    id: 'c2',
    title: 'Newer',
    updatedAt: '2026-09-13T00:00:00Z',
  });
  client.records.set('igt:assistant:p1:conv:c2', CONV('newer thread'));
  if (!online) client.messages.discoverServices.mockImplementation(async () => []);
  return client;
};

const SUBJECT = { projectId: 'p1', projectName: 'Lamkang A', canWrite: true };

const seen = {};

// The app as each one wires it: the tab is the screen at `?tab=assistant`, and
// any other address is the project's Documents.
const Screen = ({ client }) => {
  const location = useLocation();
  seen.location = location;
  const onTab = new URLSearchParams(location.search).get('tab') === 'assistant';
  return (
    <AssistantChrome
      adapter={ADAPTER}
      client={client}
      user={{ id: 'u1' }}
      subject={SUBJECT}
      routeHasProject
      assistantRoute={onTab}
    >
      {({ chip }) => (
        <>
          <header>{chip}</header>
          {onTab ? (
            <AssistantTab
              projectId="p1"
              projectName="Lamkang A"
              client={client}
              userId="u1"
              canWrite
              adapter={ADAPTER}
            />
          ) : (
            <p data-testid="documents">Documents</p>
          )}
        </>
      )}
    </AssistantChrome>
  );
};

const mount = async (client, at = '/projects/p1?tab=assistant&conversation=c1') => {
  // Under StrictMode, as all three apps mount: its second run of each effect
  // on mount is what once wiped the handoff (useResumeConversation).
  const m = await renderComponent(
    <StrictMode>
      <MemoryRouter initialEntries={[at]}>
        <AssistantSubjectProvider>
          <Screen client={client} />
        </AssistantSubjectProvider>
      </MemoryRouter>
    </StrictMode>,
  );
  await flush(m, 8);
  return m;
};

const button = () => document.body.querySelector(`button[title="${LABEL}"]`);
const dock = () => document.body.querySelector('aside.border-l');
const asked = (client, op) =>
  client.messages.requestService.mock.calls.map((c) => c[2]).filter((d) => d.op === op);

beforeEach(() => {
  jobs.clear();
  lastOpen.clear();
  serviceCache.clear();
  saveDockOpen(false);
  window.innerWidth = 1280;
  vi.clearAllMocks();
});
afterEach(() => {
  saveDockOpen(false);
});

describe('Open in side panel, on the Assistant tab', () => {
  it('is drawn on a window with room for the panel, and not on a narrower one', async () => {
    const client = fakeClient();
    let m = await mount(client);
    expect(document.body.textContent).toContain('first thread');
    expect(button()).not.toBeNull();
    await m.unmount();

    window.innerWidth = 900;
    serviceCache.clear();
    m = await mount(client);
    expect(document.body.textContent).toContain('first thread');
    expect(button()).toBeNull();
    await m.unmount();
  });

  it('is not drawn where no assistant is online, nor on a conversation not yet started', async () => {
    let m = await mount(fakeClient({ online: false }));
    expect(button()).toBeNull();
    await m.unmount();

    // The tab comes back to the thread last open in this page session, which
    // the mount above left.
    serviceCache.clear();
    lastOpen.clear();
    m = await mount(fakeClient(), '/projects/p1?tab=assistant');
    expect(document.body.querySelector('textarea')).not.toBeNull();
    expect(button()).toBeNull();
    await m.unmount();
  });

  it('opens the panel on the conversation the tab shows, and goes to Documents', async () => {
    const client = fakeClient();
    const m = await mount(client);
    // The tab draws no dock beside itself.
    expect(dock()).toBeNull();
    await m.step(() => button().click());
    await flush(m, 10);
    expect(document.body.querySelector('[data-testid="documents"]')).not.toBeNull();
    expect(seen.location.pathname).toBe('/projects/p1');
    expect(seen.location.search).toBe('');
    expect(dock()).not.toBeNull();
    // c1, the one the tab showed, not c2, the newest (see the control below).
    expect(dock().textContent).toContain('first thread');
    expect(dock().textContent).not.toContain('newer thread');
    await m.unmount();
  });

  it('moves a turn under way to the panel, neither stopped nor sent again', async () => {
    const client = fakeClient();
    client.assistant.hang = true;
    const m = await mount(client);
    await typeAndSend(m, 'Still thinking?');
    await flush(m, 6);
    expect(asked(client, 'send')).toHaveLength(1);
    expect(byText(document.body, 'button', 'Stop')).not.toBeNull();
    await m.step(() => button().click());
    await flush(m, 10);
    expect(dock()).not.toBeNull();
    // The same turn, still running, in the panel.
    expect(dock().textContent).toContain('Still thinking?');
    expect(byText(dock(), 'button', 'Stop')).not.toBeNull();
    expect(asked(client, 'send')).toHaveLength(1);
    expect(asked(client, 'stop')).toHaveLength(0);
    expect(client.messages.cancelServiceRequest).not.toHaveBeenCalled();
    expect(jobs.get('c1')?.done).toBe(false);
    await m.unmount();
  });

  it('control: a panel opened on Documents with nothing handed over shows the newest', async () => {
    saveDockOpen(true);
    const m = await mount(fakeClient(), '/projects/p1');
    expect(dock()).not.toBeNull();
    expect(dock().textContent).toContain('newer thread');
    expect(dock().textContent).not.toContain('first thread');
    await m.unmount();
  });

  it('moves a new conversation whose first turn is still running', async () => {
    const client = fakeClient();
    client.assistant.hang = true;
    const m = await mount(client, '/projects/p1?tab=assistant');
    await typeAndSend(m, 'A brand new question');
    await flush(m, 6);
    expect(asked(client, 'send')).toHaveLength(1);
    await m.step(() => button().click());
    await flush(m, 10);
    expect(dock()).not.toBeNull();
    expect(dock().textContent).toContain('A brand new question');
    expect(dock().textContent).not.toContain('newer thread');
    expect(byText(dock(), 'button', 'Stop')).not.toBeNull();
    expect(asked(client, 'send')).toHaveLength(1);
    expect(client.messages.cancelServiceRequest).not.toHaveBeenCalled();
    await m.unmount();
  });
});
