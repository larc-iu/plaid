import { useRef } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';

// One route component serves every project id, so walking from A to B keeps
// this screen mounted and starts a second load without ending the first.
// Nothing orders them, and the Settings panel below takes LAYER IDS off the
// project it is handed: A landing last would put A's layers under a Save the
// reader makes on B.

// Every render of the list, with the project it was drawn for: the frame that
// carries the new id with the old rows is the one under test, and it is gone
// again before any effect has run.
const listed = vi.hoisted(() => []);
// The list counts words on the layer named after the project it was drawn
// for, so the list says which project it was handed.
vi.mock('../../../../plaid-convert/src/igt/domain/layerInfo.js', () => ({
  getIgtLayerInfo: (project) => ({
    primaryTokenLayer: { id: project?.id },
    sentenceTokenLayer: { id: 'sentences' },
    spanLayers: { word: [], morpheme: [], sentence: [], ...project?.fields },
  }),
}));
// The real list draws its rows under a TooltipProvider, as the stand-in does.
const { TooltipProvider } = await import('@ui/components/ui/tooltip');
vi.mock('@ui/components/shared/ProjectDocumentsList.jsx', () => ({
  ProjectDocumentsList: ({ documents, projectId, wordLayerId, actions, nameMark, progress }) => {
    listed.push({ projectId, of: wordLayerId, ids: documents.map((d) => d.id).join(',') });
    listed.progress = progress;
    return (
      <>
        <div data-testid="docs">{documents.map((d) => d.id).join(',')}</div>
        <div data-testid="docs-actions">{actions}</div>
        <TooltipProvider>
          <ul data-testid="docs-marks">
            {documents.map((d) => (
              <li key={d.id} data-doc={d.id}>
                {nameMark?.(d)}
              </li>
            ))}
          </ul>
        </TooltipProvider>
      </>
    );
  },
}));
vi.mock('./search/ProjectSearch.jsx', () => ({ ProjectSearch: () => null }));
// The settings panel is only a stand-in that hands the test what it was given.
const panel = vi.hoisted(() => ({ props: null }));
vi.mock('./ProjectSettingsPanel', () => ({
  ProjectSettingsPanel: (props) => {
    panel.props = props;
    return null;
  },
}));
vi.mock('@/hooks/useCompose', () => ({ useComposeProject: () => {} }));
// Whether an assistant is online for the project, as discovery answers.
const assistant = vi.hoisted(() => ({ available: false, opened: 0 }));
vi.mock('@ui/components/assistant/useAssistantAvailable.js', () => ({
  useAssistantAvailable: () => assistant.available,
}));
vi.mock('@ui/components/assistant/subject.js', () => ({
  useAssistantSubject: () => {},
  useAskAssistant: () => () => {},
  useOpenAssistant: () => () => assistant.opened++,
  useStartConversation: () => () => {},
}));
vi.mock('./assistant/adapter.js', () => ({ IGT_ASSISTANT: { app: 'plaid-igt-agent' } }));
// The job screens are stand-ins that say what they were handed.
vi.mock('./jobs/JobPage.jsx', () => ({
  JobPage: ({ jobId }) => {
    const openedFor = useRef(jobId);
    return (
      <div data-testid="job-page" data-opened-for={openedFor.current}>
        {jobId}
      </div>
    );
  },
}));
vi.mock('./jobs/ProjectJobs.jsx', () => ({
  ProjectJobs: ({ actions }) => <div data-testid="jobs-tab">{actions || 'no actions'}</div>,
}));

