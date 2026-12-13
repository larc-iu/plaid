// Services lists the app's spots and nothing else. What Auto-analyze's copy
// step copied had a card here, gone with the step (the grid suggests previous
// analyses in gray, and a suggestion is always the whole analysis). A
// project's old autoAnalysis settings are not read.
import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { ServicesSettings } from './ServicesSettings.jsx';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const makeClient = (config) => {
  const client = {
    sent: [],
    projects: { get: async () => ({ id: 'p1', config }) },
    messages: { discoverServices: async () => [], discardService: async () => {} },
  };
  client.batched = async (fn) => {
    const queued = [];
    await fn({ projects: { setConfig: (...args) => queued.push(args) } });
    client.sent.push(...queued);
  };
  return client;
};

const settle = async (view) => {
  for (let i = 0; i < 4; i++)
    await view.step(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
};

describe('Services', () => {
  it('has no card for copying previous analyses, and saves no autoAnalysis', async () => {
    const client = makeClient({ igt: { autoAnalysis: { copyAnalyses: false } } });
    const view = await renderComponent(<ServicesSettings projectId="p1" client={client} />);
    await settle(view);
    expect(document.body.textContent).toContain('Analysis (segmentation + glosses)');
    expect(document.body.textContent).not.toContain('Copy previous analyses');
    expect(all(document.body, '[id^="auto-analysis-copy"]')).toHaveLength(0);
    expect(client.sent.filter(([, , key]) => key === 'autoAnalysis')).toEqual([]);
    await view.unmount();
  });
});
