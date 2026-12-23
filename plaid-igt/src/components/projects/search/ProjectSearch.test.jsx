import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { saveBlob } from '@ui/lib/download.js';
import { SearchPatternError, patternMarks } from '@/search/index.js';
import { fakeUserData } from '@/test/fakeUserData.js';
import { configureUi } from '@ui/lib/uiConfig.js';
import { analyzeFocus } from '@/components/documents/hooks/focusHandoff.js';
import { ProjectSearch } from './ProjectSearch.jsx';
import { OPEN } from './searchTotals.js';
import { TooManyToCountError, downloadPattern, runPattern } from './patternRunner.js';

vi.mock('@/utils/feedback', async () => {
  const { humanizeError } = await import('@ui/lib/errors.js');
  return {
    notifyError: vi.fn(),
    // The server's own words, except where the shared wording replaces them.
    humanizeError: (e, fallback) =>
      e?.status === 422 ? humanizeError(e, fallback) : String(e?.message ?? e),
  };
});
vi.mock('../../../../../plaid-convert/src/igt/domain/layerInfo.js', () => ({
  getIgtLayerInfo: () => ({
    primaryTokenLayer: { id: 'words' },
    morphemeTokenLayer: { id: 'morphemes' },
    spanLayers: { morpheme: [{ id: 'gloss', name: 'Gloss (en)' }] },
  }),
}));
vi.mock('./patternRunner.js', () => ({
  runPattern: vi.fn(),
  downloadPattern: vi.fn(),
  TooManyHitsError: class extends Error {},
  TooManyToCountError: class extends Error {},
}));
vi.mock('@ui/lib/download.js', async (orig) => ({ ...(await orig()), saveBlob: vi.fn() }));

const word = (id, content) => ({
  type: 'token',
  isToken: true,
  id,
  content,
  begin: 0,
  annotations: {},
  morphemes: [],
});
const rowOf = (n) => {
  const tokens = [word(`w${n}a`, 'el'), word(`w${n}b`, 'gato')];
  return {
    sentenceId: `s${n}`,
    sentenceIndex: n - 1,
    sentence: { id: `s${n}`, tokens, pieces: tokens, annotations: {} },
    dir: 'ltr',
    matched: new Map([[`w${n}b`, { elements: [0], fields: new Map(), entries: new Map() }]]),
    hitBegin: 3,
  };
};
const ROW = rowOf(1);
const hits = (n, over = {}) => ({
  mode: 'hits',
  pattern: 'w[form="gato"]',
  level: 'word',
  totalHits: n,
  totalSentences: n ? 1 : 0,
  totalDocs: n ? 1 : 0,
  remainingDocs: 0,
  groups: n ? [{ docId: 'd1', docName: 'Story', docHits: n, rows: [ROW] }] : [],
  ...over,
});
const values = (rows, keys = [{ label: 'a.form' }]) => ({
  mode: 'values',
  pattern: 'w[form]@a count by a.form',
  level: 'word',
  keys,
  rows: rows.slice(0, 1),
  allRows: rows,
  totalValues: rows.length,
  totalHits: rows.reduce((n, r) => n + r.count, 0),
});
const counted = (count, ...cells) => ({
  id: JSON.stringify(cells),
  values: cells,
  wanted: cells,
  count,
});

configureUi({ appPrefix: 'plaid_igt' });
const STORED = 'plaid_igt_search_advanced';

const seen = {};
const Watch = () => {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    seen.url = Object.fromEntries(new URLSearchParams(search));
    seen.go = navigate;
  });
  return null;
};
const mount = (at = '/', canManage = true) =>
  renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <Watch />
      <ProjectSearch
        project={{ id: 'p1', vocabs: [{ id: 'v1' }] }}
        projectId="p1"
        client={fakeUserData().client}
        userId="ann"
        canManage={canManage}
      />
    </MemoryRouter>,
  );
const settle = (view) => view.step(() => new Promise((r) => setTimeout(r, 0)));
const box = (view) => view.container.querySelector('#search-pattern');
const field = (view) => view.container.querySelector('input[placeholder="Search this project…"]');
const button = (view, name) =>
  [...view.container.querySelectorAll('button')].find((b) => name.test(b.textContent));
const type = (view, element, text) =>
  view.step(() => {
    const proto = Object.getPrototypeOf(element);
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, text);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
const enter = (view, element, over = {}) =>
  view.step(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...over }));
    await new Promise((r) => setTimeout(r, 0));
  });
const simple = (view) => view.step(() => button(view, /^Simple$/).click());
const advanced = (view) => view.step(() => button(view, /^Advanced$/).click());
const lastRun = () => runPattern.mock.calls.at(-1)[3];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  runPattern.mockResolvedValue(hits(1));
});

