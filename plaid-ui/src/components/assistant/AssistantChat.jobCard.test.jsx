import { describe, it, expect, vi, beforeEach } from 'vitest';

// A reply carrying a job card (an unattended job the app's assistant drafted):
// the chat draws it with the app's own card (adapter.JobCard) and, when the
// card ends, tells the service with the op `job`, shows the end at once and
// then the record as the service wrote it. An app with no JobCard draws none.
// Read-only where the conversation is another tab's. The Markdown export
// says it too. The service's half is plaid-agent's test_job_card.py.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { MemoryRouter } = await import('react-router-dom');
const { all, renderComponent } = await import('../../test/renderComponent.jsx');
const { AssistantChat } = await import('./AssistantChat.jsx');
const { jobs, serviceCache } = await import('./jobs.js');
const chat = await import('../../test/assistantChat.jsx');
const { conversationToMarkdown } = await import('./exportMarkdown.js');
const { ADAPTER, KEYS, META, chatClient, mountChat } = chat;

const CARD = {
  id: 'card-1',
  all: false,
  count: 1,
  documents: [{ id: 'd1', name: 'Text 1' }],
  brief: 'Gloss ka as go.',
  summary: '1 document, gloss',
  status: null,
};

const CONV = {
  messages: [
    { role: 'user', content: 'gloss it overnight' },
    { role: 'assistant', content: 'Here is the job.' },
  ],
  display: [
    { kind: 'user', text: 'gloss it overnight' },
    { kind: 'assistant', text: 'Here is the job.', plan: null, job: CARD },
  ],
};

// The app's card, as the chat hands it its props.
const seen = [];
const JobCard = (props) => {
  seen.push(props);
  return (
    <div data-testid="card">
      {props.card.status ?? 'waiting'}
      {!props.readOnly && (
        <button
          type="button"
          onClick={() => props.onSettle({ outcome: 'started', brief: 'Gloss ka as come.' })}
        >
          Start
        </button>
      )}
    </div>
  );
};

const fakeClient = (meta = META) =>
  chatClient({ meta, conv: structuredClone(CONV), answer: 'Answered.' });
const flush = (m, times = 6) => chat.flush(m, times);
const cardText = (m) => m.container.querySelector('[data-testid="card"]')?.textContent ?? null;

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  serviceCache.clear();
  seen.length = 0;
});

describe('a card while no assistant is online', () => {
  it('waits, and is live again once one is', async () => {
    const client = fakeClient();
    client.messages.discoverServices.mockResolvedValue([]);
    const m = await mountChat(client, { adapter: { ...ADAPTER, JobCard } });
    await flush(m);
    expect(m.container.textContent).toContain('No assistant online.');
    expect(seen.at(-1).busy).toBe(true);
    client.messages.discoverServices.mockResolvedValue([chat.SERVICE]);
    await m.step(() => window.dispatchEvent(new Event('focus')));
    await flush(m);
    expect(seen.at(-1).busy).toBe(false);
    await m.unmount();
  });
});

// Core answers the start after the reader has opened another conversation.
describe('a job started from a card no longer on screen', () => {
  it('is recorded on its own card, and never on the one shown', async () => {
    const client = fakeClient();
    const other = structuredClone(CONV);
    other.display[1].job.id = 'card-2';
    client.records.set('igt:assistant:p1:meta:c2', { ...META, id: 'c2' });
    client.records.set('igt:assistant:p1:conv:c2', other);
    const chatOn = (conversationId) => (
      <MemoryRouter initialEntries={['/projects/p1']}>
        <AssistantChat
          projectId="p1"
          client={client}
          userId="u1"
          canWrite
          adapter={{ ...ADAPTER, JobCard }}
          conversationId={conversationId}
        />
      </MemoryRouter>
    );
    const m = await renderComponent(chatOn('c1'));
    await flush(m);
    const { onSettle } = seen.at(-1);
    await m.rerender(chatOn('c2'));
    await flush(m);
    expect(seen.at(-1).card.id).toBe('card-2');
    await m.step(() => onSettle({ outcome: 'failed', reason: 'No.' }));
    await flush(m);
    const status = (id) => client.records.get(`igt:assistant:p1:conv:${id}`).display[1].job.status;
    expect(status('c1')).toBe('failed');
    expect(status('c2')).toBe(null);
    expect(cardText(m)).toContain('waiting');
    await m.unmount();
  });
});

