import { describe, it, expect, vi, beforeEach } from 'vitest';

// The chat over a record only the assistant service writes, and that one tab
// at a time acts on (design/SINGLE-WRITER.md). A conversation deleted in
// another tab (H10-RECORD-5), a message sent while an approval runs
// (H10-RECORD-2), and the read-only state of a conversation another tab
// holds, with Continue here. The service's half is plaid-agent's
// test_single_writer.py.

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
const { ADAPTER, KEYS, META, SERVICE, chatClient, mountChat, typeAndSend } = chat;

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

// The user's data as core keeps it (404 for what is gone), written only by
// the assistant.
const fakeClient = ({ meta = META, conv = CONV } = {}) => {
  const client = chatClient({ meta, conv, answer: 'Answered.' });
  const { records } = client;
  const gone = () => Object.assign(new Error('Not found'), { status: 404 });
  client.messages.attachServiceRequest = vi.fn(() => new Promise(() => {}));
  client.userData.get = vi.fn(async (_u, key) => {
    if (!records.has(key)) throw gone();
    return { key, value: structuredClone(records.get(key)), version: 1 };
  });
  client.userData.put = vi.fn();
  client.userData.delete = vi.fn();
  client.server = { limits: vi.fn().mockResolvedValue({}) };
  client.serverNow = () => new Date();
  return client;
};

const ops = (client) => client.messages.requestService.mock.calls.map((c) => c[2].op);

const button = (m, label) => all(m.container, 'button').find((b) => b.textContent.trim() === label);

const mount = (client) => mountChat(client);

const flush = (m, times = 6) => chat.flush(m, times);

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  serviceCache.clear();
});

describe('a conversation deleted in another tab (H10-RECORD-5)', () => {
  it('keeps the page and the typed message, and offers a new conversation', async () => {
    const client = fakeClient();
    const m = await mount(client);
    await flush(m);
    client.records.delete(KEYS.meta);
    client.records.delete(KEYS.conv);
    await typeAndSend(m, 'Still there?');
    await flush(m, 10);
    expect(m.container.querySelector('textarea')).not.toBeNull();
    expect(m.container.textContent).toContain('This conversation was deleted.');
    expect(m.container.querySelector('textarea').value).toBe('Still there?');
    expect(m.container.querySelector('.overflow-y-auto').textContent).not.toContain('Still there?');
    const fresh = button(m, 'New conversation');
    expect(fresh).toBeTruthy();
    expect(client.records.has(KEYS.meta)).toBe(false);
    expect(client.userData.put).not.toHaveBeenCalled();
    await m.step(() => fresh.click());
    await flush(m);
    expect(m.container.querySelector('textarea').value).toBe('Still there?');
    expect(m.container.textContent).not.toContain('This conversation was deleted.');
    await m.unmount();
  });
});

describe('a message sent while an approval runs (H10-RECORD-2)', () => {
  it('waits in the composer, which says the changes are being applied', async () => {
    const client = fakeClient();
    const m = await mount(client);
    await flush(m);
    client.records.set(KEYS.meta, {
      ...client.records.get(KEYS.meta),
      pending: {
        kind: 'apply',
        requestId: 'r-apply',
        serviceId: SERVICE.serviceId,
        planId: 'p1',
        startedAt: new Date().toISOString(),
      },
    });
    await typeAndSend(m, 'And then?');
    await flush(m, 10);
    expect(m.container.textContent).toContain('The changes are being applied.');
    expect(m.container.querySelector('textarea').value).toBe('And then?');
    expect(client.records.get(KEYS.conv).display).toHaveLength(2);
    expect(client.userData.put).not.toHaveBeenCalled();
    await m.unmount();
  });
});

describe('an approval whose assistant stopped, before the service says so (H14-APPROVE)', () => {
  it('reads as applying, never as undecided', async () => {
    const pending = {
      kind: 'apply',
      requestId: 'r-dead',
      serviceId: SERVICE.serviceId,
      planId: 'plan-1',
      startedAt: new Date().toISOString(),
    };
    const client = fakeClient({
      meta: { ...META, pending },
      conv: {
        ...CONV,
        display: [
          ...CONV.display,
          {
            kind: 'assistant',
            text: 'A plan.',
            plan: { id: 'plan-1', summary: '1 change', labels: ['Set a gloss'] },
            status: null,
          },
        ],
      },
    });
    // The request is gone, and no assistant has settled its marker yet.
    client.messages.attachServiceRequest.mockImplementation(async () => {
      throw Object.assign(new Error('gone'), { status: 404 });
    });
    const m = await mount(client);
    await flush(m, 12);
    expect(m.container.textContent).toContain('Applying…');
    for (const name of ['Approve as unverified', 'Approve as verified']) {
      const approve = button(m, name);
      expect(!approve || approve.disabled).toBe(true);
    }
    const discard = button(m, 'Discard');
    expect(!discard || discard.disabled).toBe(true);
    await m.unmount();
  });
});