const auth = vi.hoisted(() => ({
  client: null,
  getClient: () => auth.client,
  user: { id: 'u', isAdmin: true },
  logout: vi.fn(),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
// The shared tab strip asks the package's own hook.
vi.mock('@ui/contexts/useAuth.js', () => ({ useAuth: () => auth }));

vi.mock('@ui/lib/notify.js', async (original) => ({
  ...(await original()),
  notifyError: vi.fn(),
}));

// The project's services, as discovery answers: a model server's control
// service when `modelServer` is set.
const discovery = vi.hoisted(() => ({ modelServer: false, asked: 0 }));
const discoverServices = async () => {
  discovery.asked++;
  return discovery.modelServer ? [{ serviceId: 'trained-models', extras: { host: 1 } }] : [];
};

const { ProjectDetail } = await import('./ProjectDetail.jsx');
const { notifyError } = await import('@ui/lib/notify.js');
const { NOT_A_MAINTAINER } = await import('@ui/hooks/useManagedProject.js');

const PROJECTS = {
  A: { id: 'A', name: 'Ayvale', config: { igt: { initialized: true } } },
  B: { id: 'B', name: 'Beeworth', config: { igt: { initialized: true } } },
};

// One deferred project read per id. The document list answers at once, with a
// row named after its project, so a list from the project the reader left is
// recognizable.
const deferred = () => {
  const pending = new Map();
  return {
    settle: (id) => pending.get(id)(PROJECTS[id]),
    settleWith: (id, project) => pending.get(id)(project),
    client: {
      projects: {
        get: (id) => new Promise((resolve) => pending.set(id, resolve)),
        listDocuments: async (id) => [{ id: `${id}-doc`, name: `${id} doc` }],
      },
      messages: { discoverServices },
    },
  };
};

let go;

const Nav = () => {
  go = useNavigate();
  return null;
};

const app = (
  <MemoryRouter initialEntries={['/projects/A']}>
    <Nav />
    <Routes>
      <Route path="/projects/:projectId" element={<ProjectDetail />} />
    </Routes>
  </MemoryRouter>
);

const heading = (container) => container.querySelector('h1')?.textContent ?? '';
const docs = (container) => container.querySelector('[data-testid="docs"]')?.textContent ?? '';

// The list is given a column a field switched on in Settings, and the read of
// its numbers, which asks only when the list does.
describe('the fields whose progress the document list shows', () => {
  const field = (id, name, scope, inList) => ({
    id,
    name,
    config: { igt: { scope, ...(inList ? { inList } : {}) } },
  });
  const open = async (fields, client = {}) => {
    const d = deferred();
    auth.client = { ...d.client, ...client };
    const view = await renderComponent(app);
    await view.step(async () => d.settleWith('A', { ...PROJECTS.A, fields }));
    return view;
  };

  it('are none until one is switched on', async () => {
    const view = await open({ word: [field('w', 'Gloss', 'Word')] });
    expect(listed.progress.columns).toEqual([]);
    await view.unmount();
  });

  it('are headed by scope and name, and say what is counted', async () => {
    const countMatching = vi.fn(async () => ({ results: [['sentences', 'A-doc', 3]] }));
    const countFilled = vi.fn(async (ids) => ({
      results: ids.includes('s') ? [['s', 'A-doc', null, null, 2]] : [],
    }));
    const view = await open(
      {
        word: [field('w', 'Gloss', 'Word', true), field('v', 'POS', 'Word')],
        sentence: [field('s', 'Gloss', 'Sentence', true)],
      },
      { tokenLayers: { countMatching }, spanLayers: { countFilled } },
    );
    expect(listed.progress.columns).toEqual([
      {
        id: 'w',
        label: 'Word Gloss',
        title:
          'Words with a value, out of all words. A value a machine made counts once it is confirmed.',
      },
      {
        id: 's',
        label: 'Sentence Gloss',
        title:
          'Sentences with a value, out of all sentences. A value a machine made counts once it is confirmed.',
      },
    ]);
    expect(countFilled).not.toHaveBeenCalled();
    const numbers = await listed.progress.read();
    expect(numbers['A-doc'][1]).toEqual({ filled: 2, total: 3 });
    await view.unmount();
  });
});

describe('the project screen when the reader walks to another project', () => {
  it('keeps the project it was last asked for, however late the other answers', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(app);

    await view.step(() => go('/projects/B'));
    await view.step(async () => d.settle('B'));
    await view.step(async () => d.settle('A'));

    expect(heading(view.container)).toBe('Beeworth');
    await view.unmount();
  });

  it('shows the newest project even when the abandoned one answers first', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(app);

    await view.step(() => go('/projects/B'));
    await view.step(async () => d.settle('A'));
    expect(heading(view.container)).not.toBe('Ayvale');

    await view.step(async () => d.settle('B'));
    expect(heading(view.container)).toBe('Beeworth');
    await view.unmount();
  });

  // The rows are part of the project, and state set in an effect lands a frame
  // late: the render that first carries B's id still had A's rows in hand.
  it('never lists the documents of the project the reader left', async () => {
    const d = deferred();
    auth.client = d.client;
    listed.length = 0;
    const view = await renderComponent(app);
    await view.step(async () => d.settle('A'));
    expect(docs(view.container)).toBe('A-doc');

    await view.step(() => go('/projects/B'));
    await view.step(async () => d.settle('B'));
    expect(docs(view.container)).toBe('B-doc');

    const wrong = listed.filter((r) => r.ids && !r.ids.startsWith(r.projectId));
    expect(wrong).toEqual([]);
    await view.unmount();
  });

  // The same frame hands every tab the project itself, and Settings takes
  // layer ids off it: a tab must never be drawn for B with A in hand.
  it('never hands a tab the project the reader left', async () => {
    const d = deferred();
    auth.client = d.client;
    listed.length = 0;
    const view = await renderComponent(app);
    await view.step(async () => d.settle('A'));

    await view.step(() => go('/projects/B'));
    expect(heading(view.container)).not.toBe('Ayvale');
    await view.step(async () => d.settle('B'));
    expect(heading(view.container)).toBe('Beeworth');

    expect(listed.filter((r) => r.of !== r.projectId)).toEqual([]);
    await view.unmount();
  });

  it('shows what the one project it was asked for said', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(app);
    await view.step(async () => d.settle('A'));
    expect(heading(view.container)).toBe('Ayvale');
    await view.unmount();
  });
});

