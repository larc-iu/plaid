import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// A translation field's language, for the models trained on it: picked
// beside the field's role from a closed list, offered only for a field whose
// role is translation, with no default and nothing proposed from a name.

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
    SelectTrigger: () => null,
    SelectValue: () => null,
  };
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
            layer('free', 'Libre', { sentenceRole: 'translation' }),
            layer('trans', 'Translation'),
            layer('lit', 'Literal', { sentenceRole: 'literalTranslation', language: 'fr' }),
            layer('en', 'English', { sentenceRole: 'translation', language: 'pt-BR' }),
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

// The selects in a field's Role cell: its role, then its language.
const roleCell = (name) =>
  all(document.body, 'tbody tr')
    .find((tr) => tr.querySelector('td:nth-child(2)').textContent.trim() === name)
    .querySelector('td:nth-child(5)');
const languageOf = (name) => roleCell(name).querySelectorAll('select')[1] ?? null;

afterEach(() => vi.clearAllMocks());

describe('Settings > Fields > translation language', () => {
  it('is offered only for a field whose role is translation, with no default', async () => {
    const view = await renderComponent(
      <FieldsSettings project={project()} projectId="p1" client={fakeClient()} />,
    );
    await view.step(async () => {});
    // A field named Translation with no role gets no picker, nor does a
    // literal translation, whatever it stores.
    expect(languageOf('Translation')).toBe(null);
    expect(languageOf('Literal')).toBe(null);
    const picker = languageOf('Libre');
    expect(picker.value).toBe('');
    const options = [...picker.options].slice(1).map((o) => [o.value, o.textContent]);
    expect(options).toContainEqual(['en', 'English (en)']);
    expect(options).toContainEqual(['zh-Hant', 'Traditional Chinese (zh-Hant)']);
    expect(options.length).toBe(114);
    // Sorted by name.
    const names = options.map(([, text]) => text.replace(/ \([^)]*\)$/, ''));
    expect(names).toEqual([...names].sort(new Intl.Collator('en').compare));
    await view.unmount();
  });

  it('shows a stored tag the list lacks as it is', async () => {
    const view = await renderComponent(
      <FieldsSettings project={project()} projectId="p1" client={fakeClient()} />,
    );
    await view.step(async () => {});
    const picker = languageOf('English');
    expect(picker.value).toBe('pt-BR');
    expect(picker.options[picker.selectedIndex].textContent).toBe('Brazilian Portuguese (pt-BR)');
    await view.unmount();
  });

  it('writes the language picked on its own', async () => {
    const client = fakeClient();
    const view = await renderComponent(
      <FieldsSettings project={project()} projectId="p1" client={client} />,
    );
    await view.step(async () => {});
    const picker = languageOf('Libre');
    await view.step(async () => {
      picker.value = 'fr';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    });
    expect(client.writes).toEqual([
      ['spanLayers.setConfig', 'free', 'igt', 'language', 'fr', undefined, {}],
    ]);
    await view.unmount();
  });
});
