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
const { jobs, lastOpen, serviceCache } = await import('./jobs.js');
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

const thread = (m) => m.container.querySelector('.overflow-y-auto')?.textContent ?? '';
const sends = (client) => client.assistant.ops.filter((o) => o.op === 'send');

beforeEach(() => {
  vi.clearAllMocks();
  jobs.clear();
  lastOpen.clear();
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
