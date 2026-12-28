// Deleting a project, the same card in all three apps: an outline red button at
// rest, a confirm that wants the name typed, solid red only on that confirm's
// own button, and Enter in the name field submitting it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { renderComponent, all } from '../../test/renderComponent.jsx';
import { configureUi } from '../../lib/uiConfig.js';

const { auth, notify } = vi.hoisted(() => ({
  auth: {},
  notify: { notifySuccess: vi.fn(), notifyError: vi.fn() },
}));
vi.mock('../../contexts/useAuth.js', () => ({ useAuth: () => auth }));
vi.mock('../../lib/notify.js', () => notify);

const { DeleteProjectCard } = await import('./DeleteProjectCard.jsx');

const RESTORE = { appPrefix: 'plaid_igt', configNamespace: 'igt', appName: 'Plaid IGT' };
const ROUTES = { projects: '/projects' };

const button = (root, text) => all(root, 'button').find((b) => b.textContent.trim() === text);
const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const enter = (el) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

let remove;
let ask;
let preview;
let view;
// The real delete. What it takes is `ask`, the read the confirm sends on open.
const deletes = () => remove.mock.calls;
const mount = async (name = 'Lezgian Texts') => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/general']}>
      <Routes>
        <Route
          path="/projects/:p/general"
          element={<DeleteProjectCard project={{ id: 'p1', name }} />}
        />
        <Route path="/projects" element={<p>the project list</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return view;
};
const openConfirm = async () => {
  await view.step(() => button(view.container, 'Delete project').click());
  return document.body.querySelector('[role=alertdialog]');
};

beforeEach(() => {
  preview = async () => ({ vocabularies: [] });
  remove = vi.fn(async () => undefined);
  ask = vi.fn(async () => preview());
  const client = {
    projects: { delete: (...args) => remove(...args), deletion: (...args) => ask(...args) },
  };
  auth.client = client;
  auth.getClient = () => client;
  notify.notifySuccess.mockClear();
  notify.notifyError.mockClear();
  configureUi({ ...RESTORE, appRoutes: ROUTES });
});

afterEach(async () => {
  if (view) await view.unmount();
  view = null;
  configureUi(RESTORE);
});

describe('DeleteProjectCard', () => {
  // b861e39ff passed the client to the confirm before the client took
  // `dryRun`, which it sent as a real DELETE: opening the confirm deleted the
  // project. What the delete takes is now a read of its own, and opening the
  // confirm asks that and nothing else (what goes on the wire: the test
  // below, through the real client).
  it('asks only what the delete takes when the confirm opens, never the delete', async () => {
    await mount();
    await openConfirm();
    expect(ask.mock.calls).toEqual([['p1']]);
    expect(remove).not.toHaveBeenCalled();
  });

  it('rests as an outline red button, never a solid one', async () => {
    await mount();
    const rest = button(view.container, 'Delete project');
    expect(rest.className).toContain('text-destructive');
    expect(rest.className).toContain('border');
    expect(rest.className).not.toContain('bg-destructive ');
    expect(rest.className.split(/\s+/)).not.toContain('bg-destructive');
  });

  it('confirms only once the name is typed, ignoring case, and the confirm is the solid one', async () => {
    await mount();
    const box = await openConfirm();
    const confirm = button(box, 'Delete project');
    expect(confirm.className.split(/\s+/)).toContain('bg-destructive');
    expect(confirm.disabled).toBe(true);
    const field = box.querySelector('#delete-project-confirm');
    await view.step(() => typeInto(field, 'lezgian'));
    expect(confirm.disabled).toBe(true);
    expect(box.textContent).toContain('The name does not match.');
    await view.step(() => typeInto(field, '  lezgian texts '));
    expect(confirm.disabled).toBe(false);
    expect(deletes()).toEqual([]);
  });

  // ui-shared-r2#5: the page draws two spaces, or a no-break one, as one.
  it('takes a name with a run of spaces typed as it is shown', async () => {
    await mount('Kukama  texts\u00a01');
    const box = await openConfirm();
    await view.step(() => typeInto(box.querySelector('#delete-project-confirm'), 'Kukama texts 1'));
    expect(button(box, 'Delete project').disabled).toBe(false);
  });

  it('submits on Enter in the name field, then lands on the project list', async () => {
    await mount();
    const box = await openConfirm();
    const field = box.querySelector('#delete-project-confirm');
    await view.step(() => enter(field));
    expect(deletes()).toEqual([]);
    await view.step(() => typeInto(field, 'Lezgian Texts'));
    await view.step(() => enter(field));
    expect(deletes()).toEqual([['p1']]);
    expect(notify.notifySuccess).toHaveBeenCalledWith('Deleted “Lezgian Texts”');
    expect(view.container.textContent).toContain('the project list');
  });

  it('stays on the page and says so when the delete is refused', async () => {
    remove.mockImplementation(async () => {
      throw Object.assign(new Error('HTTP 403'), { status: 403 });
    });
    await mount();
    const box = await openConfirm();
    const field = box.querySelector('#delete-project-confirm');
    await view.step(() => typeInto(field, 'Lezgian Texts'));
    await view.step(() => button(box, 'Delete project').click());
    expect(deletes()).toHaveLength(1);
    expect(notify.notifyError).toHaveBeenCalledTimes(1);
    expect(notify.notifyError.mock.calls[0][1]).toBe('Failed to delete project');
    expect(button(view.container, 'Delete project')).toBeTruthy();
    expect(view.container.textContent).not.toContain('the project list');
  });
});

