import { beforeEach, describe, expect, it, vi } from 'vitest';
import { anyDocumentHoldsUnsaved } from '@ui/hooks/useSavingGuard.js';
import { fakeUserData } from '@/test/fakeUserData.js';
import { notifyError } from '@ui/lib/notify.js';
import { savedSearchesFor } from './savedSearches.js';

vi.mock('@ui/lib/notify.js', async (orig) => ({ ...(await orig()), notifyError: vi.fn() }));

const NEG = { name: 'Negatives', pattern: 'm[gloss="NEG"]' };
const ROWS = [{ text: 'ka', match: 'contains', in: 'words' }];
const refusal = (status) => Object.assign(new Error('no'), { status });
const landed = (saved) => vi.waitFor(() => expect(saved.isSaving).toBe(false));
const names = (saved) => saved.list.map((s) => s.name);
// The same store opened in another tab: a client of its own.
const setUp = () => {
  const { client, held, fail } = fakeUserData();
  const tab = (user = 'ann', project = 'p1') => savedSearchesFor({ ...client }, user, project);
  return { client, held, fail, tab };
};

beforeEach(() => vi.clearAllMocks());

describe('saved searches', () => {
  it('are one value each, under the project and an id of their own', async () => {
    const { held, tab } = setUp();
    const saved = tab();
    saved.save(NEG);
    saved.save({ name: 'ka', pattern: 'w[form=/ka/i]', rows: ROWS });
    // On the list before the server has them.
    expect(names(saved)).toEqual(['ka', 'Negatives']);
    expect(held.size).toBe(0);
    await landed(saved);
    const [ka, neg] = saved.list;
    expect(held.get(`ann igt:search:p1:${neg.id}`)).toEqual({
      ...NEG,
      savedBy: 'ann',
      savedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
    expect(held.get(`ann igt:search:p1:${ka.id}`).rows).toEqual(ROWS);
    const again = tab();
    await again.load();
    expect(again.list).toEqual(saved.list);
  });

  it('are nobody else’s and no other project’s', async () => {
    const { client, tab } = setUp();
    const saved = savedSearchesFor(client, 'ann', 'p1');
    saved.save(NEG);
    await landed(saved);
    for (const other of [tab('bob'), tab('ann', 'p2')]) {
      await other.load();
      expect(other.list).toEqual([]);
    }
    expect(savedSearchesFor(client, 'ann', 'p1')).toBe(saved);
  });

  it('keep their id under a new name, and go when deleted', async () => {
    const { held, tab } = setUp();
    const saved = tab();
    saved.save(NEG);
    const { id } = saved.list[0];
    // Renamed before the first write had its turn, and after.
    saved.rename(id, 'A');
    await landed(saved);
    saved.rename(id, 'B');
    expect(names(saved)).toEqual(['B']);
    await landed(saved);
    expect(held.get(`ann igt:search:p1:${id}`)).toMatchObject({ name: 'B', pattern: NEG.pattern });
    saved.remove(id);
    expect(saved.list).toEqual([]);
    await landed(saved);
    expect(held.size).toBe(0);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('stay on the list as not saved when refused, until tried again', async () => {
    const { held, fail, tab } = setUp();
    const saved = tab();
    fail.next = refusal(400);
    saved.save(NEG);
    await landed(saved);
    const { id } = saved.list[0];
    expect(saved.problemOf(id)).toBeTruthy();
    expect(saved.holdsUnsaved).toBe(true);
    expect(notifyError).toHaveBeenCalledWith(expect.any(String), '“Negatives” is not saved');
    // Reading the list again does not lose it.
    await saved.load();
    expect(names(saved)).toEqual(['Negatives']);
    saved.retry();
    await landed(saved);
    expect(saved.problemOf(id)).toBeNull();
    expect(held.size).toBe(1);
  });

  it('take the name given in another tab when both rename one', async () => {
    const { held, tab } = setUp();
    const [here, there] = [tab(), tab()];
    here.save(NEG);
    await landed(here);
    const { id } = here.list[0];
    await there.load();
    there.rename(id, 'Theirs');
    await landed(there);
    here.rename(id, 'Mine');
    await landed(here);
    expect(names(here)).toEqual(['Theirs']);
    expect(held.get(`ann igt:search:p1:${id}`).name).toBe('Theirs');
    expect(notifyError).toHaveBeenCalledWith(
      'This search was changed or deleted in another tab or browser.',
    );
    // The next name is made from what this tab now shows.
    here.rename(id, 'Mine');
    await landed(here);
    expect(held.get(`ann igt:search:p1:${id}`).name).toBe('Mine');
  });

  it('do not bring back one deleted in another tab by renaming it', async () => {
    const { held, tab } = setUp();
    const [here, there] = [tab(), tab()];
    here.save(NEG);
    await landed(here);
    await there.load();
    there.remove(there.list[0].id);
    await landed(there);
    here.rename(here.list[0].id, 'Mine');
    await landed(here);
    expect(here.list).toEqual([]);
    expect(held.size).toBe(0);
  });

  it('are back on the list when the deletion is refused', async () => {
    const { fail, tab } = setUp();
    const saved = tab();
    saved.save(NEG);
    await landed(saved);
    fail.next = refusal(403);
    saved.remove(saved.list[0].id);
    // One saved meanwhile is not lost with the list read again.
    saved.save({ name: 'ka', pattern: 'w[]' });
    await landed(saved);
    expect(names(saved)).toEqual(['ka', 'Negatives']);
    expect(notifyError).toHaveBeenCalledTimes(1);
  });

  it('stay deleted when a rename refused before it reads the list again', async () => {
    const { held, tab } = setUp();
    const [here, there] = [tab(), tab()];
    here.save(NEG);
    here.save({ name: 'ka', pattern: 'w[]' });
    await landed(here);
    await there.load();
    const [ka, neg] = there.list;
    here.rename(neg.id, 'Theirs');
    await landed(here);
    there.rename(neg.id, 'Mine');
    there.remove(ka.id);
    await landed(there);
    expect(names(there)).toEqual(['Theirs']);
    expect(held.size).toBe(1);
  });

  it('asks before the page closes while one is refused, whatever the page shows', async () => {
    const { fail, tab } = setUp();
    const saved = tab();
    fail.always = refusal(400);
    saved.save(NEG);
    await landed(saved);
    expect(anyDocumentHoldsUnsaved()).toBe(true);
    fail.always = null;
    saved.retry();
    await landed(saved);
    expect(anyDocumentHoldsUnsaved()).toBe(false);
  });

  it('keeps one whose deletion was refused, also when the list cannot be read', async () => {
    const { client } = fakeUserData();
    const saved = savedSearchesFor(client, 'ann', 'p1');
    saved.save(NEG);
    await landed(saved);
    for (const name of ['delete', 'list', 'get'])
      client.userData[name] = async () => {
        throw refusal(400);
      };
    saved.remove(saved.list[0].id);
    expect(names(saved)).toEqual([]);
    await vi.waitFor(() => expect(names(saved)).toEqual([NEG.name]));
    expect(notifyError).toHaveBeenLastCalledWith(expect.anything(), '“Negatives” is not deleted');
  });
});