describe('a job card in the chat', () => {
  it('is drawn by the app\'s card with the session client, and no "sent no text" line', async () => {
    const client = fakeClient();
    const m = await mountChat(client, { adapter: { ...ADAPTER, JobCard } });
    await flush(m);
    expect(cardText(m)).toContain('waiting');
    const props = seen.at(-1);
    expect(props.card.id).toBe('card-1');
    expect(props.projectId).toBe('p1');
    expect(props.client).toBe(client);
    expect(props.readOnly).toBe(false);
    expect(props.busy).toBe(false);
    expect(m.container.textContent).not.toContain('The assistant sent no text.');
  });

  it('tells the service how the card ended, and shows the record it wrote', async () => {
    const client = fakeClient();
    const m = await mountChat(client, { adapter: { ...ADAPTER, JobCard } });
    await flush(m);
    await m.step(() =>
      all(m.container, 'button')
        .find((b) => b.textContent === 'Start')
        .click(),
    );
    await flush(m);
    const sent = client.messages.requestService.mock.calls
      .map((c) => c[2])
      .find((d) => d.op === 'job');
    expect(sent).toMatchObject({
      op: 'job',
      conversationId: 'c1',
      cardId: 'card-1',
      outcome: 'started',
    });
    expect(cardText(m)).toContain('started');
    const stored = client.records.get(KEYS.conv).display[1].job;
    expect(stored).toMatchObject({ status: 'started', jobId: 'card-1' });
  });

  it('is read-only where another tab holds the conversation', async () => {
    const client = fakeClient({ ...META, holder: { tab: 'other', at: new Date().toISOString() } });
    const m = await mountChat(client, { adapter: { ...ADAPTER, JobCard } });
    await flush(m);
    expect(seen.at(-1).readOnly).toBe(true);
    expect(all(m.container, 'button').find((b) => b.textContent === 'Start')).toBeUndefined();
  });

  // RP-2: a plan drafted early in a job setup stayed undecided above the card
  // whose job was then started, and the box still asked for a decision on it.
  it('no longer asks for a decision on a plan once a job card follows it', async () => {
    const PLAN = {
      kind: 'assistant',
      text: 'A plan.',
      plan: { id: 'plan-1', summary: '1 change', labels: ['Set a gloss'] },
      status: null,
    };
    const placeholder = async (display) => {
      const m = await mountChat(
        chatClient({ meta: META, conv: { ...CONV, display }, answer: 'Answered.' }),
        { adapter: { ...ADAPTER, JobCard } },
      );
      await flush(m);
      const said = m.container.querySelector('textarea').getAttribute('placeholder');
      await m.unmount();
      return said;
    };
    expect(await placeholder([CONV.display[0], PLAN])).toContain(
      'Approve or discard the plan above',
    );
    for (const status of ['started', null]) {
      const said = await placeholder([
        CONV.display[0],
        PLAN,
        { kind: 'user', text: 'make it a job' },
        { kind: 'assistant', text: 'Here is the job.', job: { ...CARD, status } },
      ]);
      expect(said).not.toContain('Approve or discard');
    }
  });

  it('draws nothing for an app with no job card', async () => {
    const m = await mountChat(fakeClient());
    await flush(m);
    expect(cardText(m)).toBeNull();
  });

  it('says a reply sent no text where the app draws no card for it', async () => {
    const conv = structuredClone(CONV);
    conv.display[1].text = '';
    const m = await mountChat(chatClient({ meta: META, conv, answer: 'Answered.' }));
    await flush(m);
    expect(m.container.textContent).toContain('(The assistant sent no text.)');
  });
});

describe('a job card in the Markdown export', () => {
  it('says what it covers, how it ended and the instructions as sent', () => {
    const md = (job) =>
      conversationToMarkdown(
        { messages: [], display: [{ kind: 'assistant', text: 'Here.', job }] },
        { title: 'A thread' },
        { adapter: ADAPTER, projectId: 'p1', projectName: 'Lamkang A' },
      );
    expect(md(CARD)).toContain('**Proposed job:** Text 1. (Not yet started.)');
    expect(md(CARD)).toContain('Gloss ka as go.');
    const started = md({ ...CARD, status: 'started', sentBrief: 'Gloss ka as come.' });
    expect(started).toContain('**Job:** Text 1. (Started.)');
    expect(started).toContain('Gloss ka as come.');
    const names = Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, name: `Text ${i + 1}` }));
    expect(md({ ...CARD, documents: names, count: 12, status: 'discarded' })).toContain(
      '**Proposed job:** Text 1, Text 2, Text 3, Text 4, Text 5 and 7 more. (Discarded.)',
    );
    expect(md({ ...CARD, all: true, count: 9, status: 'discarded' })).toContain(
      '**Proposed job:** All documents (9). (Discarded.)',
    );
    // What the job fills and whether it may edit the text, as the card shows
    // them, on a card that has them.
    expect(md(CARD)).not.toContain('Fills:');
    const set = md({ ...CARD, fills: [{ id: 'L1', name: 'Case' }], editsText: false });
    expect(set).toContain('Fills: Case. Text: Unchanged.');
    expect(md({ ...CARD, fills: [], editsText: true })).toContain(
      'Fills: Nothing. Text: May be edited.',
    );
    expect(
      md({ ...CARD, fills: [{ id: 'L2', name: 'Word class' }], editsText: true, onlyNew: true }),
    ).toContain('Fills: Word class, only on the words the job adds. Text: May be edited.');
  });
});
