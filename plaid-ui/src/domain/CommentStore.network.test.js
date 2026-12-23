import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommentStore, isPending } from './CommentStore.js';
import { newId } from './pendingIds.js';

// A comment post whose answer was lost (V5, H5-1): posted again it was stored
// twice. A post names the id of the comment it makes, and the client sends a
// write whose answer was lost again under the same key, so it lands once.
// When even that gives up, the store posts it again under the same id once the
// server can be reached, while a screen shows it, and a post that had landed is
// answered 409 `id-taken` and kept. Posting the same words again names the same
// id too. And a Comments tab opened after comments were made elsewhere (H7-4).

const ME = 'me@example.com';
let seq = 0;
const row = (over = {}) => ({
  id: `c${++seq}`,
  projectId: 'p1',
  documentId: 'd1',
  entityType: 'token',
  entityId: 't1',
  authorId: ME,
  body: 'text',
  createdAt: `2026-09-29T00:00:${String(seq).padStart(2, '0')}.000Z`,
  edited: false,
  ...over,
});

// A server whose `create` stores the comment under the id it names, refuses
// an id used before with 409 `id-taken`, and loses the answer when told to.
const fakeClient = () => {
  const state = { rows: [], loseNext: null };
  return {
    state,
    comments: {
      list: vi.fn(async (_p, f = {}) =>
        state.rows.filter(
          (r) =>
            (!f.documentId || r.documentId === f.documentId) &&
            (!f.entityType || r.entityType === f.entityType) &&
            (!f.entityId || r.entityId === f.entityId),
        ),
      ),
      get: vi.fn(async (id) => state.rows.find((r) => r.id === id)),
      create: vi.fn(async (entityType, entityId, body, { id } = {}) => {
        if (state.rows.some((r) => r.id === id)) {
          throw Object.assign(new Error('HTTP 409 id-taken'), {
            status: 409,
            method: 'POST',
            responseData: { error: 'id-taken', 'id-taken': true, id },
          });
        }
        const lose = state.loseNext;
        state.loseNext = null;
        if (lose?.stored !== false) {
          state.rows.push(row({ id, entityType, entityId, body }));
        }
        if (lose) throw lose.error();
        return state.rows.at(-1);
      }),
    },
    users: { get: vi.fn(async (id) => ({ id, displayName: id })) },
    messages: { listen: vi.fn(() => ({ readyState: 1, close: () => {} })) },
  };
};

const lost = (status) => () =>
  Object.assign(new Error(status ? `HTTP ${status} Unable to read error response` : 'timed out'), {
    status,
    method: 'POST',
    url: 'http://x/api/v1/comments',
  });

