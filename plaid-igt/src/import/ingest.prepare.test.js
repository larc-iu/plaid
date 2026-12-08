// The sending code hands a recording to finishDocument made playable when
// the plan says so (`prepare`, CLDF's recordings), and as it is otherwise.
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../../../plaid-client-js/src/testing.js';

vi.mock('./project.js', async (original) => ({
  ...(await original()),
  finishDocument: vi.fn(async () => true),
}));

const { finishDocument } = await import('./project.js');
const { ingestStructure } = await import('./ingest.js');

describe('ingestStructure', () => {
  it('passes `prepare` on to finishDocument for each recording', async () => {
    const client = fakeClient();
    const file = new File([new Uint8Array([1])], 'a.wav');
    await ingestStructure(
      client,
      {
        project: { id: 'p', name: 'P', textLayers: [] },
        documents: [
          { id: 'a', name: 'a', textLayers: [] },
          { id: 'b', name: 'b', textLayers: [] },
        ],
        media: [
          { documentId: 'a', name: 'a', file, prepare: true },
          { documentId: 'b', name: 'b', file },
        ],
      },
      { operation: { label: 'Import CLDF dataset', kind: 'import', ref: 'format:cldf' } },
    );
    expect(finishDocument.mock.calls.map(([args]) => [args.documentId, args.prepare])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });
});
