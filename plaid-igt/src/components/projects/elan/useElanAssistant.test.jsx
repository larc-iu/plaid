import { describe, it, expect, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';
import { remembered } from '@ui/components/assistant/rememberedChoice.js';
import { readEaf } from '@/import/elan/readEaf';
import { tierSummary, withPresets } from '@/import/elan/settings';
import { eafXml } from '../../../../../plaid-convert/test/elanOutcomes.js';
import { useElanAssistant } from './useElanAssistant.js';

// H18: an assistant found while the import runs, or after it, starts no turn.

const ASSISTANT = {
  serviceId: 'igt:assist:one',
  serviceName: 'Helper',
  online: true,
  extras: { tasks: ['assist'], app: 'igt', record: 4, fill: 1 },
};
const files = [readEaf(eafXml([{ id: 'tx', anns: [['a1', 'hola', 0, 900]] }]), 'a.eaf')];
const sent = [];
const client = {
  messages: {
    discoverServices: async () => [ASSISTANT],
    requestService: () => {
      sent.push(1);
      return new Promise(() => {});
    },
  },
};
const state = () => ({
  files,
  summary: tierSummary(files),
  settings: withPresets(files, new Map()),
  chosen: new Map(),
  by: new Map(),
  counts: null,
  building: false,
});

const Probe = ({ idle }) => {
  useElanAssistant({
    client,
    projectId: 'p1',
    state,
    apply: () => {},
    options: {},
    past: true,
    afresh: () => {},
    idle,
  });
  return null;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('the assistant and the import run', () => {
  beforeEach(() => {
    serviceCache.clear();
    sent.length = 0;
  });

  it('starts no turn while the import runs or is done, and reads once it is idle again', async () => {
    const view = await renderComponent(<Probe idle={false} />);
    await view.step(settle);
    expect(sent).toHaveLength(0);
    await view.rerender(<Probe idle />);
    await view.step(settle);
    expect(sent).toHaveLength(1);
    await view.unmount();
  });

  it('says a stopped first read found after Next answers no reply, so Retry sends none (H-ASSISTANT-6)', async () => {
    const seen = {};
    const Held = () => {
      Object.assign(
        seen,
        useElanAssistant({
          client,
          projectId: 'p1',
          state,
          apply: () => {},
          options: {},
          past: true,
          afresh: () => {},
        }),
      );
      return null;
    };
    const view = await renderComponent(<Held />);
    await view.step(settle);
    // Found after Next: its first read is a turn in the chat, not the waiting view.
    expect(seen.working).toBe(true);
    expect(seen.firstRead).toBe(false);
    await view.step(async () => seen.stop());
    expect(seen.messages).toEqual([{ by: 'stopped', replied: false }]);
    await view.unmount();
  });
});

// The menu starts on the assistant the person picked in the assistant's panel.
describe('the assistant the menu starts on', () => {
  const KEY = 'igt:assistant-choice:p1';
  const helper = (name, props = {}) => ({
    ...ASSISTANT,
    serviceId: `igt:assist:${name}`,
    serviceName: name,
    ...props,
  });
  const two = [helper('a'), helper('b')];

  // `list` answers the read of the account's kept pick.
  const open = async (services, list, { past = false } = {}) => {
    const box = { asked: [], put: [] };
    const own = {
      messages: {
        discoverServices: async () => services,
        requestService: (_project, serviceId) => {
          box.asked.push(serviceId);
          return new Promise(() => {});
        },
      },
      userData: {
        list: async (user, { prefix }) => {
          box.read = [user, prefix];
          return list();
        },
        put: async (...args) => box.put.push(args),
      },
    };
    const Import = (p) => {
      box.helper = useElanAssistant({
        client: own,
        userId: 'u1',
        projectId: 'p1',
        state,
        apply: () => {},
        options: {},
        past,
        afresh: () => {},
        ...p,
      });
      return null;
    };
    const view = await renderComponent(<Import />);
    await view.step(settle);
    return {
      ...view,
      box,
      on: () => box.helper.service?.serviceId ?? null,
      go: async (p) => {
        await view.rerender(<Import {...p} />);
        await view.step(settle);
      },
    };
  };
  const kept = (name) => async () => [{ key: KEY, value: { serviceId: `igt:assist:${name}` } }];

  beforeEach(() => {
    serviceCache.clear();
    remembered.clear();
  });

  it('is the one picked in the panel, which is asked for the first read', async () => {
    const m = await open(two, kept('b'));
    expect(m.box.read).toEqual(['u1', KEY]);
    expect(m.on()).toBe('igt:assist:b');
    await m.go({ past: true });
    expect(m.box.asked).toEqual(['igt:assist:b']);
    await m.unmount();
  });

  it('is the first online where nothing is picked, or the one picked is offline or not offered here', async () => {
    const offline = [...two, helper('c', { online: false })];
    const unable = [...two, helper('c', { extras: { ...ASSISTANT.extras, fill: undefined } })];
    for (const [services, list] of [
      [two, async () => []],
      [offline, kept('c')],
      [unable, kept('c')],
      [
        two,
        async () => {
          throw new Error('no answer');
        },
      ],
    ]) {
      serviceCache.clear();
      remembered.clear();
      const m = await open(services, list);
      expect(m.on()).toBe('igt:assist:a');
      expect(m.box.helper.assistants).toHaveLength(2);
      await m.unmount();
    }
  });

  it('offers and asks none until the pick is read', async () => {
    let answer;
    const m = await open(two, () => new Promise((resolve) => (answer = resolve)), { past: true });
    expect(m.box.helper.assistants).toEqual([]);
    expect(m.box.asked).toEqual([]);
    await m.step(async () => {
      answer(await kept('b')());
      await settle();
    });
    expect(m.box.asked).toEqual(['igt:assist:b']);
    await m.unmount();
  });

  it('is changed for this import alone, and not by a pick made in the panel meanwhile', async () => {
    const m = await open(two, kept('b'));
    const [at] = remembered.keys();
    remembered.set(at, 'igt:assist:a');
    await m.go({});
    expect(m.on()).toBe('igt:assist:b');
    remembered.set(at, 'igt:assist:b');
    await m.step(() => m.box.helper.choose('igt:assist:a'));
    expect(m.on()).toBe('igt:assist:a');
    expect(m.box.put).toEqual([]);
    expect(remembered.get(at)).toBe('igt:assist:b');
    await m.unmount();
  });
});
