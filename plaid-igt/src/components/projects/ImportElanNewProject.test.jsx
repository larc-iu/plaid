import { describe, it, expect, vi, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// New project from ELAN: Create makes an empty project and opens the wizard
// in it. Back to the name and Create again opens the same project, renamed,
// while nothing has been imported into it. A new visit makes a new project.

const state = vi.hoisted(() => ({ made: 0, docs: [], renamed: [] }));
const auth = vi.hoisted(() => ({
  client: {
    projects: {
      listDocuments: async () => state.docs,
      update: async (id, name) => state.renamed.push([id, name]),
    },
  },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
vi.mock('@/utils/feedback', () => ({ notifyError: vi.fn(), humanizeError: String }));
vi.mock('@/import/runProjectImport', () => ({
  runPlannedImport: async () => ({ projectId: `p${++state.made}` }),
}));

const { ImportElanNewProject } = await import('./ImportElanNewProject.jsx');

// The wizard's place: says whether it was opened on a new project, and goes
// back as the browser's Back does.
const Wizard = () => {
  const navigate = useNavigate();
  const { state } = useLocation();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      {state?.newProject ? 'wizard, new project' : 'wizard'}
    </button>
  );
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
  Object.assign(state, { made: 0, docs: [], renamed: [] });
});

const open = async () => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/import-elan']}>
      <Routes>
        <Route path="/projects/import-elan" element={<ImportElanNewProject />} />
        <Route path="/projects/:projectId/import-elan" element={<Wizard />} />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
};

const nameBox = () => view.container.querySelector('#project-name');
const typeName = (value) =>
  view.step(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setValue.call(nameBox(), value);
    nameBox().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  });
const create = () =>
  view.step(async () => {
    [...view.container.querySelectorAll('button')].find((b) => b.textContent === 'Create').click();
    for (let i = 0; i < 10; i += 1) await settle();
  });

const back = () =>
  view.step(async () => {
    view.container.querySelector('button').click();
    await settle();
  });

describe('New project from ELAN', () => {
  it('opens the project it made again on a second Create, renamed', async () => {
    await open();
    await typeName('Stories');
    await create();
    expect(state.made).toBe(1);
    expect(view.container.textContent).toBe('wizard, new project');
    await back();
    expect(nameBox().value).toBe('Stories');
    await typeName('Stories 2');
    await create();
    expect(state.made).toBe(1);
    expect(state.renamed).toEqual([['p1', 'Stories 2']]);
    expect(view.container.textContent).toBe('wizard, new project');
  });

  it('makes a new project on a new visit', async () => {
    await open();
    await create();
    await view.unmount();
    await open();
    expect(nameBox().value).toBe('ELAN corpus');
    await create();
    expect(state.made).toBe(2);
  });

  it('makes a new project once something was imported into the one it made', async () => {
    await open();
    await create();
    await back();
    state.docs = [{ id: 'd1' }];
    await create();
    expect(state.made).toBe(2);
  });
});
