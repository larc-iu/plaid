import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The skipped list names one document per row and prints its reason verbatim,
// so a raw client message puts the request URL and the document id it carried
// in front of whoever ran the export. `humanizeError` is the one place an
// error becomes a sentence, and this row walked past it.

vi.mock('./ProjectTabs.jsx', () => ({ ProjectTabs: () => null }));
const unreachable = () =>
  Object.assign(
    new Error('HTTP 503 Service Unavailable at http://localhost:8085/api/v1/documents/d1'),
    { status: 503 },
  );
const loads = vi.hoisted(() => ({ delay: 0, live: 0, mostLive: 0, losses: null }));
const saved = vi.hoisted(() => []);
vi.mock('@ui/lib/download.js', async (actual) => ({
  ...(await actual()),
  saveBlob: (_blob, name) => saved.push(name),
}));
// The import stands in for the real one: it reports half and then all of
// each document written, waiting for the test to look after each report.
const imports = vi.hoisted(() => ({ configured: false, next: null, seen: [] }));
vi.mock('../../utils/udLayerUtils.js', async (actual) => {
  const real = await actual();
  return {
    ...real,
    getUdLayerInfo: (project) =>
      imports.configured ? { isConfigured: true } : real.getUdLayerInfo(project),
  };
});
vi.mock('../../domain/ConlluDocument.js', () => ({
  ConlluDocument: {
    importFromConllu: async (_client, _projectId, name, _text, _info, options) => {
      imports.seen.push(name);
      for (const within of [0.5, 1]) {
        options.onProgress(within);
        await new Promise((r) => (imports.next = r));
      }
      return { documentId: `id-${name}`, name, importWarnings: [] };
    },
    load: async (_client, { documentId }) => {
      const losses = loads.losses?.[documentId];
      if (losses) return { toConllu: () => '# newdoc id = d\n', conlluLosses: () => losses };
      loads.live += 1;
      loads.mostLive = Math.max(loads.mostLive, loads.live);
      await new Promise((r) => setTimeout(r, loads.delay));
      loads.live -= 1;
      throw unreachable();
    },
  },
}));
vi.mock('../../utils/feedback.jsx', async () => {
  const { humanizeError } = await import('@ui/lib/errors.js');
  return {
    notifySuccess: vi.fn(),
    notifyError: vi.fn(),
    notifyWarning: vi.fn(),
    humanizeError,
  };
});

