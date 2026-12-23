import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { TRAINED_MODELS_SPLIT_KEY } from '@/domain/trainedModels';
import { notifyError } from '@ui/lib/notify.js';
import { ModelDocuments } from './ModelDocuments.jsx';

vi.mock('@ui/lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  humanizeError: (e) => String(e),
}));

// Two maintainers with Models > Documents open: the whole key is written, so
// a page that has not read the other's choice must not turn it back.
describe('Models > Documents, a document assigned', () => {
  it('leaves a choice made elsewhere since the page was read', async () => {
    const store = { id: 'p1', config: { igt: {} } };
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const setConfig = async (_id, _ns, key, value, _audit, { expected } = {}) => {
      if (expected !== undefined && !same(store.config.igt[key], expected)) {
        throw Object.assign(new Error('Changed elsewhere'), { status: 409 });
      }
      store.config.igt[key] = value;
    };
    const server = { request: async () => null };
    const documents = [
      { id: 'd1', name: 'One' },
      { id: 'd2', name: 'Two' },
    ];
    const Page = () => {
      const [project, setProject] = useState(() => structuredClone(store));
      const reread = async () => {
        const fresh = structuredClone(store);
        setProject(fresh);
        return fresh;
      };
      return (
        <MemoryRouter>
          <ModelDocuments
            project={project}
            projectId="p1"
            client={{ projects: { setConfig } }}
            documents={documents}
            status={null}
            units={[]}
            canManage
            server={server}
            onProjectUpdate={reread}
          />
        </MemoryRouter>
      );
    };
    const mount = () => renderComponent(<Page />);
    const a = await mount();
    const b = await mount();
    const assign = (page, name, label) =>
      page.step(async () => {
        const row = all(page.container, 'tbody tr').find((tr) => tr.textContent.includes(name));
        [...row.querySelectorAll('button, input')]
          .find((el) => (el.closest('label') ?? el).textContent.trim() === label)
          .click();
        await new Promise((r) => setTimeout(r, 0));
      });
    await assign(a, 'One', 'Always test');
    const first = structuredClone(store.config.igt[TRAINED_MODELS_SPLIT_KEY]);
    await assign(b, 'Two', 'Always train');
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(store.config.igt[TRAINED_MODELS_SPLIT_KEY]).toEqual(first);
    // The refused page has read the project again: a second try keeps both.
    await assign(b, 'Two', 'Always train');
    const both = JSON.stringify(store.config.igt[TRAINED_MODELS_SPLIT_KEY]);
    expect(both).toContain('d1');
    expect(both).toContain('d2');
    await a.unmount();
    await b.unmount();
  });
});
