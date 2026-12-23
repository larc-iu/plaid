import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText } from '@ui/test/renderComponent.jsx';
import { CommentStore } from '@ui/domain/CommentStore.js';
import { EntryComments } from './EntryComments.jsx';
import { VocabularyCommentsTab } from './VocabularyCommentsTab.jsx';

const wait = () => new Promise((r) => setTimeout(r, 0));
const down = () => Object.assign(new Error('HTTP 500 at http://x/y'), { status: 500 });

const storeOf = (comments) =>
  new CommentStore({
    client: {
      comments,
      users: { get: async (id) => ({ id }) },
      server: { limits: async () => ({}) },
    },
    vocabId: 'v1',
    currentUserId: 'u',
  });

describe("an entry's comments", () => {
  // permissions-r4#3
  it('says when they could not be read, and reads them again on Retry', async () => {
    let fail = true;
    const store = storeOf({
      listInVocab: async () => {
        if (fail) throw down();
        return [];
      },
    });
    await store.load();
    expect(store.isLoaded).toBe(false);
    const view = await renderComponent(<EntryComments store={store} itemId="e" />);
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert.textContent).not.toContain('http://');
    fail = false;
    await view.step(async () => {
      byText(view.container, 'button', 'Retry').click();
      await wait();
    });
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(view.container.textContent).toContain('No comments');
    await view.unmount();
  });

  // permissions-r4#4
  it("does not show a refusal of another entry's comment", async () => {
    const store = storeOf({});
    store._loaded = true;
    store._error = 'Failed to post comment: refused';
    const view = await renderComponent(<EntryComments store={store} itemId="e" />);
    expect(view.container.textContent).not.toContain('Failed to post comment');
    await view.unmount();
  });
});

describe("the vocabulary's Comments tab", () => {
  // r5#2
  it('calls no thread outdated when the entries cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = {
      vocabLayers: {
        get: async () => {
          throw down();
        },
      },
    };
    const view = await renderComponent(
      <MemoryRouter>
        <VocabularyCommentsTab vocabularyId="v1" client={client} store={storeOf({})} />
      </MemoryRouter>,
    );
    await view.step(wait);
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert.textContent).toContain('Failed to load the entries');
    expect(alert.textContent).not.toContain('http://');
    expect(view.container.textContent).not.toContain('Outdated');
    await view.unmount();
    vi.restoreAllMocks();
  });
});
