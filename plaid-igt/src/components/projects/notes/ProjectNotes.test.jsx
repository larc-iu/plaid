// The tab over a store in memory. What the searches find is stood in for here
// and tested against a real core in e2e/grammar-notes.spec.js.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';
import { markdownToSafeHtml } from '@ui/lib/markdown.js';
import { fakeUserData } from '@/test/fakeUserData.js';
import { SearchPatternError } from '@/search/index.js';
import { ProjectNotes } from './ProjectNotes.jsx';
import { checkOf } from './noteReview.js';
import { countPattern } from './noteSearches.js';

vi.mock('../../../../../plaid-convert/src/igt/domain/layerInfo.js', () => ({
  getIgtLayerInfo: () => ({
    spanLayers: { word: [], morpheme: [], sentence: [] },
    morphemeTokenLayer: null,
  }),
}));
const gone = vi.hoisted(() => new Set());
vi.mock('./noteSearches.js', async (orig) => ({
  ...(await orig()),
  countPattern: vi.fn(),
  patternError: async () => null,
  noteDocuments: () => ({
    read: async (id) =>
      gone.has(id)
        ? null
        : {
            document: { id, name: `Text ${id}` },
            sentences: [{ id: `${id}-s1`, pieces: [], annotations: {}, tokens: [] }],
          },
    matches: async () => () => null,
  }),
}));

vi.mock('@ui/lib/markdown.js', async (orig) => {
  const real = await orig();
  return { ...real, markdownToSafeHtml: vi.fn(real.markdownToSafeHtml) };
});

const typeInto = (box, text) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set.call(box, text);
  box.dispatchEvent(new Event('input', { bubbles: true }));
};

const NOTE = '01900000-0000-7000-8000-000000000001';
// The role is of a note written before searches had none, and is not read.
const search = (n, pattern, more) => ({
  id: `s${n}`,
  handle: `q${n}`,
  role: 'evidence',
  pattern,
  ...more,
});
const note = (over = {}) => ({
  title: 'Negation',
  nextHandle: 4,
  claims: [
    {
      id: 'c1',
      claim: 'Negation is a prefix.',
      searches: [search(1, 'w[]'), search(2, 'm[]')],
      examples: [],
      argument: '',
    },
  ],
  loose: { searches: [], examples: [] },
  files: [],
  ...over,
});

const mount = async (value, user = 'ann') => {
  const fake = fakeUserData(new Map(value ? [[`ann igt:grammar-note:p1:${NOTE}`, value]] : []));
  const view = await renderComponent(
    <MemoryRouter initialEntries={[`/projects/p1?tab=notes${value ? `&note=${NOTE}` : ''}`]}>
      <ConfirmProvider>
        <ProjectNotes project={{ id: 'p1' }} projectId="p1" client={fake.client} userId={user} />
      </ConfirmProvider>
    </MemoryRouter>,
  );
  const settle = () => view.step(() => new Promise((r) => setTimeout(r, 5)));
  await settle();
  await settle();
  return { ...view, ...fake, settle, text: () => view.container.textContent };
};
const count = (total, unit) => ({ total, unit, plan: {}, byDoc: total ? [['d1', total]] : [] });

beforeEach(() => {
  gone.clear();
  countPattern.mockReset();
  countPattern.mockImplementation(async () => count(3, 'w'));
});