// The page wears the shared project tab strip: breadcrumb, a heading naming the
// project, and text tabs that are links, with the active one read off `?tab=`
// or the settings path by this page and handed to the strip.
describe('the project page header', () => {
  const at = (path) => (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectDetail />} />
        <Route path="/projects/:projectId/general" element={<ProjectDetail />} />
      </Routes>
    </MemoryRouter>
  );
  const tabs = (container) =>
    [...container.querySelectorAll('[role="tab"]')].map((t) => ({
      name: t.textContent,
      href: t.getAttribute('href'),
      active: t.getAttribute('data-state') === 'active',
      icon: !!t.querySelector('svg'),
    }));

  it('names the project, trails back to Projects, and draws text tabs as links', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(at('/projects/A?tab=search'));
    await view.step(async () => d.settle('A'));

    expect(heading(view.container)).toBe('Ayvale');
    const crumb = view.container.querySelector('nav[aria-label="Breadcrumb"]');
    expect(crumb.querySelector('a').getAttribute('href')).toBe('/projects');
    expect(crumb.textContent).not.toContain('Ayvale');

    const drawn = tabs(view.container);
    expect(drawn.map((t) => t.name)).toEqual(['Documents', 'Search', 'Export', 'Settings']);
    expect(drawn.some((t) => t.icon)).toBe(false);
    expect(drawn.find((t) => t.active).name).toBe('Search');
    expect(drawn.find((t) => t.name === 'Settings').href).toBe('/projects/A/general');
    expect(drawn.find((t) => t.name === 'Export').href).toBe('/projects/A/export');

    // The occasional tabs wait under More, each a link.
    const more = view.container.querySelector('[data-testid="tab-row-more"]');
    await view.step(() =>
      more.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })),
    );
    const items = [...document.body.querySelectorAll('[role="menuitem"]')];
    expect(items.map((i) => [i.textContent, i.getAttribute('href')])).toEqual([
      ['Guidelines', '/projects/A?tab=guidelines'],
      ['Files', '/projects/A?tab=files'],
      ['Grammar notes', '/projects/A?tab=notes'],
      ['Jobs', '/projects/A?tab=jobs'],
      ['Bulk Edit', '/projects/A?tab=bulk'],
      ['Validation', '/projects/A?tab=validate'],
      ['Activity', '/projects/A?tab=activity'],
    ]);
    await view.unmount();
  });

  it('opens a job’s page under the Jobs tab', async () => {
    const d = deferred();
    auth.client = d.client;
    const page = await renderComponent(
      <MemoryRouter initialEntries={['/projects/A/jobs/j1']}>
        <Nav />
        <Routes>
          <Route path="/projects/:projectId/jobs/:jobId" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await page.step(async () => d.settle('A'));
    await page.step(async () => {});
    expect(tabs(page.container).find((t) => t.active).name).toBe('Jobs');
    expect(page.container.querySelector('[data-testid="job-page"]').textContent).toBe('j1');
    // Another job's page starts afresh, with nothing it held of the first.
    await page.step(() => go('/projects/A/jobs/j2'));
    const next = page.container.querySelector('[data-testid="job-page"]');
    expect([next.textContent, next.dataset.openedFor]).toEqual(['j2', 'j2']);
    await page.unmount();
  });

  // The button beside New document is the assistant's, as the header chip is:
  // no button there sets up a job (the owner, 2026-11-17).
  it('offers the Assistant button beside New document when an assistant is online', async () => {
    const actions = (view) =>
      view.container.querySelector('[data-testid="docs-actions"]')?.textContent ?? null;
    const d = deferred();
    auth.client = d.client;
    assistant.available = true;
    assistant.opened = 0;
    try {
      const view = await renderComponent(at('/projects/A'));
      await view.step(async () => d.settle('A'));
      await view.step(async () => {});
      expect(actions(view)).toBe('Assistant');
      const button = view.container.querySelector('[data-testid="docs-actions"] button');
      await view.step(() => button.click());
      expect(assistant.opened).toBe(1);
      await view.unmount();

      assistant.available = false;
      const none = await renderComponent(at('/projects/A'));
      await none.step(async () => d.settle('A'));
      await none.step(async () => {});
      expect(actions(none)).toBe('');
      await none.unmount();
    } finally {
      assistant.available = false;
    }
  });

  // The Jobs tab offers a writer the Assistant button and the "⋯" menu, and no
  // button that sets up a job (the owner, 2026-11-17).
  it('offers a writer the Assistant button and the menu on the Jobs tab, a reader neither', async () => {
    const jobsTab = (view) => view.container.querySelector('[data-testid="jobs-tab"]');
    const d = deferred();
    auth.client = d.client;
    assistant.available = true;
    try {
      const writer = await renderComponent(at('/projects/A?tab=jobs'));
      await writer.step(async () => d.settle('A'));
      await writer.step(async () => {});
      expect(jobsTab(writer).textContent).toBe('Assistant');
      expect(jobsTab(writer).querySelector('[aria-label="More job actions"]')).not.toBeNull();
      await writer.unmount();

      // No assistant online: the menu alone.
      assistant.available = false;
      const alone = await renderComponent(at('/projects/A?tab=jobs'));
      await alone.step(async () => d.settle('A'));
      await alone.step(async () => {});
      expect(jobsTab(alone).textContent).toBe('');
      expect(jobsTab(alone).querySelector('[aria-label="More job actions"]')).not.toBeNull();
      await alone.unmount();

      assistant.available = true;
      auth.user = { id: 'r', isAdmin: false };
      const reader = await renderComponent(at('/projects/A?tab=jobs'));
      await reader.step(async () =>
        pendingReader(d, 'A', { maintainers: [], writers: [], readers: ['r'] }),
      );
      await reader.step(async () => {});
      expect(jobsTab(reader).textContent).toBe('no actions');
      await reader.unmount();
    } finally {
      auth.user = { id: 'u', isAdmin: true };
      assistant.available = false;
    }
  });

  it('marks Settings active on a settings section', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(at('/projects/A/general'));
    await view.step(async () => d.settle('A'));
    expect(tabs(view.container).find((t) => t.active).name).toBe('Settings');
    await view.unmount();
  });

  it('offers a reader no maintainer tabs', async () => {
    const d = deferred();
    auth.client = d.client;
    auth.user = { id: 'r', isAdmin: false };
    try {
      const view = await renderComponent(at('/projects/A'));
      await view.step(async () =>
        pendingReader(d, 'A', { maintainers: [], writers: [], readers: ['r'] }),
      );
      expect(tabs(view.container).map((t) => t.name)).toEqual(['Documents', 'Search', 'Export']);
      await view.unmount();
    } finally {
      auth.user = { id: 'u', isAdmin: true };
    }
  });
});

