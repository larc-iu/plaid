// The version a tokenizer service is told to expect is the server's, moved on
// by this page's own writes, not the page's count of its redraws
// (igt-baseline-text-r4#2: every run after an edit was refused as changed).
import { beforeEach, expect, it } from 'vitest';
import { buildRawDoc, makeIgtDoc, resetIds } from './test-helpers.js';
import { segmentServer } from '../test/segmentServer.js';

beforeEach(() => resetIds());

it("storedVersion is the server's version of the document, own writes included", async () => {
  const server = segmentServer(buildRawDoc({ body: 'one two', morphemes: [] }));
  const doc = makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
  await doc.reload();
  expect(doc.storedVersion).toBe(server.version);
  const before = server.version;
  await doc.deleteToken('w-1');
  await doc.deleteToken('w-2');
  await doc.whenSaved();
  expect(server.version).toBeGreaterThan(before);
  expect(doc.storedVersion).toBe(server.version);
  expect(doc.version).not.toBe(server.version);
});
