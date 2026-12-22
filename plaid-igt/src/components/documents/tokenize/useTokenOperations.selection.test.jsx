// H-TEXT-1: a drag across plain text makes a word of the text it covers. The
// spaces at its edges came off its length and not its start, and a drag from
// another stretch was read as starting where this one does.
// H-TEXT-2: an edit made while a Baseline save is on its way was planned on
// the text before it, and landed in the wrong place.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { useTokenOperations } from './useTokenOperations.js';
import { notifyInfo } from '@/utils/feedback';

vi.mock('@ui/hooks/useServiceRequest.js', () => ({
  useServiceRequest: () => ({
    availableServices: [],
    isDiscovering: false,
    discoverServices: () => {},
    isProcessing: false,
    requestService: vi.fn(),
    cancelRequest: () => {},
    hasServices: false,
    progressPercent: null,
    progressMessage: null,
  }),
}));
vi.mock('@ui/hooks/useServiceSpot.js', () => ({
  useServiceSpot: () => ({ service: null, params: { errors: {}, coerced: () => ({}) } }),
}));
vi.mock('@/utils/feedback', () => ({
  humanizeError: (e) => String(e),
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
}));

let row;
let mounted;
beforeEach(() => vi.mocked(notifyInfo).mockClear());
afterEach(async () => {
  row?.remove();
  await mounted?.view.unmount();
  mounted = null;
});

const mount = async (over = {}) => {
  const doc = {
    id: 'd1',
    document: { id: 'd1' },
    project: { id: 'p1' },
    layerInfo: {
      primaryTextLayer: { id: 'tl' },
      primaryTokenLayer: { id: 'wl', tokens: [{ id: 'w1', begin: 0, end: 7 }] },
      sentenceTokenLayer: { id: 'sl' },
    },
    vocabularies: {},
    sentences: [],
    body: 'quickly',
    sentenceSplitLoss: vi.fn(() => ({ annotations: 0, links: 0 })),
    createToken: vi.fn(async () => true),
    deleteToken: vi.fn(async () => true),
    splitToken: vi.fn(async () => true),
    splitSentence: vi.fn(async () => true),
    splitSentencesAt: vi.fn(async () => true),
    mergeSentence: vi.fn(async () => true),
    tokenize: vi.fn(async () => 1),
    subscribe: () => () => {},
    getSnapshot: () => 0,
    ...over,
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
  mounted = { doc, view, ops: () => ops };
  return mounted;
};

// `marked` as one sentence row, `[dos]` a word and the rest plain stretches.
// Selects characters `from` to `to` of it, and releases over the stretch
// holding `to`, or `from` for a drag made backwards.
const drag = async (marked, from, to, { back = false } = {}) => {
  const { doc, ops, view } = await mount();
  row = document.createElement('div');
  let at = 0;
  const pieces = marked
    .split(/(\[[^\]]*\])/)
    .filter(Boolean)
    .map((s) => {
      const content = s.replace(/[[\]]/g, '');
      const el = document.createElement('span');
      el.textContent = content;
      row.append(el);
      const piece = { el, begin: at, end: at + content.length, content };
      at = piece.end;
      return piece;
    });
  document.body.append(row);
  const start = pieces.find((p) => from >= p.begin && from < p.end);
  const end = pieces.find((p) => to > p.begin && to <= p.end);
  const range = document.createRange();
  range.setStart(start.el.firstChild, from - start.begin);
  range.setEnd(end.el.firstChild, to - end.begin);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const over = back ? start : end;
  await view.step(() => ops().createTokenFromSelection({ target: over.el }, over));
  return doc.createToken.mock.calls;
};

describe('a drag across plain text', () => {
  it('makes a word of the text in it, without the spaces at either end', async () => {
    expect(await drag('uno dos tres', 4, 7)).toEqual([[4, 7]]);
  });
  it('drops a leading space', async () => {
    expect(await drag('uno dos tres', 3, 7)).toEqual([[4, 7]]);
    row.remove();
    await mounted.view.unmount();
    expect(await drag('uno dos tres', 3, 8, { back: true })).toEqual([[4, 7]]);
  });
  it('makes nothing when it takes in a word or another stretch, and says so', async () => {
    expect(await drag('uno [dos] tres cuatro', 0, 16)).toEqual([]);
    expect(notifyInfo).toHaveBeenCalledTimes(1);
  });
  it('and the same when made backwards', async () => {
    expect(await drag('uno [dos] tres cuatro', 0, 16, { back: true })).toEqual([]);
    expect(notifyInfo).toHaveBeenCalledTimes(1);
  });
});

describe('an edit while a Baseline save is on its way', () => {
  it('is refused, and says so', async () => {
    const { doc, ops, view } = await mount({ savingBaseline: true });
    for (const run of [
      () => ops().splitToken('w1', 2),
      () => ops().splitSentence(3),
      () => ops().splitSentencesAt([3]),
      () => ops().mergeSentence('s2'),
      () => ops().deleteToken('w1'),
      () => ops().handleTokenize(),
    ]) {
      vi.mocked(notifyInfo).mockClear();
      await view.step(run);
      expect(notifyInfo).toHaveBeenCalledTimes(1);
    }
    for (const name of [
      'splitToken',
      'splitSentence',
      'splitSentencesAt',
      'mergeSentence',
      'deleteToken',
      'tokenize',
    ]) {
      expect(doc[name], name).not.toHaveBeenCalled();
    }
  });
});
