import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
}));

const { FieldsManager } = await import('./FieldsManager');
const { fieldChange } = await import('../../../domain/fieldChange.js');
const { fieldKey } = await import('@/domain/fieldNames');
const { hasUnsavedDraft } = await import('@ui/hooks/useUnsavedDraft.js');
const { notifyError } = await import('@/utils/feedback');

// A change made while a save, a move or the count of annotated words is still
// out must reach the store, and nothing the user left alone may be removed.

const typeInto = (input, text) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const leave = (el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
const byLabel = (label) => document.querySelector(`[aria-label="${label}"]`);
const button = (label) => all(document, 'button').find((b) => b.textContent.trim() === label);
const nameBox = () => document.querySelector('input[placeholder="Enter field name"]');

const SCOPES = ['Word', 'Sentence', 'Morpheme'];
const EXPLICIT = {
  mode: 'explicit-list',
  unicodePunctuationExceptions: [],
  explicitIgnoredTokens: ['.'],
};

// The settings page over a store that writes, as saveFields does, only what
// differs from `previous`, and reads back word, sentence, then morpheme
// fields. A request goes out when `next()` lets it.
const mountPage = async (fields, { count, refuse = () => false } = {}) => {
  const store = { fields, ignoredTokens: EXPLICIT };
  const waiting = [];
  const turn = () => new Promise((go) => waiting.push(go));
  let reload;
  const onSaveChanges = async (data) => {
    await turn();
    if (refuse(data)) throw new Error('refused');
    const change = fieldChange(data);
    const gone = new Set(change.removed.map(fieldKey));
    store.fields = store.fields.filter((f) => !gone.has(fieldKey(f)));
    for (const key of ['tagset', 'lang']) {
      for (const f of change[key]) {
        store.fields = store.fields.map((s) =>
          fieldKey(s) === fieldKey(f) ? { ...s, [key]: f[key] } : s,
        );
      }
    }
    store.fields = [...store.fields, ...change.added];
    if (change.ignoredTokens) store.ignoredTokens = data.ignoredTokens;
    reload();
  };
  const onMoveField = async (field, direction) => {
    await turn();
    const i = store.fields.findIndex((f) => fieldKey(f) === fieldKey(field));
    const next = [...store.fields];
    next.splice(i + (direction === 'up' ? -1 : 1), 0, ...next.splice(i, 1));
    store.fields = next;
    reload();
  };
  const Page = () => {
    const read = () => ({
      ignoredTokens: store.ignoredTokens,
      fields: SCOPES.flatMap((s) => store.fields.filter((f) => f.scope === s)),
    });
    const [data, setData] = useState(read);
    reload = () => setData(read());
    return (
      <FieldsManager
        initialData={data}
        onSaveChanges={onSaveChanges}
        onMoveField={onMoveField}
        onCountHiddenWords={count}
        tagsetNames={['POS', 'PSO']}
        onError={() => {}}
        projectId="p1"
      />
    );
  };
  const view = await renderComponent(<Page />);
  const next = () =>
    view.step(async () => {
      waiting.shift()?.();
      await settle();
    });
  const add = async (name) => {
    await view.step(() => typeInto(nameBox(), name));
    await view.step(async () => button('Add field').click());
  };
  const setLang = async (label, lang) => {
    const box = byLabel(`Language of ${label}`);
    await view.step(() => typeInto(box, lang));
    await view.step(async () => leave(box));
  };
  const names = () =>
    all(view.container, 'tbody tr').map((tr) => tr.querySelectorAll('td')[1].textContent);
  return { ...view, store, next, add, setLang, names, reload: () => reload(), waiting };
};

const word = (name, more = {}) => ({ name, scope: 'Word', isCustom: true, ...more });
const stored = (page) => page.store.fields.map((f) => f.name);

afterEach(() => vi.clearAllMocks());

describe('the fields table while requests are out', () => {
  it('keeps a field added while the words an ignored-tokens change hides are counted', async () => {
    let counted;
    const page = await mountPage([word('Gloss')], {
      count: () => new Promise((r) => (counted = r)),
    });
    const box = () => document.querySelector('input[placeholder^="Separate with commas"]');
    await page.step(() => typeInto(box(), '., ;'));
    await page.step(async () => leave(box()));
    await page.add('Note');
    await page.next();
    await page.step(async () => {
      counted(0);
      await settle();
    });
    await page.next();
    expect(stored(page)).toEqual(['Gloss', 'Note']);
    expect(page.store.ignoredTokens.explicitIgnoredTokens).toEqual(['.', ';']);
    expect(page.names()).toEqual(['Gloss', 'Note']);
    await page.unmount();
  });

  it('stores three Word fields added one after another in a project with other scopes', async () => {
    const page = await mountPage([
      word('Gloss'),
      { name: 'Free', scope: 'Sentence' },
      { name: 'Morph', scope: 'Morpheme' },
    ]);
    await page.add('A');
    await page.add('B');
    await page.next();
    expect(page.names()).toContain('B');
    await page.add('C');
    await page.next();
    await page.next();
    expect(stored(page)).toEqual(['Gloss', 'Free', 'Morph', 'A', 'B', 'C']);
    expect(page.names()).toEqual(['Gloss', 'A', 'B', 'C', 'Morph', 'Free']);
    await page.unmount();
  });

  it('keeps a language set while a move is out, and the next save leaves it alone', async () => {
    const page = await mountPage([word('A'), word('B'), word('C')]);
    await page.step(async () => byLabel('Move Word A down').click());
    await page.setLang('Word B', 'fr');
    await page.next(); // the move
    expect(byLabel('Language of Word B').value).toBe('fr');
    await page.next(); // B's language
    await page.setLang('Word C', 'de');
    await page.next();
    expect(page.store.fields.map((f) => [f.name, f.lang ?? null])).toEqual([
      ['B', 'fr'],
      ['A', null],
      ['C', 'de'],
    ]);
    await page.unmount();
  });

  it('takes in a change made elsewhere that gives back what this page last saved', async () => {
    const page = await mountPage([word('A', { tagset: 'POS' })]);
    await page.setLang('Word A', 'fr');
    await page.next();
    for (const tagset of ['PSO', 'POS']) {
      page.store.fields = page.store.fields.map((f) => ({ ...f, tagset }));
      await page.step(async () => page.reload());
      expect(page.container.querySelector('tbody').textContent).toContain(tagset);
    }
    await page.unmount();
  });

  it('a refused Add leaves the next name being typed', async () => {
    const page = await mountPage([word('A')], { refuse: () => true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await page.add('Note');
    await page.step(() => typeInto(nameBox(), 'Rem'));
    await page.next();
    expect(nameBox().value).toBe('Rem');
    await page.unmount();
  });
});

describe('leaving with a change of the ignored tokens', () => {
  const box = () => document.querySelector('input[placeholder^="Separate with commas"]');

  it('asks while the change waits for Save', async () => {
    const page = await mountPage([word('A')], { count: async () => 4 });
    await page.step(() => typeInto(box(), '., uh'));
    await page.step(async () => {
      leave(box());
      await settle();
    });
    expect(hasUnsavedDraft()).toBe('The change to the ignored tokens');
    await page.unmount();
    expect(hasUnsavedDraft()).toBe(null);
  });

  it('says that a list was not saved when the screen went before it was counted', async () => {
    const page = await mountPage([word('A')], { count: async () => 4 });
    await page.step(() => typeInto(box(), '., uh'));
    await page.unmount();
    await settle();
    expect(notifyError).toHaveBeenCalledWith(
      'Not saved. This change hides the annotations on 4 words.',
      'Ignored tokens',
    );
    expect(page.store.ignoredTokens).toEqual(EXPLICIT);
  });
});