// A project a model server covers: a Models tab for every member, and a mark
// on each document a model is scored on.
describe('trained models on the project page', () => {
  const at = (path) => (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectDetail />} />
      </Routes>
    </MemoryRouter>
  );
  // The project's gloss field, `g` unless `field` names another.
  const withStatus = (acl = {}, field = 'g') => ({
    ...PROJECTS.A,
    ...acl,
    textLayers: [
      {
        id: 'tl',
        config: { plaid: { role: 'baseline' } },
        tokenLayers: [
          {
            id: 'm',
            spanLayers: [{ id: field, name: 'Gloss', config: { igt: { scope: 'Morpheme' } } }],
          },
        ],
      },
    ],
    config: {
      igt: {
        initialized: true,
        trainedModelsStatus: {
          version: 2,
          serviceId: 'trained-models',
          split: { unit: 'document', heldOutDocuments: ['A-doc'] },
          units: { g: { task: 'gloss', layerId: 'g', state: 'ready', history: [] } },
        },
      },
    },
  });
  const menu = async (view) => {
    const more = view.container.querySelector('[data-testid="tab-row-more"]');
    await view.step(() =>
      more.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })),
    );
    return [...document.body.querySelectorAll('[role="menuitem"]')].map((i) => [
      i.textContent,
      i.getAttribute('href'),
    ]);
  };

  it('offers a maintainer Models just before Settings', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(at('/projects/A'));
    await view.step(async () => d.settleWith('A', withStatus()));
    const drawn = tabs(view.container);
    expect(drawn.map((t) => t.name).slice(-3)).toEqual(['Export', 'Models', 'Settings']);
    expect(drawn.find((t) => t.name === 'Models').href).toBe('/projects/A?tab=models');
    expect((await menu(view)).map(([name]) => name)).not.toContain('Models');
    await view.unmount();
  });

  it('offers a reader Models as the last tab too, and opens it from a link', async () => {
    const d = deferred();
    auth.client = d.client;
    auth.user = { id: 'r', isAdmin: false };
    try {
      const view = await renderComponent(at('/projects/A'));
      await view.step(async () =>
        d.settleWith('A', withStatus({ maintainers: [], writers: [], readers: ['r'] })),
      );
      expect(tabs(view.container).at(-1)).toMatchObject({
        name: 'Models',
        href: '/projects/A?tab=models',
      });
      await view.unmount();

      const d2 = deferred();
      auth.client = d2.client;
      const open = await renderComponent(at('/projects/A?tab=models'));
      await open.step(async () =>
        d2.settleWith('A', withStatus({ maintainers: [], writers: [], readers: ['r'] })),
      );
      await open.step(async () => {});
      expect(tabs(open.container).find((t) => t.active)?.name).toBe('Models');
      await open.unmount();
    } finally {
      auth.user = { id: 'u', isAdmin: true };
    }
  });

  it('offers Models where a model server runs, before any training, and marks no document', async () => {
    const d = deferred();
    auth.client = d.client;
    discovery.modelServer = true;
    try {
      const view = await renderComponent(at('/projects/A'));
      await view.step(async () => d.settle('A'));
      await view.step(async () => {});
      expect(tabs(view.container).map((t) => t.name)).toContain('Models');
      expect(view.container.querySelector('[data-held-out]')).toBe(null);
      await view.unmount();
    } finally {
      discovery.modelServer = false;
    }
  });

  it('offers no Models where no model server runs and none wrote a status, and a link to it opens Documents', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(at('/projects/A?tab=models'));
    await view.step(async () => d.settle('A'));
    await view.step(async () => {});
    expect(tabs(view.container).map((t) => t.name)).not.toContain('Models');
    expect(tabs(view.container).find((t) => t.active)?.name).toBe('Documents');
    await view.unmount();
  });

  it('asks discovery nothing where a status names the model server', async () => {
    const d = deferred();
    auth.client = d.client;
    const before = discovery.asked;
    const view = await renderComponent(at('/projects/A'));
    await view.step(async () => d.settleWith('A', withStatus()));
    await view.step(async () => {});
    expect(tabs(view.container).map((t) => t.name)).toContain('Models');
    expect(discovery.asked).toBe(before);
    await view.unmount();
  });

  it('marks a held-out document in the list', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(at('/projects/A'));
    await view.step(async () => d.settleWith('A', withStatus()));
    await view.step(async () => {});
    const mark = view.container.querySelector('[data-doc="A-doc"] [data-held-out]');
    expect(mark.textContent).toContain('Test');
    expect(mark.textContent).toContain(
      'Models are scored on this document and do not learn from it.',
    );
    await view.unmount();
  });

  it('marks nothing for a status of version 1', async () => {
    const d = deferred();
    auth.client = d.client;
    const view = await renderComponent(at('/projects/A'));
    const old = withStatus();
    old.config.igt.trainedModelsStatus = {
      version: 1,
      fields: { g: { state: 'ready', model: { split: 'document', heldOutDocuments: ['A-doc'] } } },
    };
    await view.step(async () => d.settleWith('A', old));
    await view.step(async () => {});
    expect(view.container.querySelector('[data-held-out]')).toBe(null);
    await view.unmount();
  });
});

