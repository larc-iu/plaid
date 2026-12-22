import { it, expect, afterEach } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  mountIsland,
} from '@/domain/test-helpers.js';

// T1 M5: Enter in a translation saves it and leaves it, and Keys and marks
// said only that Enter goes to the next cell.

let host;
let editor;
afterEach(() => {
  editor?.destroy();
  host?.remove();
});

it('says what Enter does in a sentence field', () => {
  resetIds();
  const doc = makeIgtDoc({ raw: buildRawDoc({}), client: makeFakeClient() });
  ({ host, editor } = mountIsland(doc));
  host.querySelector('.igt-help-btn').click();
  const said = host.querySelector('.igt-legend').textContent.replace(/\s+/g, ' ');
  expect(said).toContain('Enter in a sentence field to save it and leave it');
});
