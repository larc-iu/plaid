import { describe, expect, it } from 'vitest';
import { askFill, fillAssistantsAmong, FILL_PROTOCOL } from './fill.js';

// Which assistant a form asks for one structured answer, and the request it
// sends (plaid_agent/core/fill.py).

const assistant = (serviceId, extras = {}, more = {}) => ({
  serviceId,
  online: true,
  ...more,
  extras: { tasks: ['assist'], app: 'igt', record: 4, fill: FILL_PROTOCOL, ...extras },
});

describe('fillAssistantsAmong', () => {
  it('lists by service id this app’s assistants online that fill', () => {
    const found = [
      assistant('igt:assist:zeta'),
      assistant('igt:assist:beta'),
      assistant('igt:assist:alpha', { fill: undefined }),
      assistant('igt:assist:aaa', {}, { online: false }),
      assistant('ud:assist:a', { app: 'ud' }),
      assistant('igt:assist:aa', { tasks: ['tag'] }),
      assistant('igt:assist:ab', {}, { servesYou: false }),
    ];
    expect(fillAssistantsAmong(found, 'igt').map((s) => s.serviceId)).toEqual([
      'igt:assist:beta',
      'igt:assist:zeta',
    ]);
  });

  it('is empty with none', () => {
    expect(fillAssistantsAmong([assistant('igt:assist:a', { fill: 2 })], 'igt')).toEqual([]);
    expect(fillAssistantsAmong(null, 'igt')).toEqual([]);
  });
});

describe('askFill', () => {
  const clientAnswering = (result, sent) => ({
    messages: {
      requestService: async (...args) => {
        sent.push(args);
        return result;
      },
    },
  });

  it('sends the data and schema as JSON text, as its own action, and reads the answer', async () => {
    const sent = [];
    const schema = { type: 'object', additionalProperties: false, properties: { rowsAll: {} } };
    const answer = await askFill(
      clientAnswering({ kind: 'filled', answer: '{"rows_all": [1]}' }, sent),
      'p1',
      assistant('igt:assist:a'),
      { task: 'Do it.', data: { tierName: 'tx' }, schema },
    );
    expect(answer).toEqual({ rows_all: [1] });
    const [[projectId, serviceId, body, , , , opts]] = sent;
    expect([projectId, serviceId]).toEqual(['p1', 'igt:assist:a']);
    expect(body).toEqual({
      op: 'fill',
      task: 'Do it.',
      data: '{"tierName":"tx"}',
      schema: JSON.stringify(schema),
    });
    expect(opts.noOperation).toBe(true);
    expect(opts.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects an answer that is not an object', async () => {
    for (const result of [{ kind: 'filled', answer: '[1]' }, { kind: 'done' }, null]) {
      await expect(
        askFill(clientAnswering(result, []), 'p1', assistant('igt:assist:a'), {
          task: 't',
          data: {},
          schema: { type: 'object' },
        }),
      ).rejects.toThrow();
    }
  });
});
