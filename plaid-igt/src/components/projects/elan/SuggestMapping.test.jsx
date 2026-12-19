import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';

// Suggest a mapping on the Add documents from Praat or subtitles screen: drawn only with an assistant
// online that takes the fill request, it sends the tiers and the table's
// choices, puts the answer's valid rows on the table, says why, and leaves
// the table as it was, with one line, when the answer holds nothing valid or
// the request fails. Nothing is imported: Import stays the person's.

const requests = vi.hoisted(() => ({ list: [], answer: null, fail: null, pending: null }));
const services = vi.hoisted(() => ({ list: [] }));
const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: { get: async () => ({ id: 'p1', name: 'Corpus' }) },
    messages: {
      discoverServices: async () => services.list,
      requestService: (projectId, serviceId, data, ...rest) => {
        requests.list.push({ projectId, serviceId, data, opts: rest[3] });
        if (requests.pending) return requests.pending;
        if (requests.fail) return Promise.reject(requests.fail);
        return Promise.resolve({ kind: 'filled', answer: JSON.stringify(requests.answer) });
      },
    },
  },
  user: { id: 'u', isAdmin: true },
}));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
vi.mock('@/utils/feedback', () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e?.message ?? e),
}));
vi.mock('../useMaintainersOnly.js', () => ({ useMaintainersOnly: () => true }));
vi.mock('../../../import/stamps', async (real) => ({
  ...(await real()),
  priorImports: async () => ({ find: () => null }),
  rereadPriorImports: () => {},
}));
vi.mock('../../../domain/fieldInventory', () => ({
  existingFields: () => ({
    Sentence: [{ id: 'f1', name: 'Translation' }],
    Word: [{ id: 'f2', name: 'Gloss' }],
    Morpheme: [],
  }),
}));
vi.mock('../../../export/exportLayers', () => ({
  discoverExportLayers: () => ({ fieldLangs: {} }),
}));
vi.mock('@/domain/igtConfig', async (real) => ({ ...(await real()), readImportState: () => null }));
vi.mock('@/utils/tokenizationUtils', async (real) => ({
  ...(await real()),
  getIgnoredTokensConfig: () => undefined,
}));

const { ImportElanDocuments } = await import('../ImportElanDocuments.jsx');

// One Praat file: the sentences "tx", a free translation "ft" on the same
// interval, and a "note" tier on it too. A TextGrid states no hierarchy, so
// ft and note are read under tx, and all three wait to be chosen.
const GRID = [
  'File type = "ooTextFile"',
  'Object class = "TextGrid"',
  '0',
  '0.9',
  '<exists>',
  '3',
  ...[
    ['tx', 'hola amigos'],
    ['ft', 'hello friends'],
    ['note', 'said fast'],
  ].flatMap(([name, text]) => [
    '"IntervalTier"',
    `"${name}"`,
    '0',
    '0.9',
    '1',
    '0',
    '0.9',
    `"${text}"`,
  ]),
].join('\n');

const ASSISTANT = (id, extras = {}) => ({
  serviceId: id,
  online: true,
  extras: { tasks: ['assist'], app: 'igt', record: 4, fill: 1, ...extras },
});

let view;
beforeEach(() => {
  serviceCache.clear();
  requests.list = [];
  requests.answer = null;
  requests.fail = null;
  requests.pending = null;
  services.list = [];
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const text = () => view.container.textContent;
const buttonNamed = (name) =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const suggestButton = () => buttonNamed('Suggest a mapping');
const rolesShown = () =>
  [...view.container.querySelectorAll('button[role="combobox"]')].map((b) => b.textContent.trim());

const open = async (files = [new File([GRID], 'a.TextGrid')]) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/import-praat-subtitles']}>
      <Routes>
        <Route
          path="/projects/:projectId/import-praat-subtitles"
          element={<ImportElanDocuments />}
        />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !text().includes('Tiers'); i += 1) await settle();
  });
};

const press = async () =>
  view.step(async () => {
    suggestButton().click();
    await settle();
  });

