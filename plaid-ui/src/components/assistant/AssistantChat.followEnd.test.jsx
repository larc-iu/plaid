import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Where the conversation stands when something lands at its end. The reader at
// the end keeps the end, so a plan's buttons are in the box and not under the
// message box, and a reader further up is left where they are. jsdom lays
// nothing out, so a scrolling box is as tall as the buttons, paragraphs and
// list rows in it. The same in a browser: plaid-igt/e2e/assistant-plan-in-view.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { all } = await import('../../test/renderComponent.jsx');
const { useEffect, useLayoutEffect, useState } = await import('react');
const { jobs, serviceCache } = await import('./jobs.js');
const chat = await import('../../test/assistantChat.jsx');
const { ADAPTER, META, chatClient, mountChat, typeAndSend } = chat;

const BOX = 100;
const heightOf = (el) => el.querySelectorAll('button, p, li, tr').length * 50;

let saved;
beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  serviceCache.clear();
  const proto = window.HTMLElement.prototype;
  saved = ['scrollHeight', 'clientHeight'].map((k) => [
    k,
    Object.getOwnPropertyDescriptor(proto, k),
  ]);
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get() {
      return heightOf(this);
    },
  });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => BOX });
});
afterEach(() => {
  for (const [k, was] of saved) {
    if (was) Object.defineProperty(window.HTMLElement.prototype, k, was);
    else delete window.HTMLElement.prototype[k];
  }
});

const PLAN = {
  id: 'plan-1',
  summary: '1 deleted sentence',
  opCount: 1,
  changes: [{ label: 'delete the sentence', change: 'delete the sentence', where: { doc: 'T' } }],
};
const STEPS = [
  { id: 's1', name: 'read', label: 'Read Text 1' },
  { id: 's2', name: 'delete_sentence', label: 'Planned deleting 1 sentence' },
];
const planned = (extra = {}) => ({
  kind: 'assistant',
  text: 'One sentence would go.',
  plan: PLAN,
  status: null,
  steps: STEPS,
  stepsSummary: '1 planned change',
  createdAt: '2026-09-12T00:00:00Z',
  ...extra,
});
const CONV = {
  messages: [],
  display: [
    { kind: 'user', text: 'hello' },
    { kind: 'assistant', text: 'one\n\ntwo\n\nthree\n\nfour', plan: null, steps: [] },
  ],
};

const flush = (m) => chat.flush(m, 8);
const box = (m) => m.container.querySelector('section .overflow-y-auto');
const button = (m, text) => all(m.container, 'button').find((b) => b.textContent.trim() === text);
const scrollTo = (m, top) =>
  m.step(() => {
    box(m).scrollTop = top;
    box(m).dispatchEvent(new Event('scroll'));
  });
const atEnd = (m) => {
  expect(box(m).scrollHeight).toBeGreaterThan(BOX);
  expect(box(m).scrollTop).toBe(box(m).scrollHeight);
};

// A client whose assistant answers the next message with a plan.
const planClient = () => {
  const client = chatClient({ meta: META, conv: structuredClone(CONV), answer: 'x' });
  client.assistant.item = planned();
  return client;
};

describe('a plan that lands', () => {
  it('has its buttons in view, with the work of the turn opened above it', async () => {
    const m = await mountChat(planClient());
    await flush(m);
    await typeAndSend(m, 'delete it');
    await flush(m);
    expect(button(m, 'Discard')).toBeTruthy();
    expect(m.container.textContent).toContain('Planned deleting 1 sentence');
    atEnd(m);
    await m.unmount();
  });

  it('leaves a reader further up where they are', async () => {
    const client = planClient();
    const m = await mountChat(client);
    await flush(m);
    let go;
    client.assistant.during = () => new Promise((resolve) => (go = resolve));
    await typeAndSend(m, 'delete it');
    await flush(m);
    await scrollTo(m, 30);
    go();
    await flush(m);
    expect(button(m, 'Discard')).toBeTruthy();
    expect(box(m).scrollTop).toBe(30);
    await m.unmount();
  });

  it('is in view when the conversation is opened again', async () => {
    const conv = { ...CONV, display: [...CONV.display, planned()] };
    const m = await mountChat(chatClient({ meta: META, conv }));
    await flush(m);
    expect(button(m, 'Discard')).toBeTruthy();
    atEnd(m);
    await m.unmount();
  });

  it('discarded, shows the line under it', async () => {
    const conv = { ...CONV, display: [...CONV.display, planned()] };
    const m = await mountChat(chatClient({ meta: META, conv }));
    await flush(m);
    await m.step(() => button(m, 'Discard').click());
    await flush(m);
    expect(m.container.textContent).toContain('Nothing written.');
    atEnd(m);
    await m.unmount();
  });
});

describe('what the reader opens at the end', () => {
  it('does not move the conversation', async () => {
    const conv = { ...CONV, display: [...CONV.display, planned()] };
    const m = await mountChat(chatClient({ meta: META, conv }));
    await flush(m);
    const was = box(m).scrollTop;
    await m.step(() => button(m, '1 planned change').click());
    await flush(m);
    expect(box(m).scrollHeight).toBeGreaterThan(was);
    expect(box(m).scrollTop).toBe(was);
    await m.unmount();
  });
});

describe('a job card', () => {
  // Draws its button once a read of its own has answered, as igt's does.
  const JobCard = ({ onGrow }) => {
    const [read, setRead] = useState(false);
    useEffect(() => {
      const timer = setTimeout(() => setRead(true), 20);
      return () => clearTimeout(timer);
    }, []);
    useLayoutEffect(() => {
      if (read) onGrow();
    }, [read, onGrow]);
    return read ? <button type="button">Start job</button> : null;
  };

  it('has the button it drew late in view', async () => {
    const card = { id: 'card-1', documents: [], brief: 'b', status: null };
    const conv = {
      ...CONV,
      display: [...CONV.display, { kind: 'assistant', text: 'The job.', plan: null, job: card }],
    };
    const m = await mountChat(chatClient({ meta: META, conv }), {
      adapter: { ...ADAPTER, JobCard },
    });
    await flush(m);
    await m.step(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(button(m, 'Start job')).toBeTruthy();
    atEnd(m);
    await m.unmount();
  });
});
