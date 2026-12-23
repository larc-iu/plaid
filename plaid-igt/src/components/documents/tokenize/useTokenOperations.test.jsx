import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { useTokenOperations } from './useTokenOperations.js';

// A Tokenize run that failed may still have written: its answer lost, or the
// service stopped partway. The document is read again before the lock goes,
// so what it stored shows. Not while the request is still out: its results
// are read when it finishes.

const requestService = vi.fn();
vi.mock('@ui/hooks/useServiceRequest.js', () => ({
  useServiceRequest: () => ({
    availableServices: [],
    isDiscovering: false,
    discoverServices: () => {},
    isProcessing: false,
    requestService,
    cancelRequest: () => {},
    hasServices: false,
    progressPercent: null,
    progressMessage: null,
  }),
}));
vi.mock('@ui/hooks/useServiceSpot.js', () => ({
  useServiceSpot: () => ({
    service: { serviceId: 'svc' },
    params: { errors: {}, coerced: () => ({}) },
  }),
}));
const cut = vi.hoisted(() => ({ annotations: 0, links: 0 }));
const underWords = vi.hoisted(() => ({ annotations: 0, links: 0 }));
const splitWord = vi.hoisted(() => ({ annotations: 0, links: 0 }));
vi.mock('../../../domain/annotationLoss.js', () => ({
  countAnnotationLossForWord: () => 0,
  countSubWordAnnotationLoss: () => underWords,
  countSplitWordLoss: () => splitWord,
  countReTokenizeLoss: () => ({ annotations: 0, links: 0 }),
  countReTokenizeCut: () => cut,
}));
const confirm = vi.hoisted(() => ({ answer: true, fn: null }));
vi.mock('@ui/components/shared/ConfirmProvider', () => ({
  useConfirm: () => confirm.fn,
}));
vi.mock('@/utils/feedback', () => ({
  humanizeError: (e) => String(e),
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
}));

const mount = async () => {
  const doc = {
    id: 'd1',
    // The page's own count of its redraws, and the version the server holds.
    version: 7,
    storedVersion: 41,
    whenSaved: vi.fn(async () => {}),
    document: { id: 'd1' },
    project: { id: 'p1' },
    layerInfo: {
      primaryTextLayer: { id: 'tl' },
      primaryTokenLayer: { id: 'wl', tokens: [{ id: 'w1', begin: 0, end: 7 }] },
      sentenceTokenLayer: { id: 'sl' },
    },
    sentences: [],
    reload: vi.fn(async () => {}),
    _reload: vi.fn(async () => {}),
    sentenceSplitLoss: vi.fn(() => ({ annotations: 0, links: 0 })),
    splitSentence: vi.fn(async () => true),
    splitToken: vi.fn(async () => true),
    body: 'quickly',
    subscribe: () => () => {},
    getSnapshot: () => 0,
  };
  const lock = { release: vi.fn(), step: () => {}, report: () => {}, onProgress: () => {} };
  let ops;
  const Probe = () => {
    ops = useTokenOperations();
    return null;
  };
  const view = await renderComponent(
    <DocumentProvider value={{ doc, client: {}, acquireWriteLock: () => lock }}>
      <Probe />
    </DocumentProvider>,
  );
  return { doc, lock, view, ops: () => ops };
};

describe('a Tokenize run that failed', () => {
  it('reads the document again before its lock goes', async () => {
    requestService.mockReset();
    requestService.mockRejectedValue(Object.assign(new Error('lost'), { status: 0 }));
    const { doc, lock, view, ops } = await mount();
    await view.step(() => ops().handleTokenize());
    expect(doc.reload).toHaveBeenCalledTimes(1);
    expect(lock.release).toHaveBeenCalledTimes(1);
    expect(doc.reload.mock.invocationCallOrder[0]).toBeLessThan(
      lock.release.mock.invocationCallOrder[0],
    );
    await view.unmount();
  });

  it('does not while the request is still out', async () => {
    requestService.mockReset();
    requestService.mockRejectedValue(Object.assign(new Error('still out'), { pending: true }));
    const { doc, view, ops } = await mount();
    await view.step(() => ops().handleTokenize());
    expect(doc.reload).not.toHaveBeenCalled();
    await view.unmount();
  });
});

// REV-N5-CORE F3: a tokenizer service resplitting the one sentence can cut
// relations a layer keeps inside one sentence. It asks first, with the most
// the new breaks can take, and runs on the answer with leave to overwrite:
// the service refuses to cut a person's relation without it (D7-FAKES), so
// a run asked only about the cut was refused after the person said yes.
describe('a Tokenize run whose new breaks can cut relations', () => {
  it('asks first, and runs on the answer with leave to cut', async () => {
    requestService.mockReset();
    requestService.mockResolvedValue({});
    cut.annotations = 3;
    const { doc, view, ops } = await mount();
    await view.step(() => ops().handleTokenize());
    expect(doc.whenSaved).toHaveBeenCalled();
    expect(requestService).not.toHaveBeenCalled();
    expect(ops().pendingTokenize).toMatchObject({ cut: 3, annotations: 0, links: 0 });
    await view.step(() => ops().confirmPendingTokenize());
    expect(requestService).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(requestService.mock.calls[0])).toContain('"overwrite":true');
    // The leave is for the document as counted: the service refuses one
    // changed since.
    expect(JSON.stringify(requestService.mock.calls[0])).toContain('"expectVersion":41');
    cut.annotations = 0;
    await view.unmount();
  });
});