describe('Suggest a mapping', () => {
  it('is not drawn with no assistant online, nor with one that does not fill', async () => {
    await open();
    expect(suggestButton()).toBeUndefined();
    await view.unmount();
    serviceCache.clear();
    services.list = [ASSISTANT('igt:assist:a', { fill: undefined })];
    await open();
    expect(suggestButton()).toBeUndefined();
    // The tiers wait to be chosen.
    expect(text()).toContain('3 tiers to choose.');
    expect(buttonNamed('Import').disabled).toBe(true);
  });

  it('asks the first assistant by id for the tiers and the table’s choices, then fills the rows', async () => {
    services.list = [ASSISTANT('igt:assist:b'), ASSISTANT('igt:assist:a')];
    await open();
    // Nothing guessed: every tier waits to be chosen.
    expect(rolesShown()).toEqual(['Choose', 'Choose', 'Choose']);
    const before = rolesShown();
    requests.answer = {
      rows: [
        { tier: 't1', role: 'utterance' },
        { tier: 't2', role: 'sentenceField', field: 'Translation' },
        { tier: 't3', role: 'off' },
        { tier: 't9', role: 'word' },
        { tier: 't2', role: 'off' },
        { tier: 't1', role: 'speaker' },
      ],
      why: 'ft holds English translations of tx.',
    };
    await press();
    const [req] = requests.list;
    expect(req.serviceId).toBe('igt:assist:a');
    expect(req.projectId).toBe('p1');
    expect(req.data.op).toBe('fill');
    expect(req.opts.noOperation).toBe(true);
    const data = JSON.parse(req.data.data);
    expect(data.tiers.map((tier) => [tier.id, tier.name, tier.parent])).toEqual([
      ['t1', 'tx', null],
      ['t2', 'ft', null],
      ['t3', 'note', null],
    ]);
    expect(data.tiers[0]).toMatchObject({
      type: 'TextGrid',
      participants: [],
      annotators: [],
      annotations: 1,
      sample: ['hola amigos'],
    });
    expect(data.fields.Sentence).toEqual(['Translation']);
    expect(data.roles.map((r) => r.value)).toContain('sentenceField');
    expect(JSON.parse(req.data.schema).properties.rows.items.properties.tier.enum).toEqual([
      't1',
      't2',
      't3',
    ]);
    // The answer's valid rows are on the table: note is off, ft names the
    // project's Translation field, and the reason is shown.
    expect(before).not.toEqual(rolesShown());
    expect(rolesShown()).toEqual(['Sentences', 'Translation', 'Sentence field', 'Don’t import']);
    expect(text()).toContain('ft holds English translations of tx.');
    expect(text()).not.toContain('No mapping was suggested.');
    // Every row stays editable, and nothing was imported.
    expect(
      [...view.container.querySelectorAll('button[role="combobox"]')].every((b) => !b.disabled),
    ).toBe(true);
    expect(buttonNamed('Import').disabled).toBe(false);
    expect(text()).not.toContain('Import complete');
  });

  it('leaves the table as it was, with one line, when no row of the answer is valid', async () => {
    services.list = [ASSISTANT('igt:assist:a')];
    await open();
    const before = rolesShown();
    requests.answer = {
      rows: [
        { tier: 't7', role: 'utterance' },
        { tier: 't1', role: 'x' },
      ],
      why: 'A reason never shown.',
    };
    await press();
    expect(rolesShown()).toEqual(before);
    expect(text()).toContain('No mapping was suggested.');
    expect(text()).not.toContain('A reason never shown.');
  });

  it('leaves the table as it was, with one line, when the request fails', async () => {
    services.list = [ASSISTANT('igt:assist:a')];
    await open();
    const before = rolesShown();
    requests.fail = new Error('The assistant gave no answer.');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await press();
    expect(rolesShown()).toEqual(before);
    expect(text()).toContain('No mapping was suggested.');
  });

  it('is busy while the answer is out', async () => {
    services.list = [ASSISTANT('igt:assist:a')];
    await open();
    let answer;
    requests.pending = new Promise((resolve) => (answer = resolve));
    await press();
    expect(suggestButton().disabled).toBe(true);
    expect(suggestButton().getAttribute('aria-busy')).toBe('true');
    await view.step(async () => {
      answer({
        kind: 'filled',
        answer: JSON.stringify({ rows: [{ tier: 't3', role: 'off' }], why: '' }),
      });
      await settle();
    });
    expect(suggestButton().disabled).toBe(false);
    expect(suggestButton().getAttribute('aria-busy')).toBe(null);
    expect(rolesShown()).toContain('Don’t import');
  });

  // The answer to a table that changed while it was out is dropped whole.
  const waitThen = async (change) => {
    let answer;
    requests.pending = new Promise((resolve) => (answer = resolve));
    await press();
    await view.step(async () => {
      await change();
      await settle();
    });
    const before = rolesShown();
    await view.step(async () => {
      answer({
        kind: 'filled',
        answer: JSON.stringify({
          rows: [
            { tier: 't2', role: 'off' },
            { tier: 't3', role: 'off' },
          ],
          why: 'A reason never shown.',
        }),
      });
      await settle();
    });
    expect(rolesShown()).toEqual(before);
    expect(rolesShown()).not.toContain('Don’t import');
    expect(text()).toContain('No mapping was suggested.');
    expect(text()).not.toContain('A reason never shown.');
  };

  it('drops the answer when the files change while it is out', async () => {
    services.list = [ASSISTANT('igt:assist:a')];
    await open([new File([GRID], 'a.TextGrid'), new File([GRID], 'b.TextGrid')]);
    await waitThen(async () =>
      [...view.container.querySelectorAll('button')]
        .find((b) => b.getAttribute('aria-label') === 'Remove b.TextGrid')
        .click(),
    );
  });

  it('drops the answer when a row is changed by hand while it is out', async () => {
    services.list = [ASSISTANT('igt:assist:a')];
    await open();
    // A first answer gives tx the sentences and ft a field, with a name box.
    requests.answer = {
      rows: [
        { tier: 't1', role: 'utterance' },
        { tier: 't2', role: 'sentenceField' },
      ],
      why: '',
    };
    await press();
    await waitThen(async () => {
      const box = view.container.querySelector('input[aria-label="New field name for ft"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setValue.call(box, 'Free translation');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(view.container.querySelector('input[aria-label="New field name for ft"]').value).toBe(
      'Free translation',
    );
  });

  it('shows the operator’s disclosure beside the button, only when there is one', async () => {
    services.list = [ASSISTANT('igt:assist:a')];
    await open();
    const about = () => view.container.querySelector('button[title="About this assistant"]');
    expect(about()).toBe(null);
    await view.unmount();
    serviceCache.clear();
    services.list = [ASSISTANT('igt:assist:a', { disclosure: 'Runs on a university server.' })];
    await open();
    expect(about()).not.toBe(null);
    expect(suggestButton().parentElement.contains(about())).toBe(true);
  });
});
