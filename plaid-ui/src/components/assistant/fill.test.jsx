import { describe, expect, it, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { discoverServices } from '../../lib/discoverServices.js';
import {
  askFill,
  fillAssistantsAmong,
  NoAnswer,
  FILL_PROTOCOL,
  lookAgain,
  useFillAssistants,
} from './fill.js';

vi.mock('../../lib/discoverServices.js', () => ({ discoverServices: vi.fn() }));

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

  it('rejects with the reason, and the model’s words where it wrote and called no tool', async () => {
    const ask = (result) =>
      askFill(clientAnswering(result, []), 'p1', assistant('igt:assist:a'), {
        task: 't',
        data: {},
        schema: { type: 'object' },
      }).catch((e) => e);
    const said = await ask({ kind: 'unfilled', why: 'empty', said: 'Looks fine.' });
    expect(said).toBeInstanceOf(NoAnswer);
    expect([said.why, said.said]).toEqual(['empty', 'Looks fine.']);
    const busy = await ask({ kind: 'unfilled', why: 'busy' });
    expect([busy.why, busy.said]).toEqual(['busy', null]);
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

describe('useFillAssistants', () => {
  it('looks again while a project just made has no assistant', async () => {
    const answers = [[], [], [assistant('igt:assist:a')]];
    discoverServices.mockImplementation(() => Promise.resolve(answers.shift() ?? []));
    const seen = [];
    const client = {};
    const Probe = () => {
      const { assistants, looking } = useFillAssistants(client, 'p-new', 'igt');
      seen.push({ ids: assistants.map((s) => s.serviceId), looking });
      return null;
    };
    const ms = lookAgain.ms;
    lookAgain.ms = 10;
    try {
      const view = await renderComponent(<Probe />);
      expect(seen.at(-1)).toEqual({ ids: [], looking: true });
      await view.step(() => new Promise((done) => setTimeout(done, 100)));
      expect(seen.at(-1)).toEqual({ ids: ['igt:assist:a'], looking: false });
      // Found: it does not ask again.
      expect(discoverServices).toHaveBeenCalledTimes(3);
      await view.unmount();
    } finally {
      lookAgain.ms = ms;
    }
  });

  it('stops looking when the looks run out with none found', async () => {
    discoverServices.mockReset();
    discoverServices.mockImplementation(() => Promise.resolve([]));
    const seen = [];
    const client = {};
    const Probe = () => {
      seen.push(useFillAssistants(client, 'p-none', 'igt').looking);
      return null;
    };
    const { ms, times } = lookAgain;
    Object.assign(lookAgain, { ms: 5, times: 3 });
    try {
      const view = await renderComponent(<Probe />);
      expect(seen.at(-1)).toBe(true);
      await view.step(() => new Promise((done) => setTimeout(done, 100)));
      expect(seen.at(-1)).toBe(false);
      expect(discoverServices).toHaveBeenCalledTimes(3);
      await view.unmount();
    } finally {
      Object.assign(lookAgain, { ms, times });
    }
  });
});