const tabs = (container) =>
  [...container.querySelectorAll('[role="tab"]')].map((t) => ({
    name: t.textContent,
    href: t.getAttribute('href'),
    active: t.getAttribute('data-state') === 'active',
  }));

// Settles one project read with extra ACL fields.
const pendingReader = (d, id, acl) => d.settleWith(id, { ...PROJECTS[id], ...acl });

// Ruling umr-collab-validation-writers, as the shared guard words it: a page
// only maintainers may open, met by URL, says so as it sends the reader on.
describe('a reader on a maintainers-only page', () => {
  let where;
  const Where = () => {
    where = useLocation();
    return null;
  };
  const at = (path) => (
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectDetail />} />
        <Route path="/projects/:projectId/general" element={<ProjectDetail />} />
      </Routes>
    </MemoryRouter>
  );
  const asReader = async (path, fn) => {
    const d = deferred();
    auth.client = d.client;
    auth.user = { id: 'r', isAdmin: false };
    notifyError.mockClear();
    try {
      const view = await renderComponent(at(path));
      await view.step(async () =>
        pendingReader(d, 'A', { maintainers: [], writers: [], readers: ['r'] }),
      );
      await fn(view);
      await view.unmount();
    } finally {
      auth.user = { id: 'u', isAdmin: true };
    }
  };

  it('is told so on a settings section, and sent to the project', async () => {
    await asReader('/projects/A/general', async (view) => {
      expect(notifyError).toHaveBeenCalledTimes(1);
      expect(notifyError.mock.calls[0][0]).toBe(NOT_A_MAINTAINER);
      expect(heading(view.container)).toBe('Ayvale');
      expect(where.pathname).toBe('/projects/A');
    });
  });

  it.each(['bulk', 'validate', 'activity', 'validation'])('is told so on ?tab=%s', async (tab) => {
    await asReader(`/projects/A?tab=${tab}`, async () => {
      expect(notifyError).toHaveBeenCalledTimes(1);
      expect(notifyError.mock.calls[0][0]).toBe(NOT_A_MAINTAINER);
    });
  });

  it('is told nothing on a page every reader has', async () => {
    await asReader('/projects/A?tab=search', async () => {
      expect(notifyError).not.toHaveBeenCalled();
    });
  });

  it('tells a maintainer nothing', async () => {
    const d = deferred();
    auth.client = d.client;
    notifyError.mockClear();
    const view = await renderComponent(at('/projects/A/general'));
    await view.step(async () => d.settle('A'));
    expect(notifyError).not.toHaveBeenCalled();
    await view.unmount();
  });
});