describe('the simple form', () => {
  it('runs its pattern, puts it in the URL and shows it in advanced search', async () => {
    const view = await mount('/?tab=search&q=old&match=exact&in=words&mode=freq');
    await settle(view);
    await simple(view);
    await type(view, field(view), 'a "b"');
    await enter(view, field(view));
    expect(lastRun()).toBe('w[form=/a "b"/i]');
    await advanced(view);
    expect(box(view).value).toBe('w[form=/a "b"/i]');
    expect(seen.url).toEqual({
      tab: 'search',
      q: 'w[form=/a "b"/i]',
      text: 'a "b"',
      match: 'contains',
      in: 'words',
    });
    await view.unmount();
  });

  // H5-4: Bulk Edit matches the text as typed, spaces included, and the
  // guide says it matches the way Search does.
  it('searches for the text as typed, its spaces included', async () => {
    const view = await mount();
    await type(view, field(view), ' the ');
    await enter(view, field(view));
    expect(lastRun()).toBe('w[form=/ the /i]');
    await view.unmount();
  });

  it('does nothing for an empty text', async () => {
    const view = await mount();
    await type(view, field(view), '  ');
    await enter(view, field(view));
    expect(runPattern).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('asks for the frequencies, and again when the view changes', async () => {
    const view = await mount();
    await type(view, field(view), 'x');
    await enter(view, field(view));
    await view.step(() => button(view, /^Frequencies$/).click());
    await settle(view);
    expect(lastRun()).toBe('w[form=/x/i]@a count by a.form');
    // A text typed since is not run by a change of view.
    await type(view, field(view), 'xy');
    const runs = runPattern.mock.calls.length;
    await view.step(() => button(view, /^Hits$/).click());
    expect(runPattern.mock.calls.length).toBe(runs);
    await view.unmount();
  });
});

describe('the form of several rows', () => {
  const texts = (view) => [...view.container.querySelectorAll('input')];
  const removes = (view) => [...view.container.querySelectorAll('[aria-label="Remove row"]')];
  const add = (view) => view.step(() => button(view, /^Add row$/).click());

  it('writes its rows as one pattern, once each has a text', async () => {
    const view = await mount();
    await type(view, field(view), 'ka');
    await add(view);
    expect(texts(view)).toHaveLength(2);
    expect(document.activeElement).toBe(texts(view)[1]);
    await enter(view, field(view));
    expect(runPattern).not.toHaveBeenCalled();
    // The box still without a text is marked and has the keyboard, until it has.
    const missing = () => texts(view).map((i) => i.getAttribute('aria-invalid'));
    expect(missing()).toEqual([null, 'true']);
    expect(document.activeElement).toBe(texts(view)[1]);
    field(view).focus();
    await view.step(() => button(view, /^Search$/).click());
    expect(document.activeElement).toBe(texts(view)[1]);
    expect(runPattern).not.toHaveBeenCalled();
    await type(view, texts(view)[1], 'ba');
    expect(missing()).toEqual([null, null]);
    await enter(view, texts(view)[1]);
    expect(lastRun()).toBe('w[form=/ka/i] w[form=/ba/i]');
    await advanced(view);
    expect(box(view).value).toBe('w[form=/ka/i] w[form=/ba/i]');
    await view.unmount();
  });

  const places = (texts, place, joins, q) =>
    `/?${new URLSearchParams([
      ['q', q],
      ...texts.flatMap((text) => [
        ['text', text],
        ['match', 'exact'],
        ['in', place],
      ]),
      ...joins.map((join) => ['join', join]),
    ])}`;
  const [neg, pst] = ['NEG', 'PST'].map((x) => `m[\`Gloss (en)\`="${x}"]`);

  it('starts a row of morphemes in the same word, and opens again so', async () => {
    const one = await mount(places(['NEG'], 'span:gloss', [], neg));
    await settle(one);
    await add(one);
    await type(one, texts(one)[1], 'PST');
    await enter(one, texts(one)[1]);
    const q = `w{ ${neg} ${pst} }`;
    expect(lastRun()).toBe(q);
    expect(seen.url).toMatchObject({ q, join: 'same' });
    await one.unmount();
    const again = await mount(places(['NEG', 'PST'], 'span:gloss', ['same'], q));
    await settle(again);
    expect(texts(again).map((i) => i.value)).toEqual(['NEG', 'PST']);
    expect(again.container.textContent).toContain('directly followed by, in the same word');
    await again.unmount();
  });

  // No choice of the form says "in one word or in two".
  it('opens morphemes side by side with no word around them in advanced search', async () => {
    const q = `${neg} ${pst}`;
    for (const joins of [['next'], ['same'], ['across']]) {
      const view = await mount(places(['NEG', 'PST'], 'span:gloss', joins, q));
      await settle(view);
      expect(box(view).value, joins[0]).toBe(q);
      expect(lastRun()).toBe(q);
      await view.unmount();
    }
  });

  // A search of more rows would be refused, for its size.
  it('takes fifteen rows, and five for the frequencies', async () => {
    const view = await mount();
    const off = (name) => {
      const { disabled, title } = button(view, name);
      return disabled ? title : null;
    };
    for (let i = 1; i < 5; i += 1) await add(view);
    expect([off(/^Add row$/), off(/^Frequencies$/)]).toEqual([null, null]);
    await view.step(() => button(view, /^Frequencies$/).click());
    expect(off(/^Add row$/)).toBe('At most 5 rows');
    await view.step(() => button(view, /^Hits$/).click());
    for (let i = 5; i < 15; i += 1) await add(view);
    expect(texts(view)).toHaveLength(15);
    expect(off(/^Add row$/)).toBe('At most 15 rows');
    expect(off(/^Frequencies$/)).toBe('At most 5 rows');
    await view.unmount();
  });

  it('says what is wrong without the pattern, which it does not show', async () => {
    const view = await mount();
    runPattern.mockRejectedValueOnce(
      new SearchPatternError('Too large', { line: 1, col: 1, sourceLine: 'w[...]' }),
    );
    await type(view, field(view), 'ka');
    await enter(view, field(view));
    const said = view.container.querySelector('[role="alert"]').textContent;
    expect(said).toContain('Too large');
    expect(said).not.toContain('w[...]');
    await advanced(view);
    expect(view.container.querySelector('[role="alert"]').textContent).toContain('w[...]');
    await view.unmount();
  });

  it('has no error left over once a row says something else, in advanced search too', async () => {
    const view = await mount();
    runPattern.mockRejectedValueOnce(
      new SearchPatternError('Unclosed', { line: 1, col: 8, sourceLine: 'w[form=/ka(/i]' }),
    );
    await type(view, field(view), 'ka(');
    await enter(view, field(view));
    const alert = () => view.container.querySelector('[role="alert"]');
    expect(alert()).not.toBeNull();
    await type(view, field(view), 'ka');
    expect(alert()).toBeNull();
    await advanced(view);
    expect(box(view).value).toBe('w[form=/ka/i]');
    expect(alert()).toBeNull();
    await view.unmount();
  });

  it('leaves the keyboard where it is when a longer search is opened after Add row', async () => {
    const view = await mount();
    await add(view);
    await view.step(() =>
      seen.go(
        `/?${new URLSearchParams([
          ['q', 'w[form="a"] w[form="b"] w[form="c"]'],
          ...['a', 'b', 'c'].flatMap((x) => [
            ['text', x],
            ['match', 'exact'],
            ['in', 'words'],
          ]),
          ['join', 'next'],
          ['join', 'next'],
        ])}`,
      ),
    );
    await settle(view);
    expect(texts(view)).toHaveLength(3);
    expect(document.activeElement).not.toBe(texts(view)[2]);
    await view.unmount();
  });

  it('opens one row from its text alone', async () => {
    const view = await mount(
      `/?${new URLSearchParams([
        ['q', 'm[`Gloss (en)`="NEG"]'],
        ['text', 'NEG'],
      ])}`,
    );
    await settle(view);
    expect(texts(view).map((i) => i.value)).toEqual(['NEG']);
    expect(view.container.textContent).toContain('Gloss (en) (morpheme)');
    await view.unmount();
  });

  // The second row held the third to words. The first is of morphemes.
  it('outlines a menu that a deletion changed, until the next change', async () => {
    const at = (rows) =>
      `/?${new URLSearchParams([['q', 's{ m[`Gloss (en)`="a"], w[form="b"] w[form="c"] }'], ...rows])}`;
    const view = await mount(
      at([
        ...['a', 'b', 'c'].flatMap((x) => [
          ['text', x],
          ['match', 'exact'],
          ['in', x === 'a' ? 'span:gloss' : 'words'],
        ]),
        ['join', 'with'],
        ['join', 'next'],
      ]),
    );
    await settle(view);
    const outlined = () => view.container.querySelectorAll('[data-reset]').length;
    expect(texts(view)).toHaveLength(3);
    expect(outlined()).toBe(0);
    await view.step(() => removes(view)[1].click());
    expect(view.container.textContent).toContain('in the same sentence');
    expect(outlined()).toBe(1);
    await type(view, field(view), 'x');
    expect(outlined()).toBe(0);
    await view.unmount();
  });

  it('opens again from its address, and goes back to one row', async () => {
    const first = await mount(
      `/?${new URLSearchParams([
        ['q', 's{ m[`Gloss (en)`="NEG"], !w[form=/a\\.b/i] }'],
        ['text', 'NEG'],
        ['match', 'exact'],
        ['in', 'span:gloss'],
        ['text', 'a.b'],
        ['match', 'contains'],
        ['in', 'words'],
        ['join', 'without'],
      ])}`,
    );
    await settle(first);
    expect(texts(first).map((i) => i.value)).toEqual(['NEG', 'a.b']);
    expect(first.container.textContent).toContain('in a sentence with no');
    await first.step(() => removes(first)[0].click());
    expect(texts(first).map((i) => i.value)).toEqual(['a.b']);
    expect(removes(first)).toHaveLength(0);
    expect(document.activeElement).toBe(button(first, /^Add row$/));
    await enter(first, field(first));
    expect(lastRun()).toBe('w[form=/a\\.b/i]');
    expect(seen.url).toMatchObject({ text: 'a.b', match: 'contains', in: 'words' });
    expect(seen.url.join).toBeUndefined();
    await first.unmount();
  });

  it('keeps the one entry a row is for in its address, until the row is changed', async () => {
    const test = 'entry="ka" & entry.id="E1"';
    const q = `s{ m[form="x"], !w[${test}], !m[${test}] }`;
    const view = await mount(
      `/?${new URLSearchParams([
        ['q', q],
        ...[
          { text: 'x', in: 'morphemes', entry: '' },
          { text: 'ka', in: 'lexicon', join: 'without', entry: 'E1' },
        ].flatMap((row) => Object.entries({ match: 'exact', ...row })),
      ])}`,
    );
    await settle(view);
    expect(texts(view).map((i) => i.value)).toEqual(['x', 'ka']);
    await enter(view, texts(view)[1]);
    expect(lastRun()).toBe(q);
    expect(seen.url.entry).toBe('E1');
    await type(view, texts(view)[1], 'kab');
    await type(view, texts(view)[1], 'ka');
    await enter(view, texts(view)[1]);
    expect(lastRun()).toBe('s{ m[form="x"], !w[entry="ka"], !m[entry="ka"] }');
    expect(seen.url.entry).toBeUndefined();
    await view.unmount();
  });

  it('opens in advanced search from an address whose rows are not whole', async () => {
    const view = await mount(
      `/?${new URLSearchParams({ q: 'w[form="ka"]', text: 'ka', match: 'exact', in: 'gone' })}`,
    );
    await settle(view);
    expect(box(view).value).toBe('w[form="ka"]');
    await view.unmount();
  });

  // The third row's field was deleted.
  it('opens in advanced search from an address with a third row in no place', async () => {
    const q = 'w[form="a"] w[form="b"] w[form="c"]';
    const rows = ['words', 'words', 'span:gone'].flatMap((place, i) => [
      ['text', 'abc'[i]],
      ['match', 'exact'],
      ['in', place],
      ...(i ? [['join', 'next']] : []),
    ]);
    const view = await mount(`/?${new URLSearchParams([['q', q], ...rows])}`);
    await settle(view);
    expect(box(view).value).toBe(q);
    expect(lastRun()).toBe(q);
    await view.unmount();
  });

  it('counts the values of each row under its place', async () => {
    runPattern.mockResolvedValue(
      values([counted(2, 'ka', 'ba')], [{ label: 'a.form' }, { label: 'b.form' }]),
    );
    const view = await mount();
    await type(view, field(view), 'k');
    await add(view);
    await type(view, texts(view)[1], 'b');
    await view.step(() => button(view, /^Frequencies$/).click());
    await enter(view, field(view));
    expect(lastRun()).toBe('w[form=/k/i]@a w[form=/b/i]@b count by a.form, b.form');
    const heads = [...view.container.querySelectorAll('th')].map((th) => th.textContent);
    expect(heads).toEqual([
      expect.stringContaining('Words'),
      expect.stringContaining('Words'),
      expect.stringContaining('Count'),
    ]);
    await view.unmount();
  });
});

describe('simple and advanced search', () => {
  it('opens simple, with no pattern and no help', async () => {
    const view = await mount();
    expect(field(view)).not.toBeNull();
    expect(box(view)).toBeNull();
    expect(button(view, /^Pattern (examples|syntax)$/)).toBeUndefined();
    await advanced(view);
    expect(field(view)).toBeNull();
    expect(box(view)).not.toBeNull();
    expect(button(view, /^(Hits|Frequencies)$/)).toBeUndefined();
    await view.unmount();
  });

  it('remembers the choice', async () => {
    const view = await mount();
    expect(localStorage.getItem(STORED)).toBeNull();
    await advanced(view);
    await view.unmount();
    const again = await mount();
    expect(box(again)).not.toBeNull();
    await simple(again);
    await again.unmount();
    const last = await mount();
    expect(field(last)).not.toBeNull();
    await last.unmount();
  });

  it('opens a hand-typed pattern in advanced search for that visit', async () => {
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    expect(box(view).value).toBe('w[]');
    expect(localStorage.getItem(STORED)).toBeNull();
    await view.unmount();
    const next = await mount();
    expect(field(next)).not.toBeNull();
    // One linked to while the tab is open, and then a search of the form's.
    await next.step(() => seen.go('/?q=s%5B%5D'));
    await settle(next);
    expect(box(next).value).toBe('s[]');
    await next.step(() =>
      seen.go(
        `/?${new URLSearchParams({ q: 'w[form="ka"]', text: 'ka', match: 'exact', in: 'words' })}`,
      ),
    );
    await settle(next);
    expect(field(next).value).toBe('ka');
    expect(localStorage.getItem(STORED)).toBeNull();
    await next.unmount();
  });

  it('puts a hand-typed pattern’s results away with it, and keeps its text', async () => {
    const view = await mount('/?tab=search&q=w%5B%5D');
    await settle(view);
    expect(view.container.textContent).toContain('Story');
    await simple(view);
    expect(view.container.textContent).not.toContain('Story');
    expect(seen.url).toEqual({ tab: 'search' });
    await advanced(view);
    expect(box(view).value).toBe('w[]');
    // The same link again runs again.
    await view.step(() => seen.go('/?tab=search&q=w%5B%5D'));
    await settle(view);
    expect(view.container.textContent).toContain('Story');
    await view.unmount();
  });

  it('drops the answer of a hand-typed pattern still running', async () => {
    let answer;
    runPattern.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const view = await mount('/?q=w%5B%5D');
    await simple(view);
    await view.step(() => answer(hits(2)));
    expect(view.container.textContent).not.toContain('2 hits');
    await view.unmount();
  });

  it('keeps the form’s results both ways', async () => {
    const view = await mount();
    await type(view, field(view), 'ka');
    await enter(view, field(view));
    await advanced(view);
    expect(view.container.textContent).toContain('Story');
    await simple(view);
    expect(view.container.textContent).toContain('Story');
    expect(field(view).value).toBe('ka');
    expect(runPattern).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('shows a text not run yet as its pattern, and does not replace an edited one', async () => {
    const view = await mount();
    await type(view, field(view), 'ka');
    await advanced(view);
    expect(box(view).value).toBe('w[form=/ka/i]');
    await type(view, box(view), 'm[]');
    await simple(view);
    await advanced(view);
    expect(box(view).value).toBe('m[]');
    await view.unmount();
  });

  it('has a control that says which mode is open, and keeps the keyboard', async () => {
    const view = await mount();
    const pressed = () =>
      [/^Simple$/, /^Advanced$/].map((n) => button(view, n).getAttribute('aria-pressed'));
    expect(pressed()).toEqual(['true', 'false']);
    const control = button(view, /^Advanced$/);
    control.focus();
    await advanced(view);
    expect(pressed()).toEqual(['false', 'true']);
    expect(document.activeElement).toBe(control);
    await view.unmount();
  });

  it('does nothing on the mode already open', async () => {
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    await advanced(view);
    expect(box(view).value).toBe('w[]');
    expect(view.container.textContent).toContain('Story');
    expect(seen.url).toEqual({ q: 'w[]' });
    await view.unmount();
    // The stored choice is still simple.
    const next = await mount();
    expect(field(next)).not.toBeNull();
    await next.unmount();
  });

  it('gives a value of a repeated unit no button, since no pattern asks for its first copy', async () => {
    runPattern.mockResolvedValue({
      ...values([counted(2, 'ka')]),
      pattern: 'w[]{2}@a count by a.form',
    });
    const view = await mount('/?q=w%5B%5D%7B2%7D%40a%20count%20by%20a.form');
    await settle(view);
    expect(view.container.querySelector('table').textContent).toContain('ka');
    expect(view.container.querySelector('[title="Narrow the search to this value"]')).toBeNull();
    await view.unmount();
  });

  it('says that there is too much to count, in place of counts too low', async () => {
    runPattern.mockRejectedValue(new TooManyToCountError('Too many matches to count.'));
    const view = await mount('/?q=w%5B%5D%40a%20count%20by%20a.form');
    await settle(view);
    expect(view.container.querySelector('[role="alert"]').textContent).toContain(
      'Too many matches to count.',
    );
    await view.unmount();
  });

  it('gives a value that cannot be seen a button that can', async () => {
    runPattern.mockResolvedValue(values([counted(2, '\u200D')]));
    const view = await mount('/?q=w%5B%5D%40a%20count%20by%20a.form');
    await settle(view);
    const shown = view.container.querySelector('[title="Narrow the search to this value"]');
    expect(shown.textContent).toBe('U+200D');
    await view.unmount();
  });

  it('has the results in the card of the query', async () => {
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    const card = box(view).closest('[data-search-card]');
    expect(card.textContent).toContain('Story');
    runPattern.mockResolvedValue(values([counted(2, 'x')]));
    await simple(view);
    await type(view, field(view), 'x');
    await enter(view, field(view));
    expect(field(view).closest('[data-search-card]').querySelector('table')).not.toBeNull();
    runPattern.mockRejectedValue(new Error('no'));
    await enter(view, field(view));
    expect(
      field(view).closest('[data-search-card]').querySelector('[role="alert"]'),
    ).not.toBeNull();
    await view.unmount();
  });
});

// A hit opened and Back again: a new page of the same address.
describe('a search left and come back to', () => {
  const address = (url) => `/?${new URLSearchParams(url)}`;
  const pressed = (view, name) => button(view, name).getAttribute('aria-pressed');

  it('has the form as it was, whose other view runs', async () => {
    const first = await mount();
    await type(first, field(first), 'neg');
    await enter(first, field(first));
    await first.step(() => button(first, /^Frequencies$/).click());
    await settle(first);
    const left = address(seen.url);
    await first.unmount();

    const view = await mount(left);
    await settle(view);
    expect(field(view).value).toBe('neg');
    expect(pressed(view, /^Frequencies$/)).toBe('true');
    await view.step(() => button(view, /^Hits$/).click());
    expect(lastRun()).toBe('w[form=/neg/i]');
    await view.unmount();
  });

  it('has the place and the match of the form too', async () => {
    const view = await mount(
      address({ q: 'm[`Gloss (en)`="NEG"]', text: 'NEG', match: 'exact', in: 'span:gloss' }),
    );
    await settle(view);
    expect(field(view).value).toBe('NEG');
    await enter(view, field(view));
    expect(lastRun()).toBe('m[`Gloss (en)`="NEG"]');
    await view.unmount();
  });

  it('has an empty form for a pattern the form did not write', async () => {
    const view = await mount();
    await type(view, field(view), 'neg');
    await enter(view, field(view));
    await advanced(view);
    await type(view, box(view), 'm[]');
    await enter(view, box(view), { ctrlKey: true });
    expect(seen.url).toEqual({ q: 'm[]' });
    await view.unmount();
    const back = await mount(address({ q: 'm[]', text: 'neg', match: 'contains', in: 'words' }));
    await settle(back);
    await simple(back);
    expect(field(back).value).toBe('');
    await back.unmount();
  });
});

// The assistant's panel stays beside the tab, so its links open here.
describe('a link to a search from beside the tab', () => {
  const go = (view, to, options) =>
    view.step(async () => {
      seen.go(to, options);
      await new Promise((r) => setTimeout(r, 0));
    });
  const card = '/?tab=search&q=w%5B%5D';

  it('is put away by Back, to the address without it', async () => {
    const view = await mount('/?tab=search');
    await go(view, card, { state: OPEN });
    expect(box(view).value).toBe('w[]');
    expect(view.container.textContent).toContain('Story');
    await go(view, -1);
    expect(seen.url).toEqual({ tab: 'search' });
    expect(view.container.textContent).not.toContain('Story');
    expect(field(view).value).toBe('');
    await view.unmount();
  });

  it('opens its search again after the box was changed, and once a click', async () => {
    const view = await mount('/?tab=search');
    await go(view, card, { state: OPEN });
    expect(runPattern).toHaveBeenCalledTimes(1);
    await type(view, box(view), 'w[form="x"]');
    await go(view, card, { state: OPEN, replace: true });
    expect(box(view).value).toBe('w[]');
    expect(runPattern).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});

describe('the pattern box', () => {
  // The address follows a run a moment later, so the address of one search can
  // arrive after the next has started.
  it('is not put back by the late address of the search before', async () => {
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    await type(view, box(view), 'm[]');
    await enter(view, box(view), { ctrlKey: true });
    await view.step(() => seen.go('/?q=w%5B%5D', { replace: true }));
    await settle(view);
    expect(box(view).value).toBe('m[]');
    expect(lastRun()).toBe('m[]');
    await view.unmount();
  });

  it('runs with Ctrl+Enter, and Enter alone is a line break', async () => {
    const view = await mount();
    await advanced(view);
    await type(view, box(view), 'm[]');
    await enter(view, box(view));
    expect(runPattern).not.toHaveBeenCalled();
    await enter(view, box(view), { ctrlKey: true });
    expect(lastRun()).toBe('m[]');
    expect(view.container.textContent).toContain('1 hit in 1 sentence in 1 document');
    await view.unmount();
  });

  it('opens on the pattern of the URL and runs it, and one linked to later', async () => {
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    expect(box(view).value).toBe('w[]');
    expect(runPattern).toHaveBeenCalledTimes(1);
    await view.step(() => seen.go('/?q=s%5B%5D'));
    await settle(view);
    expect(box(view).value).toBe('s[]');
    expect(runPattern).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('shows where an error is, in place of the last hits', async () => {
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    expect(view.container.textContent).toContain('Story');
    runPattern.mockRejectedValue(
      new SearchPatternError('Expected “]”', { line: 1, col: 3, sourceLine: 'w[ ' }),
    );
    await type(view, box(view), 'w[ ');
    await enter(view, box(view), { ctrlKey: true });
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert.textContent).toContain('Error in the pattern (line 1, column 3)');
    expect(alert.textContent).toContain('Expected “]”');
    expect(alert.querySelector('pre').textContent).toBe('w[ \n  ^');
    expect(view.container.textContent).not.toContain('Story');
    await type(view, box(view), 'w[]');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await view.unmount();
  });

  // SCL7-7: a search core stopped at its time limit (422 query-timeout) says
  // so, as ud's Search does, never that the network failed.
  it('says that a search past the time limit took too long', async () => {
    runPattern.mockRejectedValue(
      Object.assign(new Error('HTTP 422 Query exceeded the 30s time limit'), {
        status: 422,
        url: 'http://x/api/v1/query',
        responseData: { error: 'Query exceeded the 30s time limit', code: 'query-timeout' },
      }),
    );
    const view = await mount('/?q=w%5B%5D');
    await settle(view);
    expect(view.container.querySelector('[role="alert"]').textContent).toBe(
      'Failed to searchThe search took too long. Narrow it and try again.',
    );
    await view.unmount();
  });

  it('shows the answer of the last pattern run, whichever comes first', async () => {
    const answers = [];
    runPattern.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const view = await mount('/?q=w%5B%5D');
    await view.step(() => seen.go('/?q=s%5B%5D'));
    await view.step(() => answers[1](hits(2)));
    await view.step(() => answers[0](hits(9)));
    expect(view.container.textContent).toContain('2 hits');
    expect(view.container.textContent).not.toContain('9 hits');
    await view.unmount();
  });

  it('takes an example in this project’s own fields, without running it', async () => {
    const view = await mount();
    await advanced(view);
    const examples = button(view, /^Pattern examples$/);
    expect(examples.getAttribute('aria-expanded')).toBe('false');
    await view.step(() => examples.click());
    expect(examples.getAttribute('aria-expanded')).toBe('true');
    await view.step(() => button(view, /^First morpheme of a word$/).click());
    expect(box(view).value).toBe('w{ ^ m[`Gloss (en)`="NEG"] }');
    expect(runPattern).not.toHaveBeenCalled();
    // The list closes on a choice, and the keyboard is back on its link.
    expect(examples.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(examples);
    // This project has no field of words, so no example uses one.
    await view.step(() => examples.click());
    expect(button(view, /^Empty field$/)).toBeUndefined();
    // The syntax opens in the same place.
    await view.step(() => button(view, /^Pattern syntax$/).click());
    expect(examples.getAttribute('aria-expanded')).toBe('false');
    expect(button(view, /^First morpheme of a word$/)).toBeUndefined();
    await view.unmount();
  });
});

describe('the results', () => {
  it('says what found nothing, exactly as it was run', async () => {
    runPattern.mockResolvedValue(hits(0, { pattern: 'w[form="kala "]' }));
    const view = await mount('/?q=x');
    await settle(view);
    const line = [...view.container.querySelectorAll('p')].find((p) =>
      p.textContent.startsWith('No hits'),
    );
    expect(line.textContent).toBe('No hits for w[form="kala "]');
    expect(line.querySelector('bdi').className).toContain('whitespace-pre-wrap');
    await view.unmount();
  });

  const links = (view) => [...view.container.querySelectorAll('a[title="Open in Analyze"]')];

  it('are links to their sentence in Analyze, the word found marked', async () => {
    runPattern.mockResolvedValue(hits(1));
    const view = await mount('/?q=x');
    await settle(view);
    const [link] = links(view);
    expect(link.getAttribute('href')).toBe(
      '/projects/p1/documents/d1?tab=analyze&focusSentence=s1',
    );
    expect([...link.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['gato']);
    await view.step(() =>
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    );
    expect(analyzeFocus.read()).toMatchObject({ docId: 'd1', sentenceId: 's1', begin: 3 });
    await view.unmount();
  });

  it('come twenty-five sentences to a page, and another search opens on the first', async () => {
    const long = Array.from({ length: 30 }, (_, i) => rowOf(i + 1));
    const groups = [
      { docId: 'd1', docName: 'Story', docHits: 40, capped: true, rows: long },
      { docId: 'd2', docName: 'Lost', docHits: 1, rows: [] },
    ];
    runPattern.mockResolvedValue(hits(41, { groups }));
    const view = await mount('/?q=x');
    await settle(view);
    const capped = 'Too many hits in this document to show them all.';
    expect(links(view)).toHaveLength(25);
    expect(view.container.textContent).not.toContain(capped);
    // The pager above leaves the window where it is, and the one below, a page
    // of sentences further down, brings the top of the list back.
    const toTop = vi.fn();
    Element.prototype.scrollIntoView = toTop;
    const [above, below] = view.container.querySelectorAll('[aria-label="Next page"]');
    await view.step(() => above.click());
    expect(seen.url.page).toBe('2');
    expect(toTop).not.toHaveBeenCalled();
    await view.step(() => seen.go('/?q=x'));
    expect(links(view)).toHaveLength(25);
    await view.step(() => below.click());
    expect(seen.url.page).toBe('2');
    expect(toTop).toHaveBeenCalledTimes(1);
    delete Element.prototype.scrollIntoView;
    expect(links(view)).toHaveLength(5);
    expect(view.container.textContent).toContain(capped);
    expect(view.container.textContent).toContain('Hits in this document could not be located.');
    await view.step(() => seen.go('/?q=y'));
    await settle(view);
    expect(links(view)).toHaveLength(25);
    await view.unmount();
  });

  it('leave no replacement of the pattern before in the address, and keep it for the same one', async () => {
    runPattern.mockResolvedValue(hits(1));
    const view = await mount('/?q=x&find=gato&repl=perro');
    await settle(view);
    expect(seen.url).toMatchObject({ q: 'x', find: 'gato', repl: 'perro' });
    await type(view, box(view), 'w[form="b"]');
    await enter(view, box(view), { ctrlKey: true });
    await settle(view);
    expect(seen.url.q).toBe('w[form="b"]');
    expect(seen.url.find).toBeUndefined();
    expect(seen.url.repl).toBeUndefined();
    await view.unmount();
  });

  it('counts sentences alone as documents hold them, and shows count alone', async () => {
    runPattern.mockResolvedValue({ ...hits(4), mode: 'count', totalSentences: null, groups: null });
    const view = await mount('/?q=x');
    await settle(view);
    expect(view.container.textContent).toContain('4 hits in 1 document');
    expect(view.container.textContent).not.toContain('Story');
    await view.unmount();
  });

  it('names the columns of a table with several keys', async () => {
    runPattern.mockResolvedValue(
      values([counted(3, 'ka', 'PL')], [{ label: 'a.form' }, { label: 'a.gloss' }]),
    );
    const view = await mount('/?q=x');
    await settle(view);
    const heads = [...view.container.querySelectorAll('th')].map((th) => th.textContent.trim());
    expect(heads).toEqual(['a.form', 'a.gloss', 'Count']);
    await view.unmount();
  });
});

// Download CSV sits on the count line of the hits and of the table, for a
// maintainer, once there are hits.
describe('a search for several things', () => {
  beforeEach(() => {
    runPattern.mockImplementation(async (client, project, layerInfo, pattern) =>
      hits(1, { pattern, elements: patternMarks(pattern) }),
    );
  });
  const tints = (view) =>
    [...view.container.querySelectorAll('.pattern-mark')].map((x) => x.textContent);
  const marked = (view) => view.container.querySelector('mark');
  const swatches = (view) =>
    [...view.container.querySelectorAll('[data-swatch]')].map((x) => x.style.background);

  it('has its colours in the hits and in the box, while the box holds it', async () => {
    const view = await mount(`/?q=${encodeURIComponent('w[form="a"] w[form="b"]')}`);
    await settle(view);
    expect(tints(view)).toEqual(['w[form="a"]', 'w[form="b"]']);
    expect(marked(view).style.background).toBe('var(--search-mark-1)');
    expect(marked(view).title).toBe('w[form="a"]');
    // The hits stay those of the pattern that ran, so another has no colours.
    await type(view, box(view), 'w[form="b"] w[form="a"]');
    expect(tints(view)).toEqual([]);
    expect(marked(view).style.background).toBe('var(--search-mark-1)');
    await type(view, box(view), 'w[form="a"] w[form="b"]');
    expect(tints(view)).toHaveLength(2);
    await view.unmount();
  });

  it('has no tints as it is typed, until its hits are on screen', async () => {
    const view = await mount();
    await advanced(view);
    await type(view, box(view), 'w[form="a"] w[form="b"]');
    expect(tints(view)).toEqual([]);
    await view.step(() => button(view, /^Run pattern$/).click());
    expect(tints(view)).toEqual(['w[form="a"]', 'w[form="b"]']);
    await view.unmount();
  });

  it('has the colour of each row beside it, and names the row a hit is of', async () => {
    const view = await mount();
    await type(view, field(view), 'a');
    await view.step(() => button(view, /^Add row$/).click());
    expect(swatches(view)).toEqual([]);
    // The place of each is kept, so that no row moves when they come and go.
    const places = () => view.container.querySelectorAll('[role=group] > span.h-4').length;
    expect(places()).toBe(2);
    const [, second] = view.container.querySelectorAll('input');
    await type(view, second, 'b');
    expect(swatches(view)).toEqual([]);
    await enter(view, second);
    expect(swatches(view)).toEqual(['var(--search-mark-1)', 'var(--search-mark-2)']);
    expect(places()).toBe(2);
    expect(marked(view).title).toBe('Row 1');
    await type(view, second, 'bc');
    expect(swatches(view)).toEqual([]);
    expect(places()).toBe(2);
    await view.unmount();
  });

  it('has the one highlight for a single thing', async () => {
    const view = await mount(`/?q=${encodeURIComponent('s{ w[form="a"] }')}`);
    await settle(view);
    expect(tints(view)).toEqual([]);
    expect(marked(view).getAttribute('style')).toBe(null);
    expect(marked(view).title).toBe('');
    await view.unmount();
  });
});

describe('Download CSV', () => {
  const download = (view) => button(view, /Download CSV|Reading/);

  it('shows for a maintainer once there are hits', async () => {
    const view = await mount('/?q=x');
    await settle(view);
    expect(download(view)?.disabled).toBe(false);
    await view.unmount();
  });

  it('is not there for anyone else, nor with no hits', async () => {
    const reader = await mount('/?q=x', false);
    await settle(reader);
    expect(reader.container.textContent).toContain('Story');
    expect(download(reader)).toBeUndefined();
    await reader.unmount();
    runPattern.mockResolvedValue(hits(0));
    const none = await mount('/?q=x');
    await settle(none);
    expect(download(none)).toBeUndefined();
    await none.unmount();
  });

  it('is not there for hits of two units, as the lexicon search gives', async () => {
    runPattern.mockResolvedValue(hits(3, { level: null }));
    const view = await mount('/?q=x');
    await settle(view);
    expect(view.container.textContent).toContain('Story');
    expect(download(view)).toBeUndefined();
    await view.unmount();
  });

  it('is disabled over 20,000 hits, saying why', async () => {
    runPattern.mockResolvedValue(hits(20001));
    const view = await mount('/?q=x');
    await settle(view);
    expect(download(view).disabled).toBe(true);
    expect(download(view).parentElement.title).toBe('Over 20,000 hits. Narrow the search.');
    await view.unmount();
  });

  it('says how far it has read, then saves the file', async () => {
    let finish;
    downloadPattern.mockImplementation(
      (_c, _p, _l, _pattern, { onProgress }) =>
        new Promise((resolve) => {
          onProgress(1, 2);
          finish = () => resolve({ header: ['Plaid ID'], rows: [['w-1']] });
        }),
    );
    const view = await mount('/?q=x');
    await settle(view);
    await view.step(() => download(view).click());
    expect(download(view).textContent).toBe('Reading 1 of 2…');
    expect(download(view).disabled).toBe(true);
    await view.step(async () => {
      finish();
      await new Promise((r) => setTimeout(r, 0));
    });
    // The pattern the hits on screen are of, whatever the box says by now.
    expect(downloadPattern.mock.calls[0][3]).toBe('w[form="gato"]');
    expect(saveBlob).toHaveBeenCalledTimes(1);
    expect(saveBlob.mock.calls[0][1]).toBe('hits w[form= gato ].csv');
    expect(download(view).textContent).toBe('Download CSV');
    await view.unmount();
  });

  it('downloads the table, every value counted', async () => {
    runPattern.mockResolvedValue(values([counted(3, 'gato'), counted(2, 'gata')]));
    const view = await mount('/?q=x');
    await settle(view);
    await view.step(() => download(view).click());
    const [blob, name] = saveBlob.mock.calls[0];
    expect(name).toBe('frequencies w[form]@a count by a.form.csv');
    expect((await blob.text()).slice(1)).toBe('Value,Count\r\ngato,3\r\ngata,2\r\n');
    await view.unmount();
  });

  it('names the columns of a table of the form as the form does', async () => {
    runPattern.mockResolvedValue(
      values([counted(1, 'a', 'PL')], [{ label: 'a.form' }, { label: 'b.gloss' }]),
    );
    const q = 'm[form="a"]@a .. m[`Gloss (en)`="PL"]@b count by a.form, b.`Gloss (en)`';
    const rows = [
      ['text', 'a'],
      ['match', 'exact'],
      ['in', 'morphemes'],
      ['text', 'PL'],
      ['match', 'exact'],
      ['in', 'span:gloss'],
      ['join', 'later'],
    ];
    const view = await mount(`/?${new URLSearchParams([['q', q], ...rows])}`);
    await settle(view);
    expect(field(view)).not.toBeNull();
    await view.step(() => download(view).click());
    const [blob] = saveBlob.mock.calls[0];
    expect((await blob.text()).slice(1)).toBe(
      'Morphemes,Gloss (en) (morpheme),Count\r\na,PL,1\r\n',
    );
    await view.unmount();
  });

  it('has no table to download for anyone else', async () => {
    runPattern.mockResolvedValue(values([counted(3, 'gato')]));
    const view = await mount('/?q=x', false);
    await settle(view);
    expect(view.container.textContent).toContain('gato');
    expect(download(view)).toBeUndefined();
    await view.unmount();
  });
});