// REV-FX-R57-2 S5: a name typed before Cancel stayed in the field, and the
// confirm opened again already armed.
describe('the confirm opened again after Cancel', () => {
  it('starts with an empty name and the delete disabled', async () => {
    await mount();
    let dialog = await openConfirm();
    const input = dialog.querySelector('#delete-project-confirm');
    await view.step(() => typeInto(input, 'Lezgian Texts'));
    await view.step(() => button(dialog, 'Cancel').click());
    dialog = await openConfirm();
    expect(dialog.querySelector('#delete-project-confirm').value).toBe('');
    expect(button(dialog, 'Delete project').disabled).toBe(true);
    expect(deletes()).toEqual([]);
  });
});

// A project's own vocabularies are deleted with it, and a project whose
// vocabulary another project uses cannot be deleted (vocabulary home, SPEC 5.3).
const refusedWith = (n) =>
  Object.assign(new Error('HTTP 409'), {
    status: 409,
    method: 'DELETE',
    responseData: {
      error: `${n} other ${n === 1 ? 'project uses' : 'projects use'} a vocabulary of this project.`,
      'other-projects': n,
    },
  });

// The dialog on its own, given the client, as the card and igt's unfinished
// import mount it.
const { DeleteProjectDialog } = await import('./DeleteProjectDialog.jsx');
const dialogBox = () => document.body.querySelector('[role=alertdialog]');
const mountDialog = async () => {
  const project = { id: 'p1', name: 'Lezgian Texts' };
  const Harness = () => {
    const [open, setOpen] = useState(true);
    return open ? (
      <DeleteProjectDialog
        open
        onOpenChange={setOpen}
        project={project}
        client={auth.client}
        consequence="Lezgian Texts and all of its documents, files, annotations and settings are deleted. This cannot be undone."
        onDelete={async () => {
          await auth.client.projects.delete('p1');
          setOpen(false);
        }}
      />
    ) : (
      <p>the project list</p>
    );
  };
  view = await renderComponent(<Harness />);
  return view;
};

