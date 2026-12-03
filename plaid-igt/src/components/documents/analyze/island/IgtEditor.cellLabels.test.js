import { describe, it, expect, afterEach, vi } from 'vitest';
import { IgtEditor } from './IgtEditor.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc } from '@/domain/test-helpers.js';
import { __test as i18nTest } from '@ui/lib/i18n.js';

// A word's field cell is named for the field and the word in the interface's
// language, as a sentence's and a morpheme's cells are.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;
afterEach(async () => {
  editor?.destroy();
  host?.remove();
  await i18nTest.switchLanguage('en');
});

function mount() {
  const raw = buildRawDoc({
    body: 'the cat',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
    ],
    sentences: [{ id: 's-1', begin: 0, end: 7 }],
  });
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({ raw, client });
  host = document.createElement('div');
  document.body.appendChild(host);
  editor = new IgtEditor(host, doc, {});
}

describe('the names of a word’s cells', () => {
  it('name a word field’s cell in English', () => {
    mount();
    expect(host.querySelector('input[aria-label="POS for cat"]')).not.toBe(null);
  });

  it('name a word field’s cell in French', async () => {
    await i18nTest.switchLanguage('fr', { '{field} for {word}': '{field} de {word}' });
    mount();
    expect(host.querySelector('input[aria-label="POS de cat"]')).not.toBe(null);
  });
});
