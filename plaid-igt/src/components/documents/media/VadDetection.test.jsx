// The Speech detection dialog's footer: Discard is offered only when a run
// left proposals or discards to throw away. Detect starts fresh, and the
// dialog says so when there are discarded proposals it would bring back.
// Detect closes the dialog once the run has started, and leaves it open with
// the reason when it did not.
import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { VadDetection } from './VadDetection.jsx';

const mediaOps = (vad) => ({
  vad: { proposals: [], status: 'ready', error: null, cancel: vi.fn(), clear: vi.fn(), ...vad },
  detectSpot: { options: [], service: null },
  handleDetectSpeech: vi.fn(async () => null),
  cancelRequest: vi.fn(),
  channelSpeakers: null,
  channelCount: null,
});

// The opener at the end of the player row, labelled in words.
const opener = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Detect speech');

const footer = async (vad) => {
  const r = await renderComponent(<VadDetection mediaOps={mediaOps(vad)} />);
  await r.step(() => opener().click());
  const dialog = document.querySelector('[role="dialog"]');
  const text = dialog.textContent;
  const buttons = [...dialog.querySelectorAll('button')].map((b) => b.textContent.trim());
  await r.unmount();
  return { text, buttons };
};

describe('the Speech detection dialog', () => {
  it('offers no Discard when the run found no speech', async () => {
    const { text, buttons } = await footer({ foundCount: 0, hasAnalysis: true });
    expect(text).toContain('No speech found');
    expect(buttons).not.toContain('Discard');
  });

  it('offers Discard when the run found speech, proposed or all used up', async () => {
    const proposed = await footer({
      proposals: [{ id: 'vad-1', timeBegin: 1, timeEnd: 2 }],
      foundCount: 1,
      hasAnalysis: true,
    });
    expect(proposed.text).toContain('1 proposed segment');
    expect(proposed.buttons).toContain('Discard');
    const left = await footer({ foundCount: 2, hasAnalysis: true });
    expect(left.text).toContain('No proposals left');
    expect(left.buttons).toContain('Discard');
  });

  it('says that Detect brings back discarded proposals, only when there are some', async () => {
    const one = await footer({ foundCount: 2, hasAnalysis: true, discardedCount: 1 });
    expect(one.text).toContain('1 discarded proposal comes back on Detect.');
    const two = await footer({ foundCount: 2, hasAnalysis: true, discardedCount: 2 });
    expect(two.text).toContain('2 discarded proposals come back on Detect.');
    const none = await footer({ foundCount: 2, hasAnalysis: true, discardedCount: 0 });
    expect(none.text).not.toContain('discarded');
  });

  it('names the method that made the proposals (H2-3-1)', async () => {
    const { text } = await footer({
      proposals: [
        { id: 'vad-1', timeBegin: 1, timeEnd: 2 },
        { id: 'vad-2', timeBegin: 3, timeEnd: 4 },
      ],
      foundCount: 2,
      hasAnalysis: true,
      madeBy: { key: 'service:h3:detect', name: 'Scripted detector' },
    });
    expect(text).toContain('2 proposed segments from “Scripted detector”');
  });
});

describe('Detect', () => {
  const open = async (ops) => {
    const r = await renderComponent(<VadDetection mediaOps={ops} />);
    await r.step(() => opener().click());
    return r;
  };
  const detect = () =>
    [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.trim() === 'Detect',
    );

  it('closes the dialog once the run has started', async () => {
    const ops = mediaOps({ status: 'idle' });
    const r = await open(ops);
    await r.step(async () => detect().click());
    expect(ops.handleDetectSpeech).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBe(null);
    await r.unmount();
  });

  it('stays open with the reason when the run did not start', async () => {
    const ops = mediaOps({ status: 'idle' });
    ops.handleDetectSpeech = vi.fn(async () => 'The recording has not loaded.');
    const r = await open(ops);
    await r.step(async () => detect().click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBe(null);
    expect(dialog.querySelector('[role="alert"]').textContent).toBe(
      'The recording has not loaded.',
    );
    await r.unmount();
  });

  it('turns the button and does not open the dialog while a run goes on', async () => {
    const r = await renderComponent(<VadDetection mediaOps={mediaOps({ status: 'running' })} />);
    const button = opener();
    expect(button.disabled).toBe(true);
    expect(button.querySelector('svg.animate-spin')).not.toBe(null);
    await r.unmount();
  });
});