const open = (client) => {
  const store = new CommentStore({ client, projectId: 'p1', documentId: 'd1', currentUserId: ME });
  const errors = [];
  store.onError = (msg, err) => errors.push(err);
  return { store, errors };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a post whose answer was lost', () => {
  for (const status of [0, 502]) {
    it(`(status ${status}) posted again names the same id, and the one stored is kept`, async () => {
      const client = fakeClient();
      const { store, errors } = open(client);
      await store.load();
      client.state.loseNext = { error: lost(status) };
      // No screen shows the store, so it does not wait to post it again.
      expect(await store.post('token', 't1', 'Is this right?')).toBe(null);
      expect(errors).toHaveLength(1);
      const posted = await store.post('token', 't1', 'Is this right?');
      expect(posted?.body).toBe('Is this right?');
      const ids = client.comments.create.mock.calls.map((c) => c[3].id);
      expect(ids[0]).toBe(ids[1]);
      expect(store.threadFor('t1').map((c) => c.body)).toEqual(['Is this right?']);
      expect(client.state.rows).toHaveLength(1);
    });
  }

  // REV-idempotency F5, REV2 G5: taken off the screen as failed while the
  // server had it. R2-DEBT-APPS-14: a post the server never got was dropped
  // once the thread read lacked it, the one write that gave up. It stays as
  // sending and goes again under its id until it is answered.
  for (const stored of [true, false]) {
    it(`stays as sending through the outage and is posted again under its id (${stored ? 'it had landed' : 'it had not'})`, async () => {
      vi.useFakeTimers();
      const client = fakeClient();
      const { store, errors } = open(client);
      store.subscribe(() => {});
      await store.load();
      client.state.loseNext = { error: lost(502), stored };
      const create = client.comments.create;
      let down = 2;
      client.comments.create = vi.fn(async (...args) => {
        if (create.mock.calls.length && down > 0) {
          down -= 1;
          throw lost(0)();
        }
        return create(...args);
      });
      const posting = store.post('token', 't1', 'Is this a loan word?');
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.threadFor('t1').map((c) => [c.body, isPending(c)])).toEqual([
        ['Is this a loan word?', true],
      ]);
      await vi.advanceTimersByTimeAsync(20000);
      const posted = await posting;
      expect(posted?.body).toBe('Is this a loan word?');
      expect(errors).toEqual([]);
      expect(store.threadFor('t1').map((c) => [c.body, isPending(c)])).toEqual([
        ['Is this a loan word?', false],
      ]);
      expect(client.state.rows).toHaveLength(1);
      const ids = new Set(client.comments.create.mock.calls.map((c) => c[3].id));
      expect(ids.size).toBe(1);
      expect(client.comments.create.mock.calls.length).toBe(4);
    });
  }

  it('is read at once when the browser says it is back online', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    const { store } = open(client);
    store.subscribe(() => {});
    await store.load();
    client.state.loseNext = { error: lost(0) };
    const posting = store.post('token', 't1', 'Back');
    await vi.advanceTimersByTimeAsync(100);
    expect(client.comments.create).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect((await posting)?.body).toBe('Back');
  });

  // REV2 G8: a live event re-reads the thread while a post is still unknown.
  it('shows a pending post once when the thread is read meanwhile', async () => {
    const client = fakeClient();
    const { store } = open(client);
    await store.load();
    client.state.rows.push(row({ id: newId(), body: 'mine' }));
    store._insert({ ...client.state.rows[0] });
    store._replaceThread('t1', client.state.rows);
    expect(store.threadFor('t1').map((c) => c.body)).toEqual(['mine']);
  });

  it('posted again after it was not stored, it is stored once', async () => {
    const client = fakeClient();
    const { store } = open(client);
    await store.load();
    client.state.loseNext = { error: lost(0), stored: false };
    expect(await store.post('token', 't1', 'Late')).toBe(null);
    expect(store.threadFor('t1')).toEqual([]);
    expect((await store.post('token', 't1', 'Late'))?.body).toBe('Late');
    expect(client.state.rows).toHaveLength(1);
  });

  it('other words are another comment, under another id', async () => {
    const client = fakeClient();
    const { store } = open(client);
    await store.load();
    client.state.loseNext = { error: lost(0), stored: false };
    await store.post('token', 't1', 'One');
    await store.post('token', 't1', 'Two');
    const ids = client.comments.create.mock.calls.map((c) => c[3].id);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('is not posted again after a refusal, whose outcome is known', async () => {
    const client = fakeClient();
    const { store } = open(client);
    store.subscribe(() => {});
    await store.load();
    client.state.loseNext = {
      stored: false,
      error: () => Object.assign(new Error('HTTP 400 bad'), { status: 400, method: 'POST' }),
    };
    expect(await store.post('token', 't1', 'x')).toBe(null);
    expect(client.comments.create).toHaveBeenCalledTimes(1);
  });
});

