import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent, all } from '../../test/renderComponent.jsx';

const { notify } = vi.hoisted(() => ({
  notify: { notifyError: vi.fn(), notifySuccess: vi.fn(), dismissToast: vi.fn() },
}));
vi.mock('../../lib/notify.js', () => notify);

const { KeepMenu } = await import('./KeepMenu.jsx');
const { fileUploads } = await import('./fileUploads.js');

const lost = () => Object.assign(new Error('Failed to fetch'), { status: 0, method: 'POST' });
const fakeClient = (create) => ({
  server: { limits: async () => ({ mediaFileBytes: 1000 }) },
  files: {
    create: vi.fn(create ?? (async (_p, file, { id }) => ({ id, name: file.name }))),
  },
});

const mount = async (props = {}) => {
  const client = props.client ?? fakeClient();
  const view = await renderComponent(
    <KeepMenu
      client={client}
      projectId="p1"
      source="s1"
      name="words.csv"
      read={async () => ({ blob: new Blob(['a,b\n']), name: 'words.csv' })}
      {...props}
    />,
  );
  const button = () => view.container.querySelector('button');
  const items = async () => {
    await view.step(() =>
      button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    return all(document.body, '[role="menuitem"]');
  };
  const settle = () => view.step(() => new Promise((r) => setTimeout(r, 5)));
  const keep = async () => {
    const item = (await items()).at(-1);
    await view.step(() => item.click());
    await settle();
  };
  return { ...view, client, button, items, settle, keep };
};
const ids = (client) => client.files.create.mock.calls.map(([, , { id }]) => id);

beforeEach(() => vi.clearAllMocks());

describe('Keep in project files', () => {
  it('uploads the file as it is read, and says so with a link to the Files page', async () => {
    const view = await mount();
    expect(view.client.files.create).not.toHaveBeenCalled();
    await view.keep();
    const [[projectId, file]] = view.client.files.create.mock.calls;
    expect(projectId).toBe('p1');
    expect(file.name).toBe('words.csv');
    expect(await file.text()).toBe('a,b\n');

    expect(notify.notifySuccess).toHaveBeenCalledTimes(1);
    const said = await renderComponent(<p>{notify.notifySuccess.mock.calls[0][0]}</p>);
    expect(said.container.textContent).toBe('Kept words.csv in project files.');
    const link = said.container.querySelector('a');
    expect(link.textContent).toBe('project files');
    expect(link.getAttribute('href')).toMatch(/^#\/projects\/p1\b.*files$/);
  });

  it('makes a second file when the file is kept again', async () => {
    const view = await mount();
    await view.keep();
    await view.keep();
    expect(new Set(ids(view.client)).size).toBe(2);
  });

  it('sends a failed one again under the same id', async () => {
    let tries = 0;
    const client = fakeClient(async (_p, file, { id }) => {
      tries += 1;
      if (tries === 1) throw lost();
      return { id, name: file.name };
    });
    const view = await mount({ client });
    await view.keep();
    expect(notify.notifySuccess).not.toHaveBeenCalled();
    expect(notify.notifyError.mock.calls[0][0]).toContain('words.csv');
    await view.keep();
    expect(ids(client)).toHaveLength(2);
    expect(new Set(ids(client)).size).toBe(1);
    expect(notify.notifySuccess).toHaveBeenCalledTimes(1);
    expect(fileUploads(client, 'p1').items).toEqual([]);
  });

  it('sends it once while it is on its way', async () => {
    let land;
    const client = fakeClient(
      (_p, file, { id }) => new Promise((r) => (land = () => r({ id, name: file.name }))),
    );
    const view = await mount({ client });
    await view.keep();
    expect(view.button().getAttribute('aria-busy')).toBe('true');
    expect((await view.items()).at(-1).hasAttribute('data-disabled')).toBe(true);
    await fileUploads(client, 'p1').keep('s1', async () => new File(['x'], 'x'), vi.fn());
    expect(client.files.create).toHaveBeenCalledTimes(1);
    await view.step(() => land());
    expect(view.button().hasAttribute('aria-busy')).toBe(false);
  });

  it('says why when the private file cannot be read, and sends nothing', async () => {
    const view = await mount({
      read: async () => {
        throw new Error('words.csv is no longer stored.');
      },
    });
    await view.keep();
    expect(notify.notifyError).toHaveBeenCalledWith('words.csv is no longer stored.');
    expect(view.client.files.create).not.toHaveBeenCalled();
    expect(view.button().hasAttribute('aria-busy')).toBe(false);
  });

  it('says of a PDF that its text is kept', async () => {
    const view = await mount({ name: 'grammar.pdf' });
    expect((await view.items()).map((el) => el.textContent)).toEqual([
      'Keep text in project files',
    ]);
  });

  it('has Download where the file can be downloaded', async () => {
    const onDownload = vi.fn();
    const view = await mount({ onDownload });
    const items = await view.items();
    expect(items.map((el) => el.textContent)).toEqual(['Download', 'Keep in project files']);
    await view.step(() => items[0].click());
    expect(onDownload).toHaveBeenCalledTimes(1);
  });
});
