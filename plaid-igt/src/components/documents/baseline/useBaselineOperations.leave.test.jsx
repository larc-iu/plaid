import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { fakeDocument, mountDocumentHook } from '../../../test/mountDocumentHook.jsx';
import { useBaselineOperations } from './useBaselineOperations.js';

const notes = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/utils/feedback', async (importOriginal) => ({
  ...(await importOriginal()),
  notifyError: notes.error,
  notifySuccess: notes.success,
}));

const typed = (value, caret) => ({
  target: { value, selectionStart: caret, selectionEnd: caret },
});
const asks = () => document.body.querySelector('[role="alertdialog"]') !== null;

beforeEach(() => {
  notes.error.mockClear();
  notes.success.mockClear();
});
afterEach(() => {
  document.body.innerHTML = '';
});

// "dog " deleted from the box, and Save pressed. The tab is a child of the
// page, so leaving it leaves the page's confirm dialog standing, as in the app.
const deleting = async (reload) => {
  const doc = fakeDocument({
    body: 'The dog ran.',
    reload: vi.fn(reload),
    layerInfo: {
      primaryTextLayer: { id: 'tl-1', text: { id: 't-1', digest: 'd0' } },
      primaryTokenLayer: { id: 'w', tokens: [{ id: 'w2', begin: 4, end: 7 }] },
    },
  });
  let api = null;
  let there = true;
  function Tab() {
    api = useBaselineOperations();
    return null;
  }
  const page = await mountDocumentHook(() => null, { doc, render: () => (there ? <Tab /> : null) });
  const h = {
    get api() {
      return api;
    },
    async leave() {
      there = false;
      await page.setInputs({});
    },
    unmount: page.unmount,
  };
  await act(async () => h.api.handleEdit());
  await act(async () =>
    h.api.editLogHandlers.onKeyDown({ target: { selectionStart: 4, selectionEnd: 8 } }),
  );
  await act(async () => h.api.handleTextChange(typed('The ran.', 4)));
  await act(async () => {
    h.api.handleSave();
  });
  return { doc, h };
};
const settle = () => act(async () => new Promise((r) => setTimeout(r, 10)));

// igt-baseline-text-r2#2: the tab was left with Leave, which says the text
// typed is lost, while Save was still reading the document.
describe('leaving the Baseline tab while a save reads or asks', () => {
  it('saves nothing and asks nothing', async () => {
    let release = null;
    const { doc, h } = await deleting(() => new Promise((r) => (release = r)));
    await h.leave();
    release();
    await settle();
    expect(asks()).toBe(false);
    expect(doc.editBaselineText).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('says nothing of a read that failed', async () => {
    let fail = null;
    const { doc, h } = await deleting(() => new Promise((_, r) => (fail = r)));
    await h.leave();
    fail(new Error('offline'));
    await settle();
    expect(notes.error).not.toHaveBeenCalled();
    expect(doc.editBaselineText).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('takes the question down with the tab', async () => {
    const { doc, h } = await deleting(async () => {});
    expect(asks()).toBe(true);
    await h.leave();
    await settle();
    expect(asks()).toBe(false);
    expect(doc.editBaselineText).not.toHaveBeenCalled();
    await h.unmount();
  });
});

// igt-baseline-text-r1#2: "Save it again on the Baseline tab" did nothing.
describe('a save with nothing typed', () => {
  const unchanged = async (sentenceTokens, over = {}) => {
    const doc = fakeDocument({
      body: 'one\ntwo',
      makeSentences: vi.fn(async () => true),
      layerInfo: {
        primaryTextLayer: { id: 'tl-1', text: { id: 't-1', digest: 'd0' } },
        sentenceTokenLayer: { id: 'sentL', tokens: sentenceTokens },
      },
      ...over,
    });
    const h = await mountDocumentHook(useBaselineOperations, { doc });
    await act(async () => h.api.handleEdit());
    await act(async () => h.api.handleSave());
    return { doc, h };
  };

  it('makes the sentences of a text that has none, and closes the box', async () => {
    const { doc, h } = await unchanged([]);
    expect(doc.makeSentences).toHaveBeenCalledTimes(1);
    expect(notes.success).toHaveBeenCalledWith('Baseline text saved');
    expect(h.api.isEditing).toBe(false);
    expect(h.api.saving).toBe(false);
    await h.unmount();
  });

  it('keeps what is typed while they are being made, with the box open', async () => {
    let made = null;
    const doc = fakeDocument({
      body: 'one',
      makeSentences: vi.fn(() => new Promise((r) => (made = r))),
      layerInfo: {
        primaryTextLayer: { id: 'tl-1', text: { id: 't-1', digest: 'd0' } },
        sentenceTokenLayer: { id: 'sentL', tokens: [] },
      },
    });
    const h = await mountDocumentHook(useBaselineOperations, { doc });
    await act(async () => h.api.handleEdit());
    await act(async () => {
      h.api.handleSave();
    });
    await act(async () =>
      h.api.editLogHandlers.onKeyDown({ target: { selectionStart: 3, selectionEnd: 3 } }),
    );
    await act(async () => h.api.handleTextChange(typed('one two', 7)));
    await act(async () => made(true));
    expect(h.api.isEditing).toBe(true);
    expect(h.api.editedText).toBe('one two');
    expect(h.api.saving).toBe(false);
    await h.unmount();
  });

  it('leaves the box open when they were refused', async () => {
    const { h } = await unchanged([], { makeSentences: vi.fn(async () => false) });
    expect(notes.success).not.toHaveBeenCalled();
    expect(h.api.isEditing).toBe(true);
    expect(h.api.saving).toBe(false);
    await h.unmount();
  });

  it('writes nothing for a text that has them, or for no text', async () => {
    const some = await unchanged([{ id: 's1', begin: 0, end: 7 }]);
    expect(some.doc.makeSentences).not.toHaveBeenCalled();
    expect(some.h.api.isEditing).toBe(false);
    await some.h.unmount();
    const none = await unchanged([], { body: '' });
    expect(none.doc.makeSentences).not.toHaveBeenCalled();
    await none.h.unmount();
  });
});
