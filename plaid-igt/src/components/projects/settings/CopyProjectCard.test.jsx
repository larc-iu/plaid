import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText } from '@ui/test/renderComponent.jsx';

// Copy project on the General settings: a maintainer's card, a dialog whose
// name is the first free one among the projects listed, read before the
// dialog opens, and a Copy refused for a blank name or one a listed project
// has. The copy itself runs in e2e/project-copy.spec.js and the fidelity
// round trip (e2e/fidelity/roundTrip.mjs, format `copy`).

let user = { id: 'me@x.org', isAdmin: false };
vi.mock('@/contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user, client: session }),
}));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
}));

let listed;
let session;

const { CopyProjectCard } = await import('./CopyProjectCard.jsx');

const PROJECT = { id: 'p1', name: 'Story', maintainers: ['me@x.org'], config: {} };

const button = (root, label) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label) ?? null;

// Typed as a person types it: React's value tracker ignores a plain `.value =`.
const type = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

const mount = (project = PROJECT) =>
  renderComponent(
    <MemoryRouter>
      <CopyProjectCard project={project} />
    </MemoryRouter>,
  );

const setup = (names) => {
  let answer;
  listed = new Promise((resolve) => {
    answer = () => resolve(names.map((name, i) => ({ id: `x${i}`, name })));
  });
  session = { projects: { list: vi.fn(() => listed) } };
  return answer;
};

describe('CopyProjectCard', () => {
  it('is drawn for a maintainer only', async () => {
    setup([]);
    user = { id: 'other@x.org', isAdmin: false };
    const view = await mount();
    expect(view.container.textContent).not.toContain('Copy project');
    await view.unmount();
    user = { id: 'me@x.org', isAdmin: false };
    const again = await mount();
    expect(byText(again.container, 'button', 'Copy project')).not.toBeNull();
  });

  it('opens with the first free name, read before the dialog opens', async () => {
    const answer = setup(['Story', 'Story (2)', 'Other']);
    const view = await mount();
    const open = byText(view.container, 'button', 'Copy project');
    await view.step(() => open.click());
    // The names are being read: the button waits and no dialog is open.
    expect(open.disabled).toBe(true);
    expect(document.getElementById('copy-project-name')).toBeNull();
    await view.step(async () => {
      answer();
      await listed;
    });
    const input = document.getElementById('copy-project-name');
    expect(input.value).toBe('Story (3)');
    expect(button(document.body, 'Copy').disabled).toBe(false);
  });

  it('refuses a blank name and one a listed project has', async () => {
    const answer = setup(['Story', 'Other']);
    const view = await mount();
    await view.step(async () => {
      byText(view.container, 'button', 'Copy project').click();
      answer();
      await listed;
    });
    const input = document.getElementById('copy-project-name');
    await view.step(() => type(input, '   '));
    expect(button(document.body, 'Copy').disabled).toBe(true);
    await view.step(() => type(input, 'other '));
    expect(button(document.body, 'Copy').disabled).toBe(true);
    expect(document.getElementById('copy-project-name-taken').textContent).toContain(
      'A project named “other” exists.',
    );
    await view.step(() => type(input, 'Story copy'));
    expect(button(document.body, 'Copy').disabled).toBe(false);
    expect(document.getElementById('copy-project-name-taken')).toBeNull();
  });

  it('opens blank when the projects cannot be listed', async () => {
    session = { projects: { list: vi.fn(() => Promise.reject(new Error('down'))) } };
    const view = await mount();
    await view.step(async () => {
      byText(view.container, 'button', 'Copy project').click();
      await Promise.resolve();
    });
    expect(document.getElementById('copy-project-name').value).toBe('');
    expect(button(document.body, 'Copy').disabled).toBe(true);
  });
});
