// The Search tab's saved searches, over a store in memory. What a search finds
// is stood in for here.

import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';
import { notifyError } from '@ui/lib/notify.js';
import { fakeUserData } from '@/test/fakeUserData.js';
import { SearchPatternError } from '@/search/index.js';
import { ProjectSearch } from './ProjectSearch.jsx';
import { runPattern } from './patternRunner.js';

vi.mock('@ui/lib/notify.js', async (orig) => ({ ...(await orig()), notifyError: vi.fn() }));
vi.mock('../../../../../plaid-convert/src/igt/domain/layerInfo.js', () => ({
  getIgtLayerInfo: () => ({ primaryTokenLayer: { id: 'words' }, spanLayers: {} }),
}));
vi.mock('./patternRunner.js', () => ({
  runPattern: vi.fn(),
  downloadPattern: vi.fn(),
  TooManyHitsError: class extends Error {},
}));

const seen = {};
const Watch = () => {
  const { search } = useLocation();
  useEffect(() => {
    seen.url = Object.fromEntries(new URLSearchParams(search));
  });
  return null;
};
const mount = async (client, at = '/?tab=search') => {
  const view = await renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <Watch />
      <ConfirmProvider>
        <ProjectSearch project={{ id: 'p1' }} projectId="p1" client={client} userId="ann" />
      </ConfirmProvider>
    </MemoryRouter>,
  );
  await settle(view);
  return view;
};
const settle = (view) => view.step(() => new Promise((r) => setTimeout(r, 20)));
const one = (selector, name) =>
  [...document.querySelectorAll(selector)].find(
    (e) => name.test(e.textContent) || name.test(e.getAttribute('aria-label') ?? ''),
  );
const press = async (view, name, over) => {
  await view.step(() =>
    one('button, a', name).dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, ...over }),
    ),
  );
  await settle(view);
};
const type = (view, element, text) =>
  view.step(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(
      element,
      text,
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
const field = () => document.querySelector('input[placeholder="Search this project…"]');
const box = () => document.querySelector('#search-pattern');
const nameField = () => document.querySelector('input[aria-label="Search name"]');
const rows = () =>
  [...document.querySelectorAll('[data-saved-search]')].map((r) => r.querySelector('a, input'));
const saveAs = async (view, name) => {
  await press(view, /^Save search$/);
  await type(view, nameField(), name);
  await press(view, /^Save$/);
};
const stored = (held) => [...held.values()];
const holding = (...searches) =>
  new Map(
    searches.map((s, i) => [
      `ann igt:search:p1:01900000-0000-7000-8000-00000000000${i}`,
      { savedBy: 'ann', savedAt: '2026-12-22T00:00:00Z', ...s },
    ]),
  );
const KA = {
  name: 'Forms with ka',
  pattern: 'w[form=/ka/i]',
  rows: [{ text: 'ka', match: 'contains', in: 'words' }],
};
const FIRST = { name: 'First words', pattern: 's{ ^ w[] }' };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  runPattern.mockImplementation(async (_c, _p, _l, pattern) => ({
    mode: 'count',
    pattern,
    totalHits: 1,
    totalSentences: 1,
    totalDocs: 1,
  }));
});