// A settings page reads the project again after each save and waits for it
// before the next save, which expects what that read says. A read that
// started first and answers last must not put the project back one save.
describe('reading the project again from a settings page', () => {
  it('shows the newest read however late an older one answers, and waits for it', async () => {
    const reads = [];
    auth.client = {
      projects: {
        get: () => new Promise((resolve) => reads.push(resolve)),
        listDocuments: async () => [],
      },
    };
    const version = (v) => ({ ...PROJECTS.A, config: { ...PROJECTS.A.config, v } });
    const view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/A/general']}>
        <Routes>
          <Route path="/projects/:projectId/general" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(async () => reads[0](version(0)));
    expect(panel.props.project.config.v).toBe(0);

    const settled = [];
    await view.step(async () => {
      panel.props.onProjectUpdate().then(() => settled.push('first'));
      panel.props.onProjectUpdate().then(() => settled.push('second'));
    });
    expect(reads).toHaveLength(3);
    // The newer read answers first, then the older one with what it saw.
    await view.step(async () => reads[2](version(2)));
    expect(panel.props.project.config.v).toBe(2);
    await view.step(async () => reads[1](version(1)));
    expect(panel.props.project.config.v).toBe(2);
    expect(settled.sort()).toEqual(['first', 'second']);
    await view.unmount();
  });

  it('lets a superseded call finish only once the newest read has answered', async () => {
    const reads = [];
    auth.client = {
      projects: {
        get: () => new Promise((resolve) => reads.push(resolve)),
        listDocuments: async () => [],
      },
    };
    const version = (v) => ({ ...PROJECTS.A, config: { ...PROJECTS.A.config, v } });
    const view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/A/general']}>
        <Routes>
          <Route path="/projects/:projectId/general" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(async () => reads[0](version(0)));
    const settled = [];
    await view.step(async () => {
      panel.props.onProjectUpdate().then(() => settled.push('first'));
      panel.props.onProjectUpdate().then(() => settled.push('second'));
    });
    await view.step(async () => reads[1](version(1)));
    expect(settled).toEqual([]);
    expect(panel.props.project.config.v).toBe(0);
    await view.step(async () => reads[2](version(2)));
    expect(panel.props.project.config.v).toBe(2);
    expect(settled.sort()).toEqual(['first', 'second']);
    await view.unmount();
  });
});

