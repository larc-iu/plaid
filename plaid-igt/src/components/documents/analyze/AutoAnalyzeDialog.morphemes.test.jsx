import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { AutoAnalyzeDialog } from './AutoAnalyzeDialog.jsx';

// REV-MORPH MUST-2: with morphemes off (Settings, Annotation, Enable
// morphemes), Auto-analyze writes no morpheme. Both built-in steps are told
// so, the segmenting step is not offered, a linking service gets no morpheme
// layer, and the notice speaks of words only.

const requestService = vi.fn();
vi.mock('@ui/hooks/useServiceRequest.js', () => ({
  useServiceRequest: () => ({
    availableServices: [],
    isDiscovering: false,
    discoverServices: () => {},
    isProcessing: false,
    requestService: (...a) => requestService(...a),
    cancelRequest: async () => {},
    progressPercent: null,
    progressMessage: null,
  }),
}));
// Which spot is a service is set per test, by task.
let spots = {};
vi.mock('@ui/hooks/useServiceSpot.js', () => ({
  useDisarmOnShow: () => {},
  useServiceSpot: ({ task }) =>
    spots[task] ?? { service: null, isBuiltin: false, params: { errors: {}, coerced: () => ({}) } },
}));
vi.mock('@ui/components/services/ServiceRunDialog.jsx', () => ({
  ServiceRunDialog: ({ onRun, children }) => (
    <div>
      <button data-run onClick={onRun}>
        Run
      </button>
      {children}
    </div>
  ),
}));
vi.mock('@ui/components/services/ServiceMethodRow.jsx', () => ({
  ServiceMethodChoice: () => null,
  ServiceMethodOptions: () => null,
}));
const runBuiltinAnalysis = vi.fn();
vi.mock('@/domain/autoPass', () => ({ runBuiltinAnalysis: (...a) => runBuiltinAnalysis(...a) }));
const notifySuccess = vi.fn();
vi.mock('@/utils/feedback', () => ({
  humanizeError: (e) => String(e),
  notifySuccess: (...a) => notifySuccess(...a),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
}));

const service = (id) => ({
  service: { serviceId: id, serviceName: id },
  isBuiltin: false,
  params: { errors: {}, coerced: () => ({ overwrite: true }) },
});
const builtinLink = {
  service: null,
  isBuiltin: true,
  params: { errors: {}, coerced: () => ({}) },
};

const mount = async ({ hidden }) => {
  const doc = {
    id: 'd1',
    project: { id: 'p1', config: {} },
    vocabularies: { v1: { id: 'v1', items: [] } },
    layerInfo: {
      primaryTokenLayer: { id: 'wl' },
      morphemeTokenLayer: {
        id: 'ml',
        config: hidden ? { igt: { showInAnalyze: false } } : {},
        spanLayers: [],
      },
      sentenceTokenLayer: { id: 'sl' },
    },
    reload: vi.fn(async () => {}),
  };
  const lockSteps = [];
  const lock = { release: vi.fn(), step: () => {}, report: () => {}, onProgress: () => {} };
  const acquireWriteLock = (_label, opts) => {
    lockSteps.push(...opts.steps);
    return lock;
  };
  const view = await renderComponent(
    <DocumentProvider value={{ doc, client: {}, acquireWriteLock, writeLock: null }}>
      <AutoAnalyzeDialog open onOpenChange={() => {}} doc={doc} />
    </DocumentProvider>,
  );
  return { view, lockSteps };
};

const stepTitles = (view) =>
  [...view.container.querySelectorAll('label[for^="auto-analyze-step-"] span')].map(
    (e) => e.textContent,
  );

// What a step's help popover says, opened by the button on the step's line.
const helpOf = async (view, step) => {
  const button = view.container.querySelector(
    `[role="group"][aria-label="${step}"] button[aria-label="About this step"]`,
  );
  await view.step(() => button.click());
  const text = document.querySelector('[data-radix-popper-content-wrapper]')?.textContent ?? '';
  await view.step(() => button.click());
  return text;
};

const run = async (view) => {
  await view.step(() => view.container.querySelector('[data-run]').click());
  await view.step(async () => {});
};

beforeEach(() => {
  spots = {};
  requestService.mockReset();
  requestService.mockResolvedValue({});
  runBuiltinAnalysis.mockReset();
  notifySuccess.mockReset();
  try {
    localStorage.setItem(
      'plaid_igt_auto_analyze_steps',
      JSON.stringify({ translate: true, copy: true, analyze: true, link: true }),
    );
  } catch {
    /* ignore */
  }
});