describe('saving a search', () => {
  it('is offered once one has run, and names it in place of the button', async () => {
    const { client, held } = fakeUserData();
    const view = await mount(client);
    expect(one('button', /^Save search$/)).toBeUndefined();
    expect(one('button', /^Saved searches$/)).toBeUndefined();
    await type(view, field(), 'ka');
    await press(view, /^Search$/);
    await press(view, /^Save search$/);
    expect(document.activeElement).toBe(nameField());
    expect(one('button', /^Save$/).disabled).toBe(true);
    await type(view, nameField(), ' Forms with ka ');
    await press(view, /^Save$/);
    expect(view.container.textContent).toContain('Saved as “Forms with ka”');
    expect(document.activeElement.textContent).toBe('Saved as “Forms with ka”');
    expect(stored(held)).toEqual([{ ...KA, savedBy: 'ann', savedAt: expect.any(String) }]);
    // Its frequencies are another search.
    await press(view, /^Frequencies$/);
    expect(one('button', /^Save search$/)).toBeDefined();
    await view.unmount();
  });

  it('saves the search on screen, whatever the box says by then', async () => {
    const { client, held } = fakeUserData();
    const view = await mount(client, '/?q=w%5B%5D');
    await type(view, box(), 'm[');
    await saveAs(view, 'Words');
    expect(stored(held)[0]).toMatchObject({ name: 'Words', pattern: 'w[]' });
    expect(stored(held)[0]).not.toHaveProperty('rows');
    expect(box().value).toBe('m[');
    await view.unmount();
  });

  it('shows before the server answers, and Esc gives it up', async () => {
    const { client } = fakeUserData();
    client.userData.put = () => new Promise(() => {});
    const view = await mount(client, '/?q=w%5B%5D');
    await press(view, /^Save search$/);
    await view.step(() =>
      nameField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    await settle(view);
    expect(nameField()).toBeNull();
    expect(document.activeElement).toBe(one('button', /^Save search$/));
    await saveAs(view, 'Words');
    expect(view.container.textContent).toContain('Saved as “Words”');
    expect(one('button', /^Saved searches$/)).toBeDefined();
    await view.unmount();
  });

  // The focus used to go to the row a frame later, away from the box clicked.
  it.each([
    ['saved', () => nameField().form.requestSubmit()],
    ['given up', () => one('button', /^Cancel$/).click()],
  ])('leaves a box clicked right after one is %s the focus', async (_what, end) => {
    const view = await mount(fakeUserData(), '/?tab=search&q=ka');
    await press(view, /^Save search$/);
    await type(view, nameField(), 'Mine');
    await view.step(async () => {
      end();
      (field() ?? box()).focus();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(document.activeElement).toBe(field() ?? box());
    await view.unmount();
  });

  it('is not said to be saved while the server cannot be reached', async () => {
    const { client, held, fail } = fakeUserData();
    const view = await mount(client, '/?q=w%5B%5D');
    fail.always = Object.assign(new Error('gone'), { status: 502, method: 'PUT' });
    await saveAs(view, 'Words');
    expect(view.container.textContent).toContain("Can't reach the server, retrying");
    expect(view.container.textContent).not.toContain('Saved as');
    expect(one('button', /^Save search$/)).toBeUndefined();
    fail.always = null;
    await view.step(() => window.dispatchEvent(new Event('online')));
    await settle(view);
    expect(view.container.textContent).toContain('Saved as “Words”');
    expect(view.container.textContent).not.toContain('retrying');
    expect(held.size).toBe(1);
    await view.unmount();
  });

  it('says when the server refuses it, keeps the name, and tries again', async () => {
    const { client, held, fail } = fakeUserData();
    const view = await mount(client, '/?q=w%5B%5D');
    fail.next = Object.assign(new Error('no'), { status: 400 });
    await saveAs(view, 'Words');
    expect(notifyError).toHaveBeenCalledWith(expect.any(String), '“Words” is not saved');
    expect(view.container.textContent).toContain('Not saved');
    expect(view.container.textContent).not.toContain('Saved as');
    await press(view, /^Saved searches$/);
    expect(rows().map((r) => r.textContent)).toEqual(['Words']);
    await press(view, /^Try again$/);
    expect(view.container.textContent).toContain('Saved as “Words”');
    expect(held.size).toBe(1);
    await view.unmount();
  });
});

describe('the list of saved searches', () => {
  it('opens one the form wrote in the form, and any other in the box', async () => {
    const { client } = fakeUserData(holding(KA, FIRST));
    const view = await mount(client);
    await press(view, /^Saved searches$/);
    expect(rows().map((r) => r.textContent)).toEqual(['First words', 'Forms with ka']);
    // Real links, by address.
    expect(
      rows().map((r) => new URLSearchParams(r.getAttribute('href').slice(2)).get('q')),
    ).toEqual([FIRST.pattern, KA.pattern]);
    await press(view, /^Forms with ka$/);
    expect(field().value).toBe('ka');
    expect(seen.url).toEqual({
      tab: 'search',
      q: KA.pattern,
      text: 'ka',
      match: 'contains',
      in: 'words',
    });
    // The list closes, and the keyboard is on its link.
    expect(rows()).toEqual([]);
    expect(document.activeElement).toBe(one('button', /^Saved searches$/));
    await press(view, /^Saved searches$/);
    await press(view, /^First words$/);
    expect(box().value).toBe(FIRST.pattern);
    expect(seen.url).toEqual({ tab: 'search', q: FIRST.pattern });
    // The choice of simple search is as it was.
    expect(Object.keys(localStorage).filter((k) => /search_advanced/.test(k))).toEqual([]);
    await view.unmount();
  });

  it('opens one of several rows with its rows, by a click and by its address', async () => {
    const { client, held } = fakeUserData();
    const texts = () =>
      [...document.querySelectorAll('input[placeholder^="Search"]')].map((i) => i.value);
    const view = await mount(client);
    await type(view, field(), 'ka');
    await press(view, /^Add row$/);
    await type(view, document.querySelectorAll('input')[1], 'ba');
    await press(view, /^Search$/);
    await saveAs(view, 'ka ba');
    expect(stored(held)[0]).toMatchObject({
      pattern: 'w[form=/ka/i] w[form=/ba/i]',
      rows: [
        { text: 'ka', match: 'contains', in: 'words' },
        { text: 'ba', match: 'contains', in: 'words', join: 'next' },
      ],
    });
    await press(view, /^Remove row$/);
    expect(texts()).toEqual(['ba']);
    await press(view, /^Saved searches$/);
    const href = rows()[0].getAttribute('href');
    await press(view, /^ka ba$/);
    expect(texts()).toEqual(['ka', 'ba']);
    await view.unmount();
    const again = await mount(client, href);
    expect(texts()).toEqual(['ka', 'ba']);
    await again.unmount();
  });

  it('opens the one in the address again, after the box was changed', async () => {
    const { client } = fakeUserData(holding(FIRST));
    const view = await mount(client, `/?q=${encodeURIComponent(FIRST.pattern)}`);
    await type(view, box(), 'm[');
    await press(view, /^Saved searches$/);
    await press(view, /^First words$/);
    expect(box().value).toBe(FIRST.pattern);
    expect(runPattern).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('opens a pattern that no longer reads with the usual error', async () => {
    runPattern.mockRejectedValue(
      new SearchPatternError('A word has no field “pos”', {
        line: 1,
        col: 3,
        sourceLine: 'w[pos]',
      }),
    );
    const { client } = fakeUserData(holding({ name: 'Tagged', pattern: 'w[pos]' }));
    const view = await mount(client);
    await press(view, /^Saved searches$/);
    await press(view, /^Tagged$/);
    expect(box().value).toBe('w[pos]');
    expect(document.querySelector('[role="alert"]').textContent).toContain('no field “pos”');
    await view.unmount();
  });

  it('renames and deletes in the row, and goes with the last of them', async () => {
    const { client, held } = fakeUserData(holding(KA));
    const view = await mount(client);
    await press(view, /^Saved searches$/);
    await press(view, /^Rename$/);
    expect(nameField().value).toBe('Forms with ka');
    await type(view, nameField(), 'ka');
    await press(view, /^Save$/);
    expect(rows().map((r) => r.textContent)).toEqual(['ka']);
    expect(document.activeElement).toBe(one('button', /^Rename$/));
    expect(stored(held)[0]).toMatchObject({ ...KA, name: 'ka' });
    await press(view, /^Delete$/);
    expect(document.querySelector('[role="alertdialog"]').textContent).toContain('ka');
    await view.step(() => document.querySelectorAll('[role="alertdialog"] button')[1].click());
    await settle(view);
    expect(held.size).toBe(0);
    expect(one('button', /^Saved searches$/)).toBeUndefined();
    // The keyboard goes to the search itself.
    expect(document.activeElement).toBe(view.container.querySelector('input'));
    await view.unmount();
  });

  it('is filtered by name or pattern once it is long', async () => {
    const many = (n) =>
      Array.from({ length: n }, (_, i) => ({
        ...KA,
        id: `k${i}`,
        name: `Search ${i}`,
        pattern: `w[form="x${i}"]`,
      }));
    const short = await mount(fakeUserData(holding(...many(7))).client);
    await press(short, /^Saved searches$/);
    const box = (view) =>
      view.container.querySelector('input[placeholder="Search saved searches…"]');
    expect(box(short)).toBeNull();
    await short.unmount();
    const view = await mount(fakeUserData(holding(...many(10))).client);
    await press(view, /^Saved searches$/);
    expect(rows()).toHaveLength(10);
    await type(view, box(view), 'search 3');
    expect(rows().map((r) => r.textContent)).toEqual(['Search 3']);
    await type(view, box(view), 'X4');
    expect(rows()).toHaveLength(1);
    await type(view, box(view), 'zz');
    expect(view.container.textContent).toContain('No saved searches match.');
    await view.unmount();
  });

  it('moves the keyboard to the next row after a deletion', async () => {
    const { client } = fakeUserData(holding(KA, FIRST));
    const view = await mount(client);
    await press(view, /^Saved searches$/);
    await press(view, /^Delete$/);
    await view.step(() => document.querySelectorAll('[role="alertdialog"] button')[1].click());
    await settle(view);
    expect(rows().map((r) => r.textContent)).toEqual(['Forms with ka']);
    expect(document.activeElement).toBe(one('button', /^Delete$/));
    await view.unmount();
  });

  it('says that it could not be read, and reads it again', async () => {
    const { client, fail } = fakeUserData(holding(KA));
    fail.next = new Error('no');
    const view = await mount(client);
    await press(view, /^Saved searches$/);
    expect(document.querySelector('[role="alert"]').textContent).toContain(
      'Failed to load the saved searches.',
    );
    await press(view, /^Retry$/);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(rows()).toHaveLength(1);
    await view.unmount();
  });
});
