import { describe, it, expect, vi, beforeAll } from 'vitest';
import { builtinHash } from '../test/builtinHash.js';

// A study reads the audit log and the provenance. Auto-analyze's built-in
// step used to write under no kind and stamp only a rule's name, so their
// output could not be told from an edit in the log, nor matched to the code
// that wrote it. Each run is now a service run naming the rule
// (`builtin:<name>`), and what it writes names the rule and its version, as a
// bundled service's writes do.

vi.mock('./analysisMemory.js', async (importOriginal) => ({
  ...(await importOriginal()),
  computeAnalysisCopyProposals: () => [{ wordTokenId: 'w-1', analysis: {} }],
}));

const { runBuiltinAnalysis } = await import('./autoPass.js');

// The rules' source texts are a module loaded on first use. Loaded here,
// outside any test's timeout: in a busy full run its first transform can take
// longer than one.
beforeAll(() => import('./builtinSourceTexts.js'), 60000);

const makeDoc = () => {
  const client = {
    query: vi.fn(async () => ({ results: [] })),
    documents: { get: vi.fn() },
  };
  return {
    id: 'd1',
    projectId: 'p1',
    sentences: [
      {
        tokens: [
          { content: 'aq', annotations: {}, morphemes: [{ annotations: {}, metadata: {} }] },
        ],
      },
    ],
    layerInfo: {
      primaryTokenLayer: { id: 'word-layer', config: {} },
      morphemeTokenLayer: { id: 'morpheme-layer' },
    },
    vocabularies: { v1: { id: 'v1', items: [] } },
    client,
    bulkApplyAnalyses: vi.fn(async () => 1),
  };
};

describe('runBuiltinAnalysis in the audit log and the provenance', () => {
  it('copies as a service run naming the rule, stamped with the rule and its version', async () => {
    const doc = makeDoc();
    const res = await runBuiltinAnalysis(doc, {});
    expect(res.copied).toBe(1);
    // The words it wrote, for the model step to leave (REV-SVC-3).
    expect(res.copiedWordIds).toEqual(['w-1']);
    const [, source, opts] = doc.bulkApplyAnalyses.mock.calls[0];
    expect(source).toBe('rule:analysis-precedent');
    expect(opts).toEqual({
      detail: {
        model: 'builtin:analysis-copy',
        version: `0.0.0+${builtinHash('analysis-copy')}`,
      },
      kind: 'service-run',
      ref: 'builtin:analysis-copy',
    });
  });
});
