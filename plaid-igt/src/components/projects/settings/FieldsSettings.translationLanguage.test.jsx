import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// A translation field's language, for the models trained on it: picked in
// the Language column from a closed list, in place of the free-text box, on a
// field whose role is translation. A pick writes the confirmed language and
// `lang` in one save. Never prefilled from `lang`, and removed with the role.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

// Radix's Select does not open under jsdom: drawn as a native select with the
// same value and onValueChange.
vi.mock('@ui/components/ui/select', () => {
  const Select = ({ value, onValueChange, children }) => (
    <select value={value ?? ''} onChange={(e) => onValueChange(e.target.value)}>
      {/* No value: the placeholder, which this stand-in draws as an empty option. */}
      {value === undefined && <option value="" />}
      {children}
    </select>
  );
  return {
    Select,
    SelectContent: ({ children }) => children,
    SelectItem: ({ value, children }) => <option value={value}>{children}</option>,
    // The trigger is drawn as nothing, but hands its ref a stand-in that
    // records a focus, by its label.
    SelectTrigger: ({ ref, 'aria-label': label }) => {
      if (typeof ref === 'function') ref(trigger(label));
      return null;
    },
    SelectValue: () => null,
  };
});

const triggers = new Map();
const trigger = (label) => {
  if (!triggers.has(label)) triggers.set(label, { focus: vi.fn(), scrollIntoView: vi.fn() });
  return triggers.get(label);
};

const { FieldsSettings } = await import('./FieldsSettings.jsx');

const role = (r) => ({ plaid: { role: r } });
const layer = (id, name, igt = {}) => ({
  id,
  name,
  config: { igt: { scope: 'Sentence', ...igt } },
});
const project = () => ({
  id: 'p1',
  config: {},
  vocabs: [],
  textLayers: [
    {
      id: 'text',
      config: role('baseline'),
      tokenLayers: [
        {
          id: 'sent',
          config: role('sentence'),
          spanLayers: [
            layer('free', 'Libre', { sentenceRole: 'translation', lang: 'en' }),
            layer('trans', 'Translation'),
            layer('lit', 'Literal', { sentenceRole: 'literalTranslation', language: 'fr' }),
            layer('en', 'English', {
              sentenceRole: 'translation',
              language: 'pt-BR',
              lang: 'pt',
            }),
          ],
        },
        { id: 'word', config: role('word'), spanLayers: [] },
        { id: 'morph', config: role('morpheme'), spanLayers: [] },
      ],
    },
  ],
});

const fakeClient = () => {
  const writes = [];
  const bundle = () => ({
    tokenLayers: { setConfig: (...a) => writes.push(['tokenLayers.setConfig', ...a]) },
    spanLayers: {
      setConfig: (...a) => writes.push(['spanLayers.setConfig', ...a]),
      deleteConfig: (...a) => writes.push(['spanLayers.deleteConfig', ...a]),
      delete: (...a) => writes.push(['spanLayers.delete', ...a]),
    },
  });
  return {
    writes,
    projects: { get: async () => project() },
    ...bundle(),
    batched: async (fn) => {
      fn(bundle());
      return [];
    },
    query: async () => ({ results: [[0]] }),
  };
};

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const rowOf = (name) =>
  all(document.body, 'tbody tr').find(
    (tr) => tr.querySelector('td:nth-child(2)').textContent.trim() === name,
  );
// A field's Language cell: the picker (a select) or the free-text box.
const languageCell = (name) => rowOf(name).querySelector('td:nth-child(3)');
const languageOf = (name) => languageCell(name).querySelector('select');
const roleOf = (name) => rowOf(name).querySelector('td:nth-child(5) select');
const change = async (step, select, value) =>
  step(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });
const mount = async (client = fakeClient(), focusLanguage = null) => {
  const view = await renderComponent(
    <FieldsSettings
      project={project()}
      projectId="p1"
      client={client}
      focusLanguage={focusLanguage}
    />,
  );
  await view.step(async () => {});
  return view;
};

afterEach(() => {
  vi.clearAllMocks();
  triggers.clear();
});

