import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// A run goes on when the person opens another activity and starts one there,
// and each is one operation of its own in History.

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
const seen = vi.hoisted(() => ({ clients: {} }));
vi.mock('./RespellPanel.jsx', () => ({
  RespellPanel: ({ client }) => {
    seen.clients.respell = client;
    return 'respell panel';
  },
}));
vi.mock('./FieldPanel.jsx', () => ({
  FieldPanel: ({ client }) => {
    seen.clients.field = client;
    return 'field panel';
  },
}));
const { ProjectBulkEdit } = await import('./ProjectBulkEdit.jsx');

const PROJECT = {
  id: 'p1',
  textLayers: [
    {
      id: 'tl',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [{ id: 'wl', config: { plaid: { role: 'word' } }, spanLayers: [] }],
    },
  ],
};

describe('two Bulk Edit runs at once', () => {
  it('are two operations, each under its own name', async () => {
    const { container, unmount } = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1?tab=bulk']}>
        <ProjectBulkEdit project={PROJECT} projectId="p1" client={{ token: 'x' }} />
      </MemoryRouter>,
    );
    await act(async () =>
      all(container, '[role="tablist"] a')
        .find((a) => a.textContent.includes('Replace in a field'))
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })),
    );
    expect(container.textContent).toContain('field panel');
    const { respell, field } = seen.clients;
    // The operation each client's writes are filed under while both run.
    const open = [];
    await respell.withOperation('Respell a', () =>
      field.withOperation('Replace b', async () => {
        open.push(respell.operationGroup, field.operationGroup);
      }),
    );
    expect(open.map((g) => g.message)).toEqual(['Respell a', 'Replace b']);
    expect(open[0].id).not.toBe(open[1].id);
    await unmount();
  });
});
