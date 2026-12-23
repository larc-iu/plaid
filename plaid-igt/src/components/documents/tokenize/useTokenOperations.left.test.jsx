import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { drawn } from '@ui/test/toasts.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { useTokenOperations } from './useTokenOperations.js';

// The built-in tokenizer goes on once its document was left, and says how it
// went on the page the person went to, with a link to the document.

const toasts = vi.hoisted(() => []);
vi.mock('@ui/lib/notify.js', () => {
  const say = (kind) => (message, title, options) =>
    toasts.push({ kind, title, message, ...options });
  return {
    notifySuccess: say('success'),
    notifyError: say('error'),
    notifyInfo: say('info'),
    notifyWarning: say('warning'),
    dismissToast: () => {},
  };
});
vi.mock('@ui/hooks/useServiceSpot.js', () => ({
  useServiceSpot: () => ({ service: null, params: { errors: {}, coerced: () => ({}) } }),
}));

describe('the built-in tokenizer, once its document was left', () => {
  it.each([
    [
      'refuses',
      (doc) => (doc.onError('Refused', new Error('Offline'), 'Failed to tokenize'), null),
    ],
    ['throws', () => Promise.reject(new Error('Offline'))],
  ])('names the document when it %s', async (_, outcome) => {
    toasts.length = 0;
    let finish;
    const doc = {
      id: 'd1',
      name: 'Story 1',
      document: { id: 'd1' },
      project: { id: 'p1' },
      layerInfo: {
        primaryTextLayer: { id: 'tl' },
        primaryTokenLayer: { id: 'wl', tokens: [] },
        sentenceTokenLayer: { id: 'sl' },
      },
      sentences: [],
      body: 'quickly',
      subscribe: () => () => {},
      getSnapshot: () => 0,
      tokenize: () => new Promise((resolve) => (finish = resolve)).then(() => outcome(doc)),
    };
    const lock = { release: vi.fn(), step: () => {}, report: () => {}, onProgress: () => {} };
    const acquire = vi.fn(() => lock);
    const client = { messages: { discoverServices: vi.fn(async () => []) } };
    let ops;
    const Probe = () => {
      ops = useTokenOperations();
      return null;
    };
    const view = await renderComponent(
      <DocumentProvider value={{ doc, client, acquireWriteLock: acquire }}>
        <Probe />
      </DocumentProvider>,
    );
    let run;
    await view.step(() => {
      run = ops.handleTokenize();
    });
    acquire.mock.calls[0][1].onLeave();
    await view.step(async () => {
      finish();
      await run;
    });
    expect(lock.release).toHaveBeenCalled();
    expect(toasts).toMatchObject([
      { kind: 'error', title: 'Failed to tokenize', message: 'Offline' },
    ]);
    expect(drawn(toasts[0].description)).toEqual({
      text: ['Offline', 'Story 1'],
      links: ['#/projects/p1/documents/d1'],
    });
    await view.unmount();
  });
});