describe("Settings > Fields > a translation field's language", () => {
  it('is a closed picker in the Language column, only for a field whose role is translation', async () => {
    const view = await mount();
    // A field named Translation with no role, and a literal translation,
    // keep the free-text box.
    expect(languageOf('Translation')).toBe(null);
    expect(languageCell('Translation').querySelector('input')).not.toBe(null);
    expect(languageCell('Literal').querySelector('input').value).toBe('');
    expect(languageCell('Libre').querySelector('input')).toBe(null);
    // Empty, though `lang` holds "en": that is not a confirmation.
    const picker = languageOf('Libre');
    expect(picker.value).toBe('');
    const options = [...picker.options].slice(1).map((o) => [o.value, o.textContent]);
    expect(options).toContainEqual(['en', 'English (en)']);
    expect(options).toContainEqual(['zh-Hant', 'Traditional Chinese (zh-Hant)']);
    expect(options.length).toBe(122);
    const names = options.map(([, text]) => text.replace(/ \([^)]*\)$/, ''));
    expect(names).toEqual([...names].sort(new Intl.Collator('en').compare));
    await view.unmount();
  });

  it('shows a confirmed tag the list lacks as it is, with None to clear it', async () => {
    const view = await mount();
    const picker = languageOf('English');
    expect(picker.value).toBe('pt-BR');
    expect(picker.options[picker.selectedIndex].textContent).toBe('Brazilian Portuguese (pt-BR)');
    expect(picker.options[0].textContent).toBe('None');
    await view.unmount();
  });

  it('writes the pick as the confirmed language and as lang, in one save', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await change(view.step, languageOf('Libre'), 'fr');
    expect(client.writes).toEqual([
      ['spanLayers.setConfig', 'free', 'igt', 'lang', 'fr', undefined, { expected: 'en' }],
      ['spanLayers.setConfig', 'free', 'igt', 'language', 'fr', undefined, {}],
    ]);
    await view.unmount();
  });

  it('clears the confirmed language and leaves lang', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await change(view.step, languageOf('English'), '__none__');
    expect(client.writes).toEqual([
      ['spanLayers.deleteConfig', 'en', 'igt', 'language', undefined, { expected: 'pt-BR' }],
    ]);
    await view.unmount();
  });

  it('removes the confirmed language with the role, and the box shows lang again', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await change(view.step, roleOf('English'), 'note');
    expect(client.writes).toEqual([
      [
        'spanLayers.setConfig',
        'en',
        'igt',
        'sentenceRole',
        'note',
        undefined,
        { expected: 'translation' },
      ],
      ['spanLayers.deleteConfig', 'en', 'igt', 'language', undefined, { expected: 'pt-BR' }],
    ]);
    expect(languageCell('English').querySelector('input').value).toBe('pt');
    await view.unmount();
  });

  it('offers an empty picker once a field becomes the translation', async () => {
    const view = await mount();
    await change(view.step, roleOf('Translation'), 'translation');
    expect(languageOf('Translation').value).toBe('');
    await view.unmount();
  });

  it('labels the picker as the training language, apart from an export tag, and shows a differing tag', async () => {
    const view = await mount();
    expect(languageCell('Libre').querySelector('span').textContent).toBe(
      'Training language. Export tag: en',
    );
    expect(languageCell('English').querySelector('span').textContent).toBe(
      'Training language. Export tag: pt',
    );
    expect(languageCell('Literal').querySelector('input').getAttribute('aria-label')).toBe(
      'Export tag of Sentence Literal',
    );
    expect(languageCell('Literal').querySelector('input').placeholder).toBe('Export tag');
    await view.unmount();
  });

  it("focuses the named field's picker on arrival from the Models page, once", async () => {
    const view = await mount(fakeClient(), 'English');
    const english = trigger('Training language of Sentence English');
    expect(english.focus).toHaveBeenCalledTimes(1);
    expect(trigger('Training language of Sentence Libre').focus).not.toHaveBeenCalled();
    await change(view.step, languageOf('Libre'), 'fr');
    expect(english.focus).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
