import { describe, it, expect } from 'vitest';
import { importStamp, priorImportsIn } from './stamps.js';

describe('importStamp', () => {
  it('marks a document with its own id and the source id', () => {
    expect(importStamp({ Genre: 'story' }, 7, 'd1')).toEqual({
      Genre: 'story',
      importSource: 'd1:7',
    });
  });

  it('drops a done mark the source metadata carries', () => {
    expect(importStamp({ Genre: 'story', importDone: true }, 'text-1', 'd1')).toEqual({
      Genre: 'story',
      importSource: 'd1:text-1',
    });
  });

  it("replaces a source mark the source metadata carries with this import's own", () => {
    expect(importStamp({ importSource: 'elsewhere' }, 'text-1', 'd1')).toEqual({
      importSource: 'd1:text-1',
    });
  });

  it('keeps a source id with a colon in it whole', () => {
    const prior = priorImportsIn([
      { id: 'd1', name: 'S', metadata: importStamp({}, 'urn:x:1', 'd1') },
    ]);
    expect(prior.find('urn:x:1')?.id).toBe('d1');
  });
});

// N3-IMPORT-OVER-2: a document copy carries its source's metadata, stamp
// included, so the copy was taken for the file's document. Kept, it took the
// recording; replaced, it was deleted with the person's work on it.
describe('a copy of an imported document', () => {
  const original = {
    id: 'orig',
    name: 'story',
    metadata: importStamp({}, 'story.eaf', 'orig'),
  };
  // Core's copy carries the metadata over as it is.
  const copy = { id: 'copy', name: 'story (copy)', metadata: { ...original.metadata } };

  it('is never taken for the document the file made', () => {
    const prior = priorImportsIn([original, copy]);
    expect(prior.find('story.eaf')?.id).toBe('orig');
  });

  it('is not found at all once the original is gone', () => {
    const prior = priorImportsIn([copy]);
    expect(prior.find('story.eaf')).toBeNull();
  });
});
