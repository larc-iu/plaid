import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider.jsx';

// A step that failed after the project was made, then Previous, and Create
// project again: the next press goes on with that project.

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'me@x.org' },
    client: { vocabLayers: { list: async () => [] }, projects: { list: async () => [] } },
  }),
}));
vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));
const executeProjectSetup = vi.fn(async ({ onProjectCreated }) => {
  onProjectCreated('made-1');
  return { projectId: 'made-1', resources: {}, failures: ['Vocabulary'] };
});
vi.mock('./setup/executeSetup', () => ({ executeProjectSetup }));

const { ProjectSetup } = await import('./ProjectSetup.jsx');

describe('a new project whose setup failed', () => {
  it('is gone on with after a step back, under the same ids', async () => {
    const view = await renderComponent(
      <MemoryRouter>
        <ConfirmProvider>
          <ProjectSetup />
        </ConfirmProvider>
      </MemoryRouter>,
    );
    const press = async (text) => {
      const at = [...view.container.querySelectorAll('button')].find(
        (b) => b.textContent.trim() === text,
      );
      await view.step(async () => at.click());
      await view.step(() => new Promise((r) => setTimeout(r, 0)));
    };
    await view.step(() => {
      const box = view.container.querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, 'Suna');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (let i = 0; i < 5; i++) await press('Next');
    await press('Create project');
    await press('Previous');
    await press('Next');
    await press('Create project');
    const [first, second] = executeProjectSetup.mock.calls.map(([args]) => args);
    expect(first.resumeProjectId).toBe(null);
    expect(second.resumeProjectId).toBe('made-1');
    expect(second.mints).toBe(first.mints);
    await view.unmount();
  });
});