describe('the Grammar notes tab', () => {
  it('says that notes are private', async () => {
    const view = await mount(null);
    expect(view.text()).toContain('Private notes, not shown to other members of the project.');
    expect(view.text()).toContain('No grammar notes yet.');
  });

  it('shows another person none of it', async () => {
    const view = await mount(note(), 'bob');
    expect(view.text()).toContain('Note not found.');
    expect(view.text()).not.toContain('Negation');
  });

  it('reads the notes again when the list opens, for one changed in another tab', async () => {
    const view = await mount(note());
    view.held.set(`ann igt:grammar-note:p1:${NOTE}`, note({ title: 'Changed elsewhere' }));
    const back = view.container.querySelector('a[href$="tab=notes"]');
    await view.step(() => back.click());
    await view.settle();
    await view.settle();
    expect(view.text()).toContain('Changed elsewhere');
    expect(view.text()).not.toContain('Negation');
    await view.unmount();
  });

  it('lists a checked claim as checked without counting its searches', async () => {
    const [claim] = note().claims;
    const checked = checkOf(claim, 'ann');
    const view = await mount(note({ claims: [{ ...claim, checked }] }));
    expect(view.container.querySelector('[data-checked]')).not.toBeNull();
    expect(view.container.querySelector('[data-changed]')).toBeNull();
    countPattern.mockClear();
    await view.step(() => view.container.querySelector('a[href$="tab=notes"]').click());
    await view.settle();
    await view.settle();
    const cells = [...view.container.querySelectorAll('tbody td')].map((td) => td.textContent);
    expect(cells).toEqual(['Negation', '1', '1', '0']);
    expect(countPattern).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('shows each count with its unit', async () => {
    countPattern.mockImplementation(async (_c, _p, _l, pattern) =>
      pattern === 'w[]' ? count(2440, 'w') : count(1, null),
    );
    const view = await mount(note());
    expect(view.text()).toContain('2,440 words');
    expect(view.text()).toContain('1 hit');
    expect(view.text()).not.toContain('xpected');
    expect(view.text()).not.toContain('Evidence');
  });

  const NONE = { expectNone: true };
  const expecting = (over) =>
    note({
      claims: [{ ...note().claims[0], searches: [search(1, 'w[]'), search(2, 'm[]', NONE)] }],
      ...over,
    });
  const unexpected = (view) => view.container.querySelector('[data-unexpected]');

  it('says where a search has hits and none are expected, checked or not, and quietly where it has none', async () => {
    const [claim] = expecting().claims;
    const checked = checkOf(claim, 'ann');
    const view = await mount(expecting({ claims: [{ ...claim, checked }] }));
    expect(view.container.querySelector('[data-search="q2"]').textContent).toContain(
      '3 words, expected none',
    );
    expect(view.container.querySelector('[data-search="q1"]').textContent).not.toContain(
      'expected',
    );
    expect(unexpected(view).textContent).toBe('Unexpected hits: q2');
    expect(view.container.querySelector('[data-checked]')).not.toBeNull();
    await view.unmount();

    countPattern.mockImplementation(async () => count(0, 'w'));
    const quiet = await mount(expecting());
    expect(quiet.container.querySelector('[data-search="q2"]').textContent).toContain(
      'No hits, as expected',
    );
    expect(unexpected(quiet)).toBeNull();
    await quiet.unmount();
  });

  it('does not take a count that failed for hits', async () => {
    countPattern.mockImplementation(async (_c, _p, _l, pattern) => {
      if (pattern === 'm[]') throw new SearchPatternError('No morphemes', {});
      return count(3, 'w');
    });
    const view = await mount(expecting());
    const row = view.container.querySelector('[data-search="q2"]').textContent;
    expect(row).toContain('No morphemes');
    expect(row).toContain('Expect no hits');
    expect(unexpected(view)).toBeNull();
    await view.unmount();
  });

  it('marks a note in the list, by the searches that expect none alone', async () => {
    const view = await mount(expecting());
    countPattern.mockClear();
    await view.step(() => view.container.querySelector('a[href$="tab=notes"]').click());
    await view.settle();
    await view.settle();
    expect(countPattern.mock.calls.map((c) => c[3])).toEqual(['m[]']);
    expect(view.container.querySelector('tbody td').textContent).toBe('NegationUnexpected hits');
    await view.unmount();
  });

  it('shows a broken pattern’s error in place of its count, the other counts beside it', async () => {
    countPattern.mockImplementation(async (_c, _p, _l, pattern) => {
      if (pattern === 'w[]') throw new SearchPatternError('A word has no field “x”', {});
      return count(7, 'm');
    });
    const view = await mount(note());
    const [broken, other] = view.container.querySelectorAll('[data-search]');
    expect(broken.textContent).toContain('A word has no field “x”');
    expect(broken.textContent).not.toContain('Try again');
    expect(broken.querySelector('[data-count]')).toBeNull();
    expect(other.textContent).toContain('7 morphemes');
  });

  it('asks again for a count that failed for another reason', async () => {
    countPattern.mockImplementationOnce(async () => {
      throw new Error('timeout');
    });
    const view = await mount(note());
    const row = view.container.querySelector('[data-search="q1"]');
    const again = [...row.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
    await view.step(() => again.click());
    await view.settle();
    expect(row.textContent).toContain('3 words');
  });

  it('says in place of a pinned sentence that it is gone, and in one line that a search lost it', async () => {
    gone.add('d2');
    const value = note();
    value.claims[0].examples = [
      { doc: 'd1', sentence: 'd1-s1', search: 's1' },
      { doc: 'd2', sentence: 'd2-s1', search: 's2' },
      { doc: 'd1', sentence: 'cut', search: 's1' },
    ];
    const view = await mount(value);
    await view.settle();
    const [kept, lost, cut] = view.container.querySelectorAll('[data-example]');
    expect(kept.textContent).toContain('No longer found by q1');
    expect(lost.textContent).toContain('This sentence no longer exists.');
    expect(cut.textContent).toContain('This sentence no longer exists.');
    const remove = [...lost.querySelectorAll('button')].find((b) => b.textContent === 'Remove');
    await view.step(() => remove.click());
    expect(view.container.querySelectorAll('[data-example]')).toHaveLength(2);
  });

  it('stays up when a search is deleted that no longer found an example pinned from it', async () => {
    const value = note();
    value.claims[0].examples = [{ doc: 'd1', sentence: 'd1-s1', search: 's1' }];
    const view = await mount(value);
    await view.settle();
    expect(view.text()).toContain('No longer found by q1');
    await view.step(() =>
      view.container.querySelector('[data-search="q1"] button[aria-label="Delete"]').click(),
    );
    const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].at(-1);
    expect(confirm.textContent).toBe('Delete');
    await view.step(() => confirm.click());
    await view.settle();
    expect(view.container.querySelector('[data-search="q1"]')).toBeNull();
    expect(view.container.querySelectorAll('[data-example]')).toHaveLength(1);
    expect(view.text()).not.toContain('No longer found');
  });

  it('puts the count in place of a handle in an argument, and marks one with no search', async () => {
    const value = note();
    value.claims[0].argument = 'Of {q2} verbs, {q1}, not {q9}.';
    const view = await mount(value);
    const text = view.container.querySelector('.md-body');
    expect(text.textContent.trim()).toBe('Of 3 verbs, 3, not {q9}.');
    const dead = [...text.querySelectorAll('span')].find((s) => s.textContent === '{q9}');
    expect(dead.className).toContain('text-destructive');
    expect(dead.title).toBe('No search q9');
  });

  it('draws no argument again for a key typed in a claim', async () => {
    const value = note();
    value.claims[0].argument = 'Of {q2} verbs, {q1}.';
    const view = await mount(value);
    markdownToSafeHtml.mockClear();
    const box = view.container.querySelector('[data-claim] textarea');
    await view.step(() => typeInto(box, 'Negation is always a prefix.'));
    expect(box.value).toBe('Negation is always a prefix.');
    expect(markdownToSafeHtml).not.toHaveBeenCalled();
  });
});