describe('what the delete takes', () => {
  it('asks what the delete takes on open, and Delete waits for it with the name typed', async () => {
    let answer;
    preview = () => new Promise((resolve) => (answer = resolve));
    await mountDialog();
    const box = dialogBox();
    expect(ask).toHaveBeenCalledWith('p1');
    await view.step(() => typeInto(box.querySelector('#delete-project-confirm'), 'Lezgian Texts'));
    expect(button(box, 'Delete project').disabled).toBe(true);
    await view.step(() => answer({ vocabularies: [] }));
    expect(button(box, 'Delete project').disabled).toBe(false);
    expect(box.textContent).not.toContain('vocabular');
  });

  it('names the one vocabulary the project owns', async () => {
    preview = async () => ({ vocabularies: [{ id: 'v1', name: 'Lezgian Lexicon' }] });
    await mountDialog();
    const box = dialogBox();
    expect(box.textContent).toContain(
      'This cannot be undone. Its vocabulary “Lezgian Lexicon” is deleted with it.',
    );
  });

  it('names every vocabulary the project owns', async () => {
    preview = async () => ({
      vocabularies: [
        { id: 'v1', name: 'Lexicon' },
        { id: 'v2', name: 'Roots' },
        { id: 'v3', name: 'Affixes' },
      ],
    });
    await mountDialog();
    const box = dialogBox();
    expect(box.textContent).toContain(
      'Its vocabularies “Lexicon”, “Roots” and “Affixes” are deleted with it.',
    );
  });

  it('is refused while another project uses one of its vocabularies: no name to type, Cancel only', async () => {
    preview = async () => {
      throw refusedWith(1);
    };
    await mountDialog();
    const box = dialogBox();
    expect(box.textContent).toContain(
      '1 other project uses a vocabulary of this project. It can be deleted once that project unlinks it.',
    );
    expect(box.textContent).not.toContain('This cannot be undone.');
    expect(box.querySelector('#delete-project-confirm')).toBeNull();
    expect(button(box, 'Delete project')).toBeUndefined();
    expect(button(box, 'Cancel')).toBeTruthy();
    expect(deletes()).toEqual([]);
  });

  it('counts several such projects', async () => {
    preview = async () => {
      throw refusedWith(3);
    };
    await mountDialog();
    const box = dialogBox();
    expect(box.textContent).toContain(
      '3 other projects use a vocabulary of this project. It can be deleted once they unlink it.',
    );
  });

  it('shows the same refusal when another project borrowed one after the read', async () => {
    preview = async () => ({ vocabularies: [{ id: 'v1', name: 'Lexicon' }] });
    remove.mockImplementation(async () => {
      throw refusedWith(2);
    });
    await mountDialog();
    const box = dialogBox();
    await view.step(() => typeInto(box.querySelector('#delete-project-confirm'), 'Lezgian Texts'));
    await view.step(() => button(box, 'Delete project').click());
    expect(deletes()).toHaveLength(1);
    expect(notify.notifyError).not.toHaveBeenCalled();
    const still = dialogBox();
    expect(still.textContent).toContain(
      '2 other projects use a vocabulary of this project. It can be deleted once they unlink it.',
    );
    expect(view.container.textContent).not.toContain('the project list');
  });

  it('lets the delete go ahead when the read fails otherwise (a core without it answers 404)', async () => {
    preview = async () => {
      throw Object.assign(new Error('HTTP 500'), { status: 500 });
    };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mountDialog();
    const box = dialogBox();
    await view.step(() => typeInto(box.querySelector('#delete-project-confirm'), 'Lezgian Texts'));
    expect(button(box, 'Delete project').disabled).toBe(false);
    quiet.mockRestore();
  });
});

// What the confirm SENDS, through the real plaid-client-js over a stubbed
// fetch, the only way to see the wire (REV-VH-B S5-12: the fakes above could
// not have caught VH-UI's incident).
describe('the confirm, as the real client sends it', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends one GET of what the delete takes when it opens, and no DELETE until Delete', async () => {
    const { PlaidClient } = await import('@larc-iu/plaid-client');
    const sent = [];
    vi.stubGlobal('fetch', async (url, init = {}) => {
      sent.push(`${init.method ?? 'GET'} ${String(url).replace('http://plaid.test', '')}`);
      return init.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ vocabularies: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
    });
    auth.client = new PlaidClient('http://plaid.test', 'token');
    await mountDialog();
    for (let i = 0; i < 5; i++) await view.step(() => new Promise((r) => setTimeout(r, 0)));
    expect(sent).toEqual(['GET /api/v1/projects/p1/deletion']);
    const box = dialogBox();
    await view.step(() => typeInto(box.querySelector('#delete-project-confirm'), 'Lezgian Texts'));
    await view.step(() => button(box, 'Delete project').click());
    for (let i = 0; i < 5; i++) await view.step(() => new Promise((r) => setTimeout(r, 0)));
    expect(sent).toEqual(['GET /api/v1/projects/p1/deletion', 'DELETE /api/v1/projects/p1']);
  });
});