// A sentence split deletes the relations a layer rule keeps inside one
// sentence that the new break cuts, whichever app made them. It asks first
// when there are any, and splits at once when there are none.
describe('a sentence split', () => {
  it('splits at once when it deletes nothing', async () => {
    const { doc, view, ops } = await mount();
    await view.step(() => ops().splitSentence(8));
    expect(doc.sentenceSplitLoss).toHaveBeenCalledWith([8]);
    expect(doc.splitSentence).toHaveBeenCalledWith(8);
    expect(ops().pendingStructural).toBe(null);
    await view.unmount();
  });

  // H6-2, REV-RL2-1: a multi-word expression the split cuts is not deleted,
  // so a split that does nothing else asks through the plain confirm, never
  // the red delete dialog. Its answer decides.
  it('asks with the plain confirm when it only cuts a multi-word expression', async () => {
    for (const answer of [false, true]) {
      confirm.fn = vi.fn(async () => answer);
      const { doc, view, ops } = await mount();
      doc.sentenceSplitLoss.mockReturnValue({
        annotations: 0,
        links: 0,
        hiddenMwes: 1,
        partialMwes: 2,
      });
      await view.step(() => ops().splitSentence(8));
      expect(confirm.fn).toHaveBeenCalledWith({
        title: 'Split sentence?',
        description:
          '1 multi-word expression will not be shown until the sentences are merged again.' +
          ' 2 multi-word expressions will be shown only in part until the sentences are merged again.',
        confirmLabel: 'Split',
        destructive: false,
      });
      expect(ops().pendingStructural).toBe(null);
      if (answer) expect(doc.splitSentence).toHaveBeenCalledWith(8);
      else expect(doc.splitSentence).not.toHaveBeenCalled();
      await view.unmount();
    }
  });

  it('keeps the red dialog, with both counts, when it also deletes something', async () => {
    confirm.fn = vi.fn(async () => true);
    const { doc, view, ops } = await mount();
    doc.sentenceSplitLoss.mockReturnValue({
      annotations: 1,
      links: 0,
      hiddenMwes: 1,
      partialMwes: 0,
    });
    await view.step(() => ops().splitSentence(8));
    expect(confirm.fn).not.toHaveBeenCalled();
    expect(ops().pendingStructural).toMatchObject({
      kind: 'sentence-split',
      annotations: 1,
      hiddenMwes: 1,
    });
    await view.step(() => ops().confirmPendingStructural());
    expect(doc.splitSentence).toHaveBeenCalledWith(8);
    await view.unmount();
  });

  it('asks first when it deletes annotations, and splits on the answer', async () => {
    const { doc, view, ops } = await mount();
    doc.sentenceSplitLoss.mockReturnValue({ annotations: 2, links: 0 });
    await view.step(() => ops().splitSentence(8));
    expect(doc.splitSentence).not.toHaveBeenCalled();
    expect(ops().pendingStructural).toMatchObject({
      kind: 'sentence-split',
      payload: { charPos: 8 },
      annotations: 2,
    });
    await view.step(() => ops().cancelPendingStructural());
    expect(doc.splitSentence).not.toHaveBeenCalled();
    await view.step(() => ops().splitSentence(8));
    await view.step(() => ops().confirmPendingStructural());
    expect(doc.splitSentence).toHaveBeenCalledWith(8);
    expect(ops().pendingStructural).toBe(null);
    await view.unmount();
  });
});

// A word split deletes the word's morphemes and what is on them. Another
// layer's token under the word is split with it and kept, so the question
// counts what the split deletes, not what a merge of the word would.
describe('a word split', () => {
  it('asks with what the split deletes', async () => {
    underWords.annotations = 5;
    splitWord.annotations = 2;
    splitWord.links = 1;
    const { doc, view, ops } = await mount();
    await view.step(() => ops().splitToken('w1', 2));
    expect(doc.splitToken).not.toHaveBeenCalled();
    expect(ops().pendingStructural).toMatchObject({ kind: 'split', annotations: 2, links: 1 });
    await view.step(() => ops().confirmPendingStructural());
    expect(doc.splitToken).toHaveBeenCalledWith('w1', 2);
    Object.assign(underWords, { annotations: 0 });
    Object.assign(splitWord, { annotations: 0, links: 0 });
    await view.unmount();
  });

  it('splits at once when the split deletes nothing', async () => {
    underWords.annotations = 5;
    const { doc, view, ops } = await mount();
    await view.step(() => ops().splitToken('w1', 2));
    expect(doc.splitToken).toHaveBeenCalledWith('w1', 2);
    expect(ops().pendingStructural).toBe(null);
    underWords.annotations = 0;
    await view.unmount();
  });
});
