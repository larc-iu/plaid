import { describe, it, expect } from 'vitest';
import { fakeAssistantService } from './fakeAssistantService.js';
import { RECORD_PROTOCOL } from '../components/assistant/useAssistantAvailable.js';

// The answers of the page tests' assistant that a page test could lean on by
// mistake, held to the real service's (plaid_agent/core/record_ops.py).

const KEYS = { meta: 'igt:assistant:p1:meta:c1', conv: 'igt:assistant:p1:conv:c1' };
const PLAN = { kind: 'plan', plan: { id: 'plan1' } };

const setUp = ({ meta = {}, item = PLAN } = {}) => {
  const records = new Map([
    [KEYS.meta, { id: 'c1', title: 'A thread', ...meta }],
    [KEYS.conv, { messages: [], display: [item] }],
  ]);
  const { requestService } = fakeAssistantService(records);
  const ask = (op, fields = {}) =>
    requestService('p1', 'igt:assist:one', {
      op,
      conversationId: 'c1',
      tab: 'here',
      record: RECORD_PROTOCOL,
      ...fields,
    });
  return { records, ask };
};

describe('the assistant of the page tests', () => {
  it.each([
    ['discarded', { ...PLAN, status: 'discarded' }],
    ['dismissed', { ...PLAN, status: 'stale', dismissed: true }],
  ])('answers done to the discard of a %s plan, and writes nothing', async (_name, item) => {
    const { records, ask } = setUp({ item });
    const before = new Map(records);
    const result = await ask('discard', { planId: 'plan1' });
    expect(result).toEqual({ kind: 'done', meta: before.get(KEYS.meta) });
    expect(records).toEqual(before);
  });

  it('refuses the discard of an applied plan', async () => {
    const { ask } = setUp({ item: { ...PLAN, status: 'applied' } });
    expect(await ask('discard', { planId: 'plan1' })).toMatchObject({
      kind: 'refused',
      why: 'decided',
    });
  });

  it('refuses a delete while changes are applied, and takes one during a turn', async () => {
    const applying = setUp({ meta: { pending: { kind: 'apply', requestId: 'r1' } } });
    expect(await applying.ask('delete')).toMatchObject({
      kind: 'refused',
      why: 'busy',
      message: 'That conversation is still applying changes. Delete it once they finish.',
    });
    expect(applying.records.size).toBe(2);
    const answering = setUp({ meta: { pending: { kind: 'turn', requestId: 'r1' } } });
    expect(await answering.ask('delete')).toEqual({ kind: 'done', meta: null });
    expect(answering.records.size).toBe(0);
  });

  it('refuses a file for a conversation another tab holds, and takes one it holds', async () => {
    const file = { id: 'f1', parts: ['abc'] };
    const at = new Date().toISOString();
    const theirs = setUp({ meta: { holder: { tab: 'there', at } } });
    expect(await theirs.ask('attach', { file })).toMatchObject({ kind: 'refused', why: 'held' });
    expect(theirs.records.size).toBe(2);
    const mine = setUp({ meta: { holder: { tab: 'here', at } } });
    expect(await mine.ask('attach', { file })).toMatchObject({ kind: 'done' });
    expect(mine.records.size).toBe(3);
  });
});