const auth = vi.hoisted(() => ({
  getClient: vi.fn(),
  logout: vi.fn(),
  user: { id: 'u', isAdmin: true },
}));
// The page is plaid-ui's, which reads the session and shows its toasts
// through the package's own modules.
vi.mock('@ui/contexts/useAuth.js', () => ({ useAuth: () => auth }));
vi.mock('@ui/lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { ProjectImportExport } = await import('./ProjectImportExport.jsx');

const app = (
  <MemoryRouter initialEntries={['/projects/A/import-export']}>
    <Routes>
      <Route path="/projects/:projectId/import-export" element={<ProjectImportExport />} />
    </Routes>
  </MemoryRouter>
);

beforeEach(() => {
  auth.getClient.mockReturnValue({
    projects: {
      get: async () => ({ id: 'A', name: 'Ay', maintainers: ['u'], writers: [], readers: [] }),
      listDocuments: async () => [{ id: 'd1', name: 'Doc one' }],
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the skipped-document rows after an export', () => {
  it('say what went wrong without quoting the request', async () => {
    const view = await renderComponent(app);
    await view.step(settle);

    const button = [...view.container.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Export',
    );
    expect(button).not.toBe(undefined);
    await view.step(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await settle();
      await settle();
    });

    const row = view.container.querySelector('li')?.textContent ?? '';
    expect(row).toBe('Doc one: Failed to reach the server. Check your connection and try again.');
    await view.unmount();
  });
});

// The document's own Export tab names what its file leaves out. The project's
// export said nothing of it.
describe('a project export with sentences left out', () => {
  it('lists the documents whose files leave something out, and what', async () => {
    const docs = ['whole', 'part', 'many'].map((id) => ({ id, name: `Doc ${id}` }));
    auth.getClient.mockReturnValue({
      projects: {
        get: async () => ({ id: 'A', name: 'Ay', maintainers: ['u'], writers: [], readers: [] }),
        listDocuments: async () => docs,
      },
    });
    loads.losses = { whole: [], part: ['a'], many: ['b', 'c', 'd', 'e', 'f'] };
    const view = await renderComponent(app);
    await view.step(settle);
    const button = [...view.container.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Export',
    );
    await view.step(async () => {
      button.click();
      await vi.waitFor(() => expect(saved).toEqual(['Ay.zip']));
    });
    const said = view.container.querySelector('[data-tone="warning"]');
    expect(said.querySelector('p').textContent).toBe(
      '2 files cannot say everything their documents do',
    );
    expect([...said.querySelectorAll('li li')].map((li) => li.textContent)).toEqual([
      ...['a', 'b', 'c', 'd'],
      '2 more on its Export tab',
    ]);
    expect(said.textContent).not.toContain('Doc whole');
    loads.losses = null;
    await view.unmount();
  });
});

// The export reads with igt's bound: four documents at a time.
describe('the export reads', () => {
  it('four documents at a time', async () => {
    const docs = Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, name: `Doc ${i}` }));
    auth.getClient.mockReturnValue({
      projects: {
        get: async () => ({ id: 'A', name: 'Ay', maintainers: ['u'], writers: [], readers: [] }),
        listDocuments: async () => docs,
      },
    });
    Object.assign(loads, { delay: 5, live: 0, mostLive: 0 });
    const view = await renderComponent(app);
    await view.step(settle);
    const button = [...view.container.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Export',
    );
    await view.step(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(view.container.querySelectorAll('li').length).toBe(12);
    expect(loads.mostLive).toBe(4);
    loads.delay = 0;
    await view.unmount();
  });
});

// The project the beforeEach hands back has no layers, so the import card
// shows its "not set up" notice either way. What differs is who is offered the
// way out: a layer needs a maintainer, and a link a writer cannot follow
// lands them on a page that tells them so.
describe('the import card on a project with no UD layers', () => {
  const asRole = (role) => {
    auth.user = { id: 'u', isAdmin: false };
    auth.getClient.mockReturnValue({
      projects: {
        get: async () => ({
          id: 'A',
          name: 'Ay',
          maintainers: role === 'maintainer' ? ['u'] : [],
          writers: role === 'writer' ? ['u'] : [],
          readers: [],
        }),
        listDocuments: async () => [],
      },
    });
  };

  it('offers a maintainer the way to set them up', async () => {
    asRole('maintainer');
    const view = await renderComponent(app);
    await view.step(settle);
    const link = [...view.container.querySelectorAll('a')].find(
      (a) => a.textContent.trim() === 'Set it up',
    );
    expect(link).not.toBe(undefined);
    expect(link.getAttribute('href')).toBe('/projects/A/configuration');
    await view.unmount();
  });

  it('tells a writer who can, and offers no link', async () => {
    asRole('writer');
    const view = await renderComponent(app);
    await view.step(settle);
    expect(view.container.textContent).toContain('A project maintainer can set it up.');
    expect(
      [...view.container.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Set it up'),
    ).toBe(false);
    await view.unmount();
  });
});

// One file of two documents, each written in parts: the bar moves inside the
// file, across its documents and within each, and the line names the one
// importing.
describe('the import progress inside one file', () => {
  it('moves across the documents of a file and within each', async () => {
    imports.configured = true;
    imports.seen = [];
    const view = await renderComponent(app);
    await view.step(settle);
    const input = view.container.querySelector('input[type="file"]');
    const text = [
      '# newdoc id = first',
      '# text = a',
      '1\ta\ta\tX\t_\t_\t0\troot\t_\t_',
      '',
      '# newdoc id = second',
      '# text = b',
      '1\tb\tb\tX\t_\t_\t0\troot\t_\t_',
      '',
    ].join('\n');
    Object.defineProperty(input, 'files', {
      value: [new File([text], 'two.conllu')],
      configurable: true,
    });
    await view.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    const button = [...view.container.querySelectorAll('button')].find((b) =>
      b.textContent.trim().startsWith('Import ('),
    );
    await view.step(async () => {
      button.click();
      await settle();
    });
    const shown = [];
    for (let k = 0; k < 4; k++) {
      shown.push([
        document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'),
        [...document.body.querySelectorAll('p')].find((p) => p.textContent.startsWith('Document '))
          ?.textContent,
      ]);
      await view.step(async () => {
        imports.next();
        await settle();
      });
    }
    expect(imports.seen).toEqual(['first', 'second']);
    expect(shown).toEqual([
      ['25', 'Document 1 of 2: first'],
      ['50', 'Document 1 of 2: first'],
      ['75', 'Document 2 of 2: second'],
      ['100', 'Document 2 of 2: second'],
    ]);
    expect(view.container.textContent).toContain('Imported 2 of 2');
    imports.configured = false;
    await view.unmount();
  });
});