describe('a turn as it runs', () => {
  // The text the model wrote before a tool call used to vanish when the next
  // call began (TRANSPARENCY, item 1 of the request).
  it('keeps the text of an earlier call on screen, and it stays after the answer lands', async () => {
    const client = fakeClient();
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const step = {
      id: 'c1',
      name: 'search',
      kind: 'read',
      label: 'Searched for “kai”: 3 matches',
      round: 'r1',
      said: 'First I look for kai.',
    };
    client.assistant.during = async (emit) => {
      emit({ message: 'Writing…', text: 'First I look for kai.', trace: [] });
      emit({ message: 'Searching…', text: 'First I look for kai.', trace: [] });
      emit({ message: 'Thinking more…', text: '', trace: [{ ...step, stored: true }] });
      emit({ message: 'Writing…', text: 'Now the verbs.', trace: [{ ...step, stored: true }] });
      await gate;
    };
    client.assistant.answer = 'Two verbs.';
    client.assistant.item = { steps: [step], stepsSummary: '1 search · 1 step' };
    const m = await mount(client);
    await flush(m);
    await typeAndSend(m, 'Find kai.');
    await flush(m);
    const seen = m.container.textContent;
    expect(seen).toContain('First I look for kai.');
    expect(seen).toContain('Now the verbs.');
    expect(seen).toContain('Searched for “kai”: 3 matches');
    expect(seen.split('First I look for kai.')).toHaveLength(2);
    release();
    await flush(m, 10);
    const after = m.container.textContent;
    expect(after).toContain('Two verbs.');
    expect(after).toContain('First I look for kai.');
    expect(after).toContain('Searched for “kai”: 3 matches');
    await m.unmount();
  });
});

describe('the round under way', () => {
  // A round that thinks for minutes with no step and no text looked stalled,
  // and people stopped turns that were nearly done (survey 2026-11-17, item 3).
  // The page counts from the round's own start, which the service sends on
  // every progress event (REV-SVU-2, REV-SVU-3), never from its line.
  const STEP = {
    id: 'c1',
    name: 'search',
    kind: 'read',
    label: 'Searched for “kai”: 3 matches',
    round: 'r1',
    stored: true,
  };
  const thinkingLine = (m) =>
    all(m.container, 'li').find((li) => /^Thinking, /.test(li.textContent)) ?? null;
  const ago = (ms) => new Date(Date.now() - ms).toISOString();

  const turnOf = async (first) => {
    const client = fakeClient();
    let emitNow;
    client.assistant.during = async (emit) => {
      emitNow = emit;
      emit(first);
      await new Promise(() => {});
    };
    const m = await mount(client);
    await flush(m);
    await typeAndSend(m, 'Find kai.');
    await flush(m);
    const say = async (p) => {
      await m.step(() => emitNow(p));
      await flush(m);
    };
    return { m, say };
  };

  it('says the model is working on it, until a tool, a step or the text takes its place', async () => {
    const one = { n: 1, began: ago(0), waiting: false };
    const { m, say } = await turnOf({ message: 'Thinking…', text: '', trace: [], round: one });
    expect(thinkingLine(m)?.textContent).toBe('Thinking, 0 s');
    // The line under the conversation does not show it twice, and still
    // tells a screen reader (REV-SVU-4).
    const status = m.container.querySelector('[role="status"].animate-pulse');
    expect(status?.textContent).toBe('Thinking');
    expect(status?.querySelector('.sr-only')?.textContent).toBe('Thinking');
    await say({ message: 'Searching…', text: '', trace: [], round: null });
    expect(thinkingLine(m)).toBeNull();
    const two = { n: 2, began: ago(0), waiting: false };
    await say({ message: 'Thinking more…', text: '', trace: [STEP], round: two });
    expect(m.container.textContent).toContain('Searched for “kai”: 3 matches');
    expect(thinkingLine(m)?.textContent).toBe('Thinking, 0 s');
    // A wait for a busy model is said by the status line, not counted.
    await say({
      message: 'The model is busy.',
      text: '',
      trace: [STEP],
      round: { ...two, waiting: true },
    });
    expect(thinkingLine(m)).toBeNull();
    // The text streams: no count. A retry of the call sends its text again
    // from nothing, whatever its line: the count is back.
    await say({ message: 'Writing…', text: 'Three matches.', trace: [STEP], round: two });
    expect(thinkingLine(m)).toBeNull();
    expect(m.container.textContent).toContain('Three matches.');
    await say({ message: 'Writing…', text: '', trace: [STEP], round: two });
    expect(thinkingLine(m)?.textContent).toBe('Thinking, 0 s');
    await m.unmount();
  });

  it('counts from when the round began, not from when this page first heard of it', async () => {
    // A reload joins a turn started five minutes ago, three minutes into a
    // round: core replays the last progress event.
    const pending = {
      kind: 'turn',
      requestId: 'r-live',
      serviceId: SERVICE.serviceId,
      startedAt: ago(300_000),
    };
    const client = fakeClient({ meta: { ...META, pending } });
    const round = { n: 4, began: ago(180_000), waiting: false };
    client.messages.attachServiceRequest.mockImplementation((_p, _r, _t, onProgress) => {
      onProgress({ message: 'Thinking more…', text: '', trace: [STEP], round });
      return new Promise(() => {});
    });
    const m = await mount(client);
    await flush(m, 12);
    expect(thinkingLine(m)?.textContent).toMatch(/^Thinking, 3 min \d+ s$/);
    await m.unmount();
  });

  it('never counts longer than the turn, whatever the service’s clock says', async () => {
    // A service clock two hours behind the browser's (REV-SVU-R2-1).
    const round = { n: 1, began: ago(7_200_000), waiting: false };
    const { m } = await turnOf({ message: 'Thinking…', text: '', trace: [], round });
    expect(thinkingLine(m)?.textContent).toBe('Thinking, 0 s');
    await m.unmount();
  });

  it('shows no count where the service says nothing of the round', async () => {
    const { m } = await turnOf({ message: 'Thinking…', text: '', trace: [] });
    expect(thinkingLine(m)).toBeNull();
    expect(m.container.querySelector('[role="status"].animate-pulse')?.textContent).toBe(
      'Thinking…',
    );
    await m.unmount();
  });
});

