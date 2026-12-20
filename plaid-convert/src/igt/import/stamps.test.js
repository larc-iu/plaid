import { describe, it, expect } from 'vitest';
import { importStamp, stampedSource } from './stamps.js';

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
    const doc = { id: 'd1', name: 'S', metadata: importStamp({}, 'urn:x:1', 'd1') };
    expect(stampedSource(doc)).toBe('urn:x:1');
  });
});

// A document copy carries its source's metadata, stamp included: its mark
// names another document, so it is no document an import made.
describe('a copy of an imported document', () => {
  const original = {
    id: 'orig',
    name: 'story',
    metadata: importStamp({}, 'story.eaf', 'orig'),
  };
  const copy = { id: 'copy', name: 'story (copy)', metadata: { ...original.metadata } };

  it('has no source of its own, the original has', () => {
    expect(stampedSource(original)).toBe('story.eaf');
    expect(stampedSource(copy)).toBeNull();
  });
});
