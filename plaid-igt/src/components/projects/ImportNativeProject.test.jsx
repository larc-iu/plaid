import { expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ client: {}, user: { id: 'u' } }),
}));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (client) => client }));
vi.mock('@/hooks/useServerLimits', () => ({ useServerLimits: () => null }));
const run = vi.hoisted(() => ({ now: null }));
vi.mock('@/hooks/useProjectImportRun', () => ({ useProjectImportRun: () => run.now }));
vi.mock('../../import/native/readArchive', () => ({
  readNativeArchive: () => ({ manifest: {}, documents: [], vocabularies: [] }),
}));

const { ImportNativeProject } = await import('./ImportNativeProject.jsx');

it('lists every warning of a finished import', async () => {
  const setStage = vi.fn();
  run.now = { stage: 'pick', setStage, projectIdRef: { current: 'p' }, results: null };
  const page = () => (
    <MemoryRouter>
      <ImportNativeProject />
    </MemoryRouter>
  );
  const view = await renderComponent(page());
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.zip')] });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(setStage).toHaveBeenLastCalledWith('review');
  const warnings = Array.from({ length: 12 }, (_, i) => `Recording ${i + 1} was not added`);
  run.now = { ...run.now, stage: 'done', results: { imported: 3, warnings, failures: [] } };
  await view.rerender(page());
  expect(all(view.container, 'li').map((li) => li.textContent)).toEqual(
    expect.arrayContaining(warnings),
  );
  await view.unmount();
});
