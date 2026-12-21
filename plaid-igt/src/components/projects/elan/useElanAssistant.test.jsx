import { describe, it, expect, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';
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