describe('a path that names no project', () => {
  it('says the project is not found, with no Retry', async () => {
    // A mistyped route such as /projects/import-flex, which the server
    // refuses as no id at all.
    const refused = Object.assign(new Error('Bad request'), { status: 400 });
    auth.client = {
      projects: {
        get: async () => Promise.reject(refused),
        listDocuments: async () => Promise.reject(refused),
      },
    };
    const view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/import-flex']}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(async () => {});
    expect(view.container.textContent).toContain('Project not found.');
    expect(view.container.textContent).not.toContain('Retry');
    await view.unmount();
  });

  it('says the same for a deleted project, which a non-admin is answered 403', async () => {
    const refused = Object.assign(new Error('Forbidden'), { status: 403 });
    auth.client = {
      projects: {
        get: async () => Promise.reject(refused),
        listDocuments: async () => Promise.reject(refused),
      },
    };
    const view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p-gone']}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(async () => {});
    expect(view.container.textContent).toContain('Project not found.');
    expect(view.container.textContent).not.toContain('Retry');
    await view.unmount();
  });
});

// R57: an import that did not finish leaves a project that does not open. Its
// maintainer is offered to delete it, and nothing deletes it unasked.
describe('a project whose import did not finish', () => {
  const unfinished = {
    id: 'U',
    name: 'Half',
    config: { igt: { initialized: true, import: { kind: 'FLEx', source: 'x.fwbackup' } } },
  };
  const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
  const open = async (user) => {
    const deleted = [];
    auth.user = user;
    auth.client = {
      projects: {
        get: async () => unfinished,
        listDocuments: async () => [{ id: 'U-doc', name: 'U doc' }],
        list: async () => [unfinished],
        // The confirm asks what the delete takes on open, a read.
        deletion: async () => ({ vocabularies: [] }),
        delete: async (id) => deleted.push(id),
      },
    };
    const view = await renderComponent(
      <ConfirmProvider>
        <MemoryRouter initialEntries={['/projects/U']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectDetail />} />
            <Route path="/projects" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>,
    );
    await view.step(async () => {});
    return { view, deleted };
  };
  const button = (label) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === label);

  it('opens on that alone, and Delete removes it once confirmed', async () => {
    const { view, deleted } = await open({ id: 'u', isAdmin: true });
    expect(view.container.textContent).toContain(
      'This import did not finish. Delete it and import again.',
    );
    expect(docs(view.container)).toBe('');
    expect(deleted).toEqual([]);
    await view.step(async () => button('Delete').click());
    expect(deleted).toEqual([]);
    // Like every project delete, it asks for the name typed out.
    const input = document.body.querySelector('#delete-project-confirm');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await view.step(async () => {
      set.call(input, 'Half');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await view.step(async () => button('Delete project').click());
    expect(deleted).toEqual(['U']);
    expect(view.container.querySelector('[data-testid="where"]')?.textContent).toBe('/projects');
    await view.unmount();
  });

  it('deletes nothing when the import has finished since the page was read, and opens the project', async () => {
    const { view, deleted } = await open({ id: 'u', isAdmin: true });
    await view.step(async () => button('Delete').click());
    auth.client.projects.get = async () => ({
      ...unfinished,
      config: { igt: { initialized: true } },
    });
    const input = document.body.querySelector('#delete-project-confirm');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await view.step(async () => {
      set.call(input, 'Half');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await view.step(async () => button('Delete project').click());
    await view.step(async () => {});
    expect(deleted).toEqual([]);
    expect(document.body.querySelector('#delete-project-confirm')).toBeNull();
    expect(view.container.textContent).not.toContain('This import did not finish.');
    expect(docs(view.container)).toBe('U-doc');
    await view.unmount();
  });

  it('deletes nothing when the import has finished since and only its record is left', async () => {
    const { view, deleted } = await open({ id: 'u', isAdmin: true });
    await view.step(async () => button('Delete').click());
    auth.client.projects.get = async () => ({
      ...unfinished,
      config: { igt: { import: { kind: 'CLDF', finished: true } } },
    });
    const input = document.body.querySelector('#delete-project-confirm');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await view.step(async () => {
      set.call(input, 'Half');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await view.step(async () => button('Delete project').click());
    await view.step(async () => {});
    expect(deleted).toEqual([]);
    expect(document.body.querySelector('#delete-project-confirm')).toBeNull();
    expect(view.container.textContent).toContain(
      'The import finished but could not be marked done.',
    );
    await view.unmount();
  });

  it('offers no Delete to someone who cannot manage the project', async () => {
    const { view } = await open({ id: 'reader', isAdmin: false });
    expect(view.container.textContent).toContain(
      'This import did not finish. A project maintainer can delete it.',
    );
    expect(button('Delete')).toBeUndefined();
    await view.unmount();
    auth.user = { id: 'u', isAdmin: true };
  });
});