describe('Auto-analyze with morphemes off', () => {
  it('tells both built-in steps, and the notice speaks of words', async () => {
    spots = { analyze: service('seg'), 'link-vocab': builtinLink };
    runBuiltinAnalysis
      .mockResolvedValueOnce({ ok: true, copied: 0, copiedWordIds: [] })
      .mockResolvedValueOnce({ ok: true, linked: 4, unranked: 2 });
    const { view, lockSteps } = await mount({ hidden: true });
    expect(stepTitles(view)).toEqual([
      'Translate',
      'Copy unambiguous analyses',
      'Link words to lexicon entries',
    ]);
    expect(await helpOf(view, 'Link words to lexicon entries')).toContain(
      'Links words to lexicon entries.',
    );
    const copyHelp = await helpOf(view, 'Copy unambiguous analyses');
    expect(copyHelp).toContain('get it copied: links and field values.');
    expect(copyHelp).not.toContain('segmentation');
    expect(view.container.textContent).not.toContain('segmentation');
    await run(view);
    expect(lockSteps).toEqual(['Copy unambiguous analyses', 'Link words to lexicon entries']);
    expect(runBuiltinAnalysis).toHaveBeenCalledTimes(2);
    expect(runBuiltinAnalysis.mock.calls[0][1]).toMatchObject({ copy: true, morphemes: false });
    expect(runBuiltinAnalysis.mock.calls[1][1]).toMatchObject({ link: true, morphemes: false });
    // The segmenting service is never asked.
    expect(requestService).not.toHaveBeenCalled();
    expect(notifySuccess.mock.calls[0][0]).toBe(
      'Linked 4 words, did not link 2 words whose form has several entries: too many links in the project to count. Shown in violet until confirmed.',
    );
    await view.unmount();
  });

  // The translate service reads glosses for context and needs the layer named.
  it('sends a linking service no morpheme layer, and the translate service its own', async () => {
    spots = {
      translate: service('translator'),
      analyze: service('seg'),
      'link-vocab': service('linker'),
    };
    runBuiltinAnalysis.mockResolvedValueOnce({ ok: true, copied: 0, copiedWordIds: [] });
    const { view, lockSteps } = await mount({ hidden: true });
    await run(view);
    expect(lockSteps).toEqual([
      'Translate',
      'Copy unambiguous analyses',
      'Link words to lexicon entries',
    ]);
    expect(requestService.mock.calls.map((c) => c[2])).toEqual(['translator', 'linker']);
    expect(requestService.mock.calls[0][3]).toMatchObject({ morphemeTokenLayerId: 'ml' });
    const args = requestService.mock.calls[1][3];
    expect(args).toMatchObject({ wordTokenLayerId: 'wl', sentenceTokenLayerId: 'sl' });
    expect(args).not.toHaveProperty('morphemeTokenLayerId');
    await view.unmount();
  });
});

describe('Auto-analyze with morphemes on', () => {
  it('tells both built-in steps, and the notice speaks of words and morphemes', async () => {
    spots = { 'link-vocab': builtinLink };
    runBuiltinAnalysis
      .mockResolvedValueOnce({ ok: true, copied: 0, copiedWordIds: [] })
      .mockResolvedValueOnce({ ok: true, linked: 4 });
    const { view } = await mount({ hidden: false });
    expect(stepTitles(view)).toEqual([
      'Translate',
      'Copy unambiguous analyses',
      'Segment and gloss',
      'Link to lexicon entries',
    ]);
    expect(await helpOf(view, 'Copy unambiguous analyses')).toContain(
      'get it copied: segmentation, links, and field values.',
    );
    await run(view);
    expect(runBuiltinAnalysis.mock.calls[0][1]).toMatchObject({ copy: true, morphemes: true });
    expect(runBuiltinAnalysis.mock.calls[1][1]).toMatchObject({ link: true, morphemes: true });
    expect(notifySuccess.mock.calls[0][0]).toBe(
      'Linked 4 words/morphemes. Shown in violet until confirmed.',
    );
    await view.unmount();
  });

  it('asks the segmenting service, and sends both services the morpheme layer', async () => {
    spots = { analyze: service('seg'), 'link-vocab': service('linker') };
    runBuiltinAnalysis.mockResolvedValueOnce({ ok: true, copied: 0, copiedWordIds: [] });
    const { view, lockSteps } = await mount({ hidden: false });
    await run(view);
    expect(lockSteps).toEqual([
      'Copy unambiguous analyses',
      'Segment and gloss',
      'Link to lexicon entries',
    ]);
    expect(requestService.mock.calls.map((c) => c[2])).toEqual(['seg', 'linker']);
    for (const c of requestService.mock.calls) {
      expect(c[3]).toMatchObject({ morphemeTokenLayerId: 'ml' });
    }
    await view.unmount();
  });
});
