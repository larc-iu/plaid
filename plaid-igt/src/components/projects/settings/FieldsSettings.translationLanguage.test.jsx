import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';

// A translation field's language, for the models trained on it: typed in the
// Language column like every field's, on a field whose role is translation.
// What is typed (or picked from the suggestions) is written as the confirmed
// language and `lang` in one save, and kept as typed. Never prefilled from
// `lang`, and removed with the role.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

// Radix's Select (the Role column's) does not open under jsdom: drawn as a
// native select with the same value and onValueChange.
vi.mock('@ui/components/ui/select', () => {
  const Select = ({ value, onValueChange, children }) => (
    <select value={value ?? ''} onChange={(e) => onValueChange(e.target.value)}>
      {value === undefined && <option value="" />}
      {children}
    </select>
  );
  return {
    Select,
    SelectContent: ({ children }) => children,
    SelectItem: ({ value, children }) => <option value={value}>{children}</option>,
    SelectTrigger: () => null,
    SelectValue: () => null,
  };
});

// A small table in place of Glottolog's, loaded as the real one is.
vi.mock('@/domain/languageTable', async (importOriginal) => {
  const actual = await importOriginal();
  const rows = actual.parseLanguageTable(
    ['English\teng\tstan1293', 'French\tfra\tstan1290', 'Kati\t\tkati1270'].join('\n'),
  );
  return { ...actual, loadLanguageTable: async () => rows };
});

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
// A field's Language cell and its box.
const languageCell = (name) => rowOf(name).querySelector('td:nth-child(3)');
const languageOf = (name) => languageCell(name).querySelector('input');
const roleOf = (name) => rowOf(name).querySelector('td:nth-child(5) select');
const change = async (step, select, value) =>
  step(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });
const typeInto = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const leave = async (step, input) =>
  step(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('blur'));
    await settle();
  });
const type = async (step, input, value) =>
  step(async () => {
    input.focus();
    typeInto(input, value);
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
});

describe("Settings > Fields > a translation field's language", () => {
  it('is a typed box like every field, empty until confirmed though lang holds a tag', async () => {
    const view = await mount();
    expect(languageCell('Libre').querySelector('select')).toBe(null);
    // Empty, though `lang` holds "en": that is not a confirmation.
    expect(languageOf('Libre').value).toBe('');
    expect(languageOf('Libre').getAttribute('aria-label')).toBe(
      'Training language of Sentence Libre',
    );
    expect(languageOf('English').value).toBe('pt-BR');
    expect(languageOf('Literal').getAttribute('aria-label')).toBe('Language of Sentence Literal');
    await view.unmount();
  });

  it('writes what is typed, as typed, as the confirmed language and as lang, in one save', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await type(view.step, languageOf('Libre'), 'xyz-Qaaa');
    await leave(view.step, languageOf('Libre'));
    expect(client.writes).toEqual([
      ['spanLayers.setConfig', 'free', 'igt', 'lang', 'xyz-Qaaa', undefined, { expected: 'en' }],
      ['spanLayers.setConfig', 'free', 'igt', 'language', 'xyz-Qaaa', undefined, {}],
    ]);
    await view.unmount();
  });

  it('suggests languages by name and writes the ISO 639-3 code of the one picked', async () => {
    const client = fakeClient();
    const view = await mount(client);
    const box = languageOf('Libre');
    await type(view.step, box, 'fren');
    const options = all(document.body, '[role="option"]').map((o) => o.textContent);
    expect(options).toEqual(['French · fra · stan1290']);
    await view.step(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await settle();
    });
    await view.step(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await settle();
    });
    expect(client.writes).toEqual([
      ['spanLayers.setConfig', 'free', 'igt', 'lang', 'fra', undefined, { expected: 'en' }],
      ['spanLayers.setConfig', 'free', 'igt', 'language', 'fra', undefined, {}],
    ]);
    await view.unmount();
  });

  it('shows the name of a code the table knows under the box', async () => {
    const view = await mount();
    await type(view.step, languageOf('Libre'), 'eng');
    expect(languageCell('Libre').querySelector('[data-testid="language-name"]').textContent).toBe(
      'English',
    );
    // A tag the table lacks shows as it is, with no name and no warning.
    expect(languageCell('English').querySelector('[data-testid="language-name"]')).toBe(null);
    await view.unmount();
  });

  it('clears the confirmed language and leaves lang', async () => {
    const client = fakeClient();
    const view = await mount(client);
    await type(view.step, languageOf('English'), '');
    await leave(view.step, languageOf('English'));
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
    expect(languageOf('English').value).toBe('pt');
    await view.unmount();
  });

  it('offers an empty box once a field becomes the translation', async () => {
    const view = await mount();
    await change(view.step, roleOf('Translation'), 'translation');
    expect(languageOf('Translation').value).toBe('');
    await view.unmount();
  });

  it('labels the box as the training language and shows a differing export tag', async () => {
    const view = await mount();
    expect(texts(languageCell('Libre'), 'span')).toContain('Training language. Export tag: en');
    expect(texts(languageCell('English'), 'span')).toContain('Training language. Export tag: pt');
    await view.unmount();
  });

  it("focuses the named field's box on arrival from the Models page", async () => {
    const view = await mount(fakeClient(), 'English');
    expect(document.activeElement).toBe(languageOf('English'));
    await view.unmount();
  });
});