// A3-3: an edit or a delete whose answer was lost was rolled back and
// toasted after the client's own resends, though it may have landed. They go
// again until answered, as a post does, and in the order they were made.
describe('an edit or a delete whose answer was lost', () => {
  const withComment = async () => {
    const client = fakeClient();
    client.state.rows.push(row({ id: 'c1', body: 'before' }));
    client.comments.update = vi.fn(async (id, body) => {
      const r = client.state.rows.find((x) => x.id === id);
      if (!r) throw Object.assign(new Error('HTTP 404'), { status: 404 });
      Object.assign(r, { body, edited: true });
      return { ...r };
    });
    client.comments.delete = vi.fn(async (id) => {
      const i = client.state.rows.findIndex((x) => x.id === id);
      // An admin's answer is 404. A writer's is this one.
      if (i < 0) {
        throw Object.assign(new Error('HTTP 403'), {
          status: 403,
          method: 'DELETE',
          responseData: { unresolved: true },
        });
      }
      client.state.rows.splice(i, 1);
    });
    const { store, errors } = open(client);
    store.subscribe(() => {});
    await store.load();
    return { client, store, errors };
  };
  // The first send lands and its answer is lost.
  const loseFirstAnswer = (fn) => {
    let first = true;
    return vi.fn(async (...args) => {
      const answer = await fn(...args);
      if (!first) return answer;
      first = false;
      throw lost(0)();
    });
  };

  it('an edit is sent again, and not rolled back', async () => {
    vi.useFakeTimers();
    const { client, store, errors } = await withComment();
    client.comments.update = loseFirstAnswer(client.comments.update);
    const editing = store.edit('c1', 'after');
    await vi.advanceTimersByTimeAsync(100);
    expect(store.threadFor('t1')[0].body).toBe('after');
    expect(store.isSaving).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await editing).toBe(true);
    expect(client.comments.update).toHaveBeenCalledTimes(2);
    expect(store.threadFor('t1')[0].body).toBe('after');
    expect(errors).toEqual([]);
    expect(store.isSaving).toBe(false);
  });

  it('a delete is sent again, and an answer that it is gone is the delete landed', async () => {
    vi.useFakeTimers();
    const { client, store, errors } = await withComment();
    client.comments.delete = loseFirstAnswer(client.comments.delete);
    const removing = store.remove('c1');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await removing).toBe(true);
    expect(client.comments.delete).toHaveBeenCalledTimes(2);
    expect(store.threadFor('t1')).toEqual([]);
    expect(client.state.rows).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a comment someone else deleted is deleted without an error', async () => {
    const { client, store, errors } = await withComment();
    client.state.rows = [];
    expect(await store.remove('c1')).toBe(true);
    expect(store.threadFor('t1')).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a write waits for the one before it', async () => {
    const { client, store } = await withComment();
    let release;
    const update = client.comments.update;
    client.comments.update = vi.fn(async (...args) => {
      await new Promise((r) => (release = r));
      return update(...args);
    });
    const editing = store.edit('c1', 'after');
    const removing = store.remove('c1');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(client.comments.delete).not.toHaveBeenCalled();
    release();
    expect(await editing).toBe(true);
    expect(await removing).toBe(true);
    expect(client.comments.delete).toHaveBeenCalledTimes(1);
  });
});

describe('opening the live stream', () => {
  it('reads again, once shown, the comments whose first read failed', async () => {
    const client = fakeClient();
    client.state.rows.push(row({ id: 'c1' }));
    const { list } = client.comments;
    client.comments.list = vi.fn().mockRejectedValueOnce(new Error('HTTP 500'));
    client.messages = { listen: () => ({ readyState: 1, close: () => {} }) };
    const { store } = open(client);
    await store.load();
    expect(store.loadError).not.toBe(null);
    client.comments.list.mockImplementation(list);
    const release = store.watchLive();
    await vi.waitFor(() => expect(store.count).toBe(1));
    expect(store.loadError).toBe(null);
    release();
  });

  it('reads in what was said while no stream was open', async () => {
    const client = fakeClient();
    const { store } = open(client);
    await store.load();
    client.state.rows.push(row({ authorId: 'them@example.com', body: 'LIVECHECK1' }));
    const release = store.watchLive();
    await vi.waitFor(() => expect(store.count).toBe(1));
    release();
  });
});