describe('a message', () => {
  it('is shown at once, sent as a request, and the service writes it', async () => {
    const client = fakeClient();
    client.assistant.hang = true;
    const m = await mount(client);
    await flush(m);
    await typeAndSend(m, 'What next?');
    await flush(m);
    expect(m.container.textContent).toContain('What next?');
    expect(m.container.querySelector('textarea').value).toBe('');
    const [send] = client.messages.requestService.mock.calls
      .map((c) => c[2])
      .filter((d) => d.op === 'send');
    expect(send).toMatchObject({ text: 'What next?', create: false });
    expect(send.tab).toBeTruthy();
    expect(client.records.get(KEYS.meta).holder.tab).toBe(send.tab);
    expect(client.records.get(KEYS.conv).display.at(-1).text).toBe('What next?');
    expect(client.userData.put).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('goes back to the composer when the request ends before the service took it', async () => {
    const client = fakeClient();
    client.messages.requestService.mockImplementation(async (...a) => {
      if (a[2].op === 'send') throw Object.assign(new Error('Bad gateway'), { status: 502 });
      return client.assistant.requestService(...a);
    });
    const m = await mount(client);
    await flush(m);
    await typeAndSend(m, 'Lost on the way');
    await flush(m, 10);
    expect(m.container.querySelector('textarea').value).toBe('Lost on the way');
    expect(m.container.querySelector('.overflow-y-auto').textContent).not.toContain(
      'Lost on the way',
    );
    await m.unmount();
  });
});

describe('a first message the service never took', () => {
  it('leaves a new conversation, not a deleted one, with the text back in the composer', async () => {
    const client = fakeClient();
    client.records.clear();
    client.messages.requestService.mockImplementation(async (...a) => {
      if (a[2].op === 'send') throw Object.assign(new Error('Unavailable'), { status: 503 });
      return client.assistant.requestService(...a);
    });
    const m = await mountChat(client, { conversationId: null });
    await flush(m);
    await typeAndSend(m, 'First words.');
    await flush(m, 10);
    expect(m.container.querySelector('textarea').value).toBe('First words.');
    expect(m.container.textContent).not.toContain('This conversation was deleted.');
    expect(m.container.querySelector('.overflow-y-auto').textContent).not.toContain('First words.');
    await m.unmount();
  });
});

describe('one tab at a time', () => {
  it('takes a conversation nobody holds when it opens it', async () => {
    const client = fakeClient();
    const m = await mount(client);
    await flush(m, 10);
    expect(ops(client)).toContain('hold');
    const [hold] = client.messages.requestService.mock.calls.map((c) => c[2]);
    expect(hold).toMatchObject({ op: 'hold' });
    expect(hold.take).toBeUndefined();
    expect(client.records.get(KEYS.meta).holder.tab).toBe(hold.tab);
    expect(m.container.textContent).not.toContain('Open in another tab.');
    await m.unmount();
  });

  it('shows a conversation another tab holds read-only, until Continue here', async () => {
    const holder = { tab: 'another-tab', at: new Date().toISOString() };
    const client = fakeClient({
      meta: { ...META, holder },
      conv: {
        ...CONV,
        display: [
          ...CONV.display,
          {
            kind: 'assistant',
            text: 'A plan.',
            plan: { id: 'plan-1', summary: '1 change', labels: ['Set a gloss'] },
            status: null,
          },
        ],
      },
    });
    const m = await mount(client);
    await flush(m, 10);
    expect(m.container.textContent).toContain('Open in another tab.');
    expect(button(m, 'Approve as unverified')).toBeUndefined();
    expect(button(m, 'Approve as verified')).toBeUndefined();
    expect(button(m, 'Discard')).toBeUndefined();
    expect(m.container.querySelector('[title="Send"]').disabled).toBe(true);
    expect(client.records.get(KEYS.meta).holder.tab).toBe('another-tab');
    await m.step(() => button(m, 'Continue here').click());
    await flush(m, 10);
    expect(client.messages.requestService.mock.calls.at(-1)[2]).toMatchObject({
      op: 'hold',
      take: true,
    });
    const mine = client.messages.requestService.mock.calls.at(-1)[2].tab;
    expect(mine).not.toBe('another-tab');
    expect(client.records.get(KEYS.meta).holder.tab).toBe(mine);
    expect(m.container.textContent).not.toContain('Open in another tab.');
    expect(button(m, 'Approve as unverified')).toBeTruthy();
    expect(button(m, 'Approve as verified')).toBeTruthy();
    await m.unmount();
  });

  it('watches a turn another tab asked without a Stop, until Continue here', async () => {
    const holder = { tab: 'another-tab', at: new Date().toISOString() };
    const pending = {
      kind: 'turn',
      requestId: 'r-live',
      serviceId: SERVICE.serviceId,
      startedAt: new Date().toISOString(),
    };
    const client = fakeClient({
      meta: { ...META, holder, pending },
      conv: {
        messages: [...CONV.messages, { role: 'user', content: 'and now?' }],
        display: [...CONV.display, { kind: 'user', text: 'and now?' }],
      },
    });
    const m = await mount(client);
    await flush(m, 10);
    expect(m.container.textContent).toContain('Open in another tab.');
    expect(m.container.textContent).toContain('Thinking');
    expect(button(m, 'Stop')).toBeUndefined();
    await m.step(() => button(m, 'Continue here').click());
    await flush(m, 10);
    expect(button(m, 'Stop')).toBeTruthy();
    await m.unmount();
  });

  it('takes a conversation whose holder stopped renewing, without a click', async () => {
    const holder = { tab: 'another-tab', at: new Date(Date.now() - 6 * 60 * 1000).toISOString() };
    const client = fakeClient({ meta: { ...META, holder } });
    const m = await mount(client);
    await flush(m, 10);
    expect(client.records.get(KEYS.meta).holder.tab).not.toBe('another-tab');
    expect(m.container.textContent).not.toContain('Open in another tab.');
    await m.unmount();
  });

  it('turns read-only, keeping the text, when another tab took it meanwhile', async () => {
    const client = fakeClient();
    const m = await mount(client);
    await flush(m, 10);
    client.records.set(KEYS.meta, {
      ...client.records.get(KEYS.meta),
      holder: { tab: 'another-tab', at: new Date().toISOString() },
    });
    await typeAndSend(m, 'Mine?');
    await flush(m, 10);
    expect(m.container.querySelector('textarea').value).toBe('Mine?');
    expect(m.container.textContent).toContain('Open in another tab.');
    expect(client.records.get(KEYS.conv).display).toHaveLength(2);
    await m.unmount();
  });
});

describe('the size meter', () => {
  it('reads the size the service wrote on the entry', async () => {
    const client = fakeClient({ meta: { ...META, size: { bytes: 900, cap: 1000 } } });
    const m = await mount(client);
    await flush(m, 10);
    expect(m.container.textContent).toContain('This conversation is full.');
    await m.unmount();
  });
});

describe('a discard that is lost with the connection', () => {
  it('puts the card back undecided, though the record cannot be read either', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const plan = { id: 'plan-1', summary: '1 change', labels: ['Set a gloss'] };
    const client = fakeClient({
      conv: {
        ...CONV,
        display: [...CONV.display, { kind: 'assistant', text: 'A plan.', plan, status: null }],
      },
    });
    const m = await mount(client);
    await flush(m, 10);
    client.messages.requestService.mockRejectedValue(new Error('offline'));
    client.userData.get = vi.fn().mockRejectedValue(new Error('offline'));
    await m.step(() => button(m, 'Discard').click());
    await flush(m, 10);
    expect(button(m, 'Discard')).toBeTruthy();
    expect(button(m, 'Discard').disabled).toBe(false);
    await m.unmount();
  });
});

describe('a plan discarded', () => {
  it('says nothing was written and that the assistant waits, until the next message, with the keyboard in the composer', async () => {
    const plan = { id: 'plan-1', summary: '1 change', labels: ['Set a gloss'] };
    const client = fakeClient({
      conv: {
        ...CONV,
        display: [...CONV.display, { kind: 'assistant', text: 'A plan.', plan, status: null }],
      },
    });
    const real = client.messages.requestService.getMockImplementation();
    client.messages.requestService.mockImplementation(async (pid, sid, data, ...rest) => {
      if (data.op !== 'discard') return real(pid, sid, data, ...rest);
      const conv = client.records.get(KEYS.conv);
      conv.display.at(-1).status = 'discarded';
      return { kind: 'done', meta: client.records.get(KEYS.meta) };
    });
    const m = await mount(client);
    await flush(m, 10);
    const line = 'Nothing written. The assistant is waiting for your next message.';
    expect(m.container.textContent).not.toContain(line);
    await m.step(() => button(m, 'Discard').click());
    await flush(m, 10);
    expect(m.container.textContent).toContain('Discarded');
    expect(m.container.textContent).toContain(line);
    // The discard is recorded, and no turn is asked for.
    expect(ops(client)).toContain('discard');
    expect(ops(client)).not.toContain('send');
    await typeAndSend(m, 'Only the first one.');
    await flush(m, 10);
    expect(m.container.textContent).not.toContain(line);
    await m.unmount();
  });
});

describe('a conversation opened while the last one is still being taken', () => {
  it('is taken by this tab too', async () => {
    const client = fakeClient();
    client.records.set('igt:assistant:p1:meta:c2', { ...META, id: 'c2' });
    client.records.set('igt:assistant:p1:conv:c2', CONV);
    const real = client.messages.requestService.getMockImplementation();
    client.messages.requestService.mockImplementation((pid, sid, data, ...rest) =>
      data.conversationId === 'c1' ? new Promise(() => {}) : real(pid, sid, data, ...rest),
    );
    const chatAt = (conversationId) => (
      <MemoryRouter initialEntries={['/projects/p1']}>
        <AssistantChat
          projectId="p1"
          client={client}
          userId="u1"
          canWrite
          adapter={ADAPTER}
          conversationId={conversationId}
        />
      </MemoryRouter>
    );
    const m = await renderComponent(chatAt('c1'));
    await flush(m, 10);
    await m.rerender(chatAt('c2'));
    await flush(m, 10);
    const { requestService } = client.messages;
    const { tab } = requestService.mock.calls[0][2];
    expect(client.records.get('igt:assistant:p1:meta:c2').holder?.tab).toBe(tab);
    await m.unmount();
  });
});

describe('a plan beside a past version of the document', () => {
  const plan = { id: 'plan-1', summary: '1 change', labels: ['Set a gloss'] };
  const conv = {
    ...CONV,
    display: [...CONV.display, { kind: 'assistant', text: 'A plan.', plan, status: null }],
  };
  it('is not approved there, and says it needs the current version', async () => {
    const m = await mountChat(fakeClient({ conv }), { subject: { viewingPast: true } });
    await flush(m, 10);
    expect(button(m, 'Approve as verified')).toBeUndefined();
    expect(m.container.textContent).toContain(
      'Applying needs the current version of the document.',
    );
    expect(m.container.textContent).not.toContain('write access');
    await m.unmount();
  });

  it('names the access to a reader without it, whatever version is open', async () => {
    const m = await mountChat(fakeClient({ conv }), {
      canWrite: false,
      subject: { viewingPast: true },
    });
    await flush(m, 10);
    expect(m.container.textContent).toContain('Applying needs write access.');
    await m.unmount();
  });
});
