import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all, texts, byText } from '../../test/renderComponent.jsx';
import { reloadHeld } from '../../lib/holdReload.js';

const { confirm, notify, saved } = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  notify: { notifyError: vi.fn(), notifySuccess: vi.fn() },
  saved: vi.fn(),
}));
vi.mock('../shared/ConfirmProvider.jsx', () => ({ useConfirm: () => confirm }));
vi.mock('../../lib/notify.js', () => notify);
vi.mock('../../lib/download.js', () => ({ saveBlob: saved }));

const { FilesTab } = await import('./FilesTab.jsx');

const FILES = [
  {
    id: 'f1',
    name: 'style guide.pdf',
    size: 1_200_000,
    createdBy: 'ana@x',
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'f2',
    name: 'Article.docx',
    size: 40_000,
    createdBy: 'bo@x',
    createdAt: '2026-12-03T10:00:00Z',
  },
  {
    id: 'f3',
    name: 'nasu.wav',
    size: 9_000_000,
    createdBy: 'ana@x',
    createdAt: '2026-12-02T10:00:00Z',
    document: { id: 'd1', name: 'Nasu story' },
  },
];

const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject }));
  return d;
};
const failure = (status, responseData, method = 'POST') =>
  Object.assign(new Error(`HTTP ${status}`), { status, responseData, method });

// A server that keeps what it is sent.
const fakeClient = ({
  files = FILES,
  max = 1000,
  room = null,
  serverRoom = 5e9,
  ...overrides
} = {}) => {
  const store = files.map((f) => ({ ...f }));
  const usedBytes = () => store.reduce((n, f) => n + f.size, 0);
  return {
    store,
    server: {
      limits: vi.fn(async () => ({ mediaFileBytes: max, projectFilesBytes: serverRoom })),
    },
    projects: {
      get: vi.fn(async () => ({ fileUsage: { usedBytes: usedBytes(), maxBytes: room } })),
      setFilesLimit: vi.fn(async () => ({})),
    },
    users: {
      get: vi.fn(async (id) => ({ id, displayName: { 'ana@x': 'Ana', 'bo@x': 'Bo' }[id] })),
    },
    files: {
      list: vi.fn(async () => store.map((f) => ({ ...f }))),
      get: vi.fn(async (id) => store.find((f) => f.id === id)),
      create: vi.fn(async (_p, file, { id }) => {
        const row = {
          id,
          name: file.name,
          size: file.size,
          createdBy: 'bo@x',
          createdAt: '2026-12-28T10:00:00Z',
        };
        store.push(row);
        return row;
      }),
      rename: vi.fn(async (id, name) =>
        Object.assign(
          store.find((f) => f.id === id),
          { name },
        ),
      ),
      delete: vi.fn(
        async (id) =>
          void store.splice(
            store.findIndex((f) => f.id === id),
            1,
          ),
      ),
      download: vi.fn(async () => new Blob(['x'])),
      ...overrides,
    },
  };
};

const tab = (client, props) => (
  <MemoryRouter>
    <FilesTab
      client={client}
      projectId="p1"
      canWrite
      documentHref={(p, d) => `/at/${p}/${d}`}
      {...props}
    />
  </MemoryRouter>
);
const mount = async ({ client = fakeClient(), ...props } = {}) => {
  const view = await renderComponent(tab(client, props));
  return { ...view, client };
};

const NAMES = 'tbody tr td:first-child button';
const names = (root) => texts(root, NAMES);
const cells = (root, row) => texts(all(root, 'tbody tr')[row], 'td').slice(0, 5);
const uploads = (root) => all(root, '[data-upload]');
const file = (name, size = 5) => new File(['x'.repeat(size)], name);
const choose = (root, files) => {
  const input = root.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
const typeInto = (el, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
// A Radix menu opens on the keyboard here: happy-dom has no real pointer.
const openMenu = async (view, id) => {
  await view.step(() => key(view.container.querySelector(`[data-file-menu="${id}"]`), 'Enter'));
  return all(document.body, '[role="menuitem"]');
};
const pick = async (view, id, label) => {
  const item = (await openMenu(view, id)).find((el) => el.textContent === label);
  await view.step(() => item.click());
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  confirm.mockResolvedValue(true);
});

describe('the list of files', () => {
  it('has name, size, who added it, when, and the document of a recording', async () => {
    const { container } = await mount();
    expect(names(container)).toEqual(['Article.docx', 'nasu.wav', 'style guide.pdf']);
    expect(cells(container, 1)).toEqual(['nasu.wav', '9 MB', 'Ana', 'Dec 2, 2026', 'Nasu story']);
    expect(cells(container, 0)[4]).toBe('');
    expect(byText(container, 'a', 'Nasu story').getAttribute('href')).toBe('/at/p1/d1');
  });

  it('asks for each person once', async () => {
    const { client } = await mount();
    expect(client.users.get.mock.calls.map(([id]) => id).sort()).toEqual(['ana@x', 'bo@x']);
  });

  it('says so when there are none', async () => {
    const { container } = await mount({ client: fakeClient({ files: [] }) });
    expect(container.textContent).toContain('No files.');
  });

  it('says a list that failed, and reads it again on Retry', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(failure(500, null, 'GET'))
      .mockResolvedValue(FILES);
    const { container, step } = await mount({ client: fakeClient({ list }) });
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain('No files.');
    await step(() => byText(container, 'button', 'Retry').click());
    expect(names(container)).toHaveLength(3);
  });

  it('pages a thousand files', async () => {
    const files = Array.from({ length: 1000 }, (_, i) => ({
      ...FILES[0],
      id: `n${i}`,
      name: `scan ${i}.pdf`,
    }));
    const { container } = await mount({ client: fakeClient({ files }) });
    expect(names(container)).toHaveLength(100);
    expect(container.textContent).toContain('1,000 files');
  });

  it('gives a reader downloads and nothing else', async () => {
    const view = await mount({ canWrite: false });
    const { container, step, client } = view;
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(byText(container, 'button', 'Upload')).toBeNull();
    for (const id of ['f1', 'f3']) {
      const items = await openMenu(view, id);
      expect(items.map((el) => el.textContent)).toEqual(['Download']);
      await step(() => items[0].click());
    }
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    drop.dataTransfer = { types: ['Files'], files: [file('a.txt')] };
    await step(() => container.querySelector('table').dispatchEvent(drop));
    expect(client.files.create).not.toHaveBeenCalled();
  });

  it('saves a download under the name of the file, waiting as long as it takes', async () => {
    const { container, step, client } = await mount();
    await step(() => byText(container, NAMES, 'Article.docx').click());
    expect(client.files.download.mock.calls[0]).toMatchObject(['f2', { timeout: null }]);
    expect(saved).toHaveBeenCalledWith(expect.any(Blob), 'Article.docx');
    expect(reloadHeld()).toBe(false);
  });

  it('says that a file someone else deleted is gone, and reads the list again', async () => {
    const client = fakeClient();
    client.files.download = vi.fn(async () => {
      client.store.splice(1, 1);
      throw failure(403, { error: 'no', unresolved: true }, 'GET');
    });
    const { container, step } = await mount({ client });
    await step(() => byText(container, NAMES, 'Article.docx').click());
    expect(notify.notifyError).toHaveBeenCalledWith('Article.docx is no longer on the server.');
    expect(names(container)).toEqual(['nasu.wav', 'style guide.pdf']);
  });
});

describe('renaming', () => {
  const box = (root) => root.querySelector('input[aria-label="File name"]');

  it('shows the new name before the server answers, and focus returns to the row', async () => {
    const answer = deferred();
    const view = await mount({ client: fakeClient({ rename: vi.fn(() => answer.promise) }) });
    const { container, step, client } = view;
    await pick(view, 'f1', 'Rename');
    const input = box(container);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'style guide'.length]);
    await step(() => typeInto(input, ' Zeta.pdf '));
    await step(() => key(input, 'Enter'));
    expect(client.files.rename).toHaveBeenCalledWith('f1', 'Zeta.pdf');
    expect(names(container)).toEqual(['Article.docx', 'nasu.wav', 'Zeta.pdf']);
    expect(document.activeElement.getAttribute('data-file-menu')).toBe('f1');
    await step(() => answer.resolve({}));
  });

  it('puts the old name back when the server refuses it, and says why', async () => {
    const view = await mount({
      client: fakeClient({
        rename: vi.fn().mockRejectedValue(failure(403, { error: 'no' }, 'PATCH')),
      }),
    });
    const { container, step } = view;
    await pick(view, 'f1', 'Rename');
    await step(() => typeInto(box(container), 'Zeta.pdf'));
    await step(() => key(box(container), 'Enter'));
    expect(names(container)).toContain('style guide.pdf');
    expect(notify.notifyError).toHaveBeenCalledTimes(1);
  });

  it('says that a file someone else deleted is gone, and takes its row away', async () => {
    const client = fakeClient();
    client.files.rename = vi.fn(async () => {
      client.store.shift();
      throw failure(403, { error: 'no', unresolved: true }, 'PATCH');
    });
    const view = await mount({ client });
    const { container, step } = view;
    await pick(view, 'f1', 'Rename');
    await step(() => typeInto(box(container), 'Zeta.pdf'));
    await step(() => key(box(container), 'Enter'));
    expect(notify.notifyError).toHaveBeenCalledWith('style guide.pdf is no longer on the server.');
    expect(names(container)).toEqual(['Article.docx', 'nasu.wav']);
  });

  it('writes nothing on Escape or for the same name', async () => {
    const view = await mount();
    const { container, step, client } = view;
    await pick(view, 'f1', 'Rename');
    await step(() => typeInto(box(container), 'Zeta.pdf'));
    await step(() => key(box(container), 'Escape'));
    await pick(view, 'f1', 'Rename');
    await step(() => key(box(container), 'Enter'));
    expect(box(container)).toBeNull();
    expect(client.files.rename).not.toHaveBeenCalled();
    expect(names(container)).toContain('style guide.pdf');
  });

  it('keeps a name the server would refuse in the box, with the reason', async () => {
    const view = await mount();
    const { container, step, client } = view;
    await pick(view, 'f1', 'Rename');
    for (const [typed, reason] of [
      ['a/b.pdf', 'A name cannot contain a slash, a backslash or a tab.'],
      ['  ', 'A file needs a name.'],
    ]) {
      await step(() => typeInto(box(container), typed));
      await step(() => key(box(container), 'Enter'));
      expect(box(container).value).toBe(typed);
      expect(container.querySelector('[role="alert"]').textContent).toBe(reason);
    }
    expect(client.files.rename).not.toHaveBeenCalled();
  });
});

describe('deleting', () => {
  it('asks first, takes the row away before the server answers, and moves to the next', async () => {
    const answer = deferred();
    const view = await mount({ client: fakeClient({ delete: vi.fn(() => answer.promise) }) });
    const { container, step, client } = view;
    confirm.mockResolvedValueOnce(false);
    await pick(view, 'f2', 'Delete');
    expect(client.files.delete).not.toHaveBeenCalled();
    await pick(view, 'f2', 'Delete');
    expect(names(container)).toEqual(['nasu.wav', 'style guide.pdf']);
    expect(document.activeElement.getAttribute('data-file-menu')).toBe('f3');
    await step(() => answer.resolve());
  });

  it('brings the row back when the server refuses', async () => {
    const view = await mount({
      client: fakeClient({ delete: vi.fn().mockRejectedValue(failure(500, null, 'DELETE')) }),
    });
    await pick(view, 'f2', 'Delete');
    expect(names(view.container)).toHaveLength(3);
    expect(notify.notifyError).toHaveBeenCalledTimes(1);
  });

  it('takes one someone else deleted first as deleted', async () => {
    const client = fakeClient();
    client.files.delete = vi.fn(async () => {
      client.store.splice(1, 1);
      throw failure(403, { error: 'no', unresolved: true }, 'DELETE');
    });
    const view = await mount({ client });
    await pick(view, 'f2', 'Delete');
    expect(names(view.container)).toEqual(['nasu.wav', 'style guide.pdf']);
    expect(notify.notifyError).not.toHaveBeenCalled();
  });

  it('does not delete a recording, and says why in the menu', async () => {
    const view = await mount();
    const item = (await openMenu(view, 'f3')).at(-1);
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain('nasu.wav is the recording of Nasu story.');
    await view.step(() => item.click());
    expect(confirm).not.toHaveBeenCalled();
    expect(view.client.files.delete).not.toHaveBeenCalled();
  });

  it('gives the same reason for a file that became a recording meanwhile', async () => {
    const document = { id: 'd2', name: 'Kana' };
    const client = fakeClient();
    client.files.delete = vi.fn(async () => {
      client.store[1].document = document;
      throw failure(409, { 'in-use': true, document }, 'DELETE');
    });
    const recordingReason = (v) => `${v.name} / ${v.document}`;
    const view = await mount({ client, recordingReason });
    await pick(view, 'f2', 'Delete');
    expect(notify.notifyError).toHaveBeenCalledWith('Article.docx / Kana');
    expect(byText(view.container, 'a', 'Kana')).not.toBeNull();
  });
});

describe('uploading', () => {
  it('sends the files one at a time, and each becomes a row', async () => {
    const answers = [deferred(), deferred()];
    const client = fakeClient();
    const { create } = client.files;
    client.files.create = vi.fn(async (...args) => {
      await answers[client.files.create.mock.calls.length - 1].promise;
      return create(...args);
    });
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('b.txt', 10), file('z.txt')]));
    expect(uploads(container)).toHaveLength(2);
    expect(client.files.create).toHaveBeenCalledTimes(1);
    expect(reloadHeld()).toBe(true);
    const { onProgress } = client.files.create.mock.calls[0][2];
    await step(() => onProgress({ loaded: 4, total: 100 }));
    expect(uploads(container)[0].textContent).toContain('4 bytes of 10 bytes');
    expect(container.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe(
      '40',
    );
    await step(() => onProgress({ loaded: 100, total: 100 }));
    expect(uploads(container)[0].textContent).toBe('b.txtProcessing…');

    await step(() => answers[0].resolve());
    expect(names(container)).toContain('b.txt');
    expect(uploads(container)).toHaveLength(1);
    await step(() => answers[1].resolve());
    expect(uploads(container)).toHaveLength(0);
    expect(names(container)).toHaveLength(5);
    expect(reloadHeld()).toBe(false);
    expect(notify.notifySuccess.mock.calls).toEqual([['2 files uploaded.']]);
  });

  it('takes files dropped on the table', async () => {
    const { container, step } = await mount();
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    drop.dataTransfer = { types: ['Files'], files: [file('dropped.csv')] };
    await step(() => container.querySelector('table').dispatchEvent(drop));
    expect(names(container)).toContain('dropped.csv');
  });

  // The browser opens a dropped file that nothing takes, which leaves the app.
  it.each([
    ['beside the table', true, 'body'],
    ['on the table by a reader', false, 'table'],
  ])('refuses a file dropped %s', async (_, canWrite, target) => {
    const { client, unmount } = await mount({ canWrite });
    const send = (type, at, types = ['Files']) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      e.dataTransfer = { types, files: [file('dropped.csv')] };
      document.querySelector(at).dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(send('dragover', target)).toBe(true);
    expect(send('drop', target)).toBe(true);
    // Text dragged into a box is the browser's to move.
    expect(send('drop', target, ['text/plain'])).toBe(false);
    expect(client.files.create).not.toHaveBeenCalled();
    await unmount();
    expect(send('drop', 'body')).toBe(false);
  });

  it('sends no file over the limit, empty, or unreadable, and says why', async () => {
    const folder = Object.assign(file('folder'), {
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }),
    });
    const { container, step, client } = await mount();
    await step(() =>
      choose(container, [file('big.wav', 1001), file('none.txt', 0), folder, file('ok.txt', 1000)]),
    );
    expect(uploads(container).map((li) => li.querySelector('span').textContent)).toEqual([
      'big.wav is over the 1 KB limit.',
      'none.txt is empty.',
      'folder cannot be read.',
    ]);
    // No second try would help the first two.
    expect(uploads(container).map((li) => texts(li, 'button'))).toEqual([
      ['Remove'],
      ['Remove'],
      ['Retry', 'Remove'],
    ]);
    expect(client.files.create.mock.calls.map(([, f]) => f.name)).toEqual(['ok.txt']);
    await step(() => uploads(container)[0].querySelector('button').click());
    expect(uploads(container)).toHaveLength(2);
  });

  it('stops one on Cancel, goes on to the next, and reads what the server has', async () => {
    const client = fakeClient();
    const { create } = client.files;
    client.files.create = vi.fn((p, f, opts) =>
      f.name === 'slow.wav'
        ? new Promise((_, reject) => {
            opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
          })
        : create(p, f, opts),
    );
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('slow.wav'), file('never.txt'), file('next.txt')]));
    await step(() => byText(uploads(container)[1], 'button', 'Cancel').click());
    await step(() => byText(uploads(container)[0], 'button', 'Cancel').click());
    expect(uploads(container)).toHaveLength(0);
    expect(client.files.create.mock.calls.map(([, f]) => f.name)).toEqual(['slow.wav', 'next.txt']);
    expect(names(container)).toContain('next.txt');
    expect(client.files.list.mock.calls.length).toBeGreaterThan(1);
    expect(notify.notifyError).not.toHaveBeenCalled();
  });

  it('tries a failed one again under the id of the first try', async () => {
    const client = fakeClient();
    const { create } = client.files;
    client.files.create = vi.fn(create).mockRejectedValueOnce(failure(0, null));
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('b.txt')]));
    expect(uploads(container)[0].textContent).toContain('b.txt: Failed to reach the server.');
    await step(() => byText(container, 'button', 'Retry').click());
    expect(names(container)).toContain('b.txt');
    const [first, second] = client.files.create.mock.calls.map(([, , { id }]) => id);
    expect(first).toBe(second);
  });

  it('shows a file an earlier try had made, renamed since', async () => {
    const client = fakeClient();
    client.files.create = vi.fn(async (_p, f, { id }) => {
      client.store.push({ ...FILES[0], id, name: 'renamed.txt', size: f.size });
      throw failure(409, { error: 'id-taken', id });
    });
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('b.txt')]));
    expect(names(container)).toContain('renamed.txt');
    expect(uploads(container)).toHaveLength(0);
  });

  it('says the limit the server named', async () => {
    const create = vi.fn().mockRejectedValue(failure(413, { error: 'x', 'max-bytes': 2_000_000 }));
    const { container, step } = await mount({ client: fakeClient({ create }) });
    await step(() => choose(container, [file('b.txt')]));
    expect(uploads(container)[0].textContent).toContain('b.txt is over the 2 MB limit.');
  });

  it('goes on after the page is left, and is there on the way back', async () => {
    const answers = [deferred(), deferred()];
    const client = fakeClient();
    const { create } = client.files;
    let n = 0;
    client.files.create = vi.fn(async (...args) => {
      await answers[n++].promise;
      return create(...args);
    });
    const first = await mount({ client });
    await first.step(() =>
      choose(first.container, [file('b.txt'), file('c.txt'), file('d.txt', 5000)]),
    );
    await first.unmount();
    await answers[0].resolve();
    const again = await mount({ client });
    await again.step(async () => {});
    expect(uploads(again.container)).toHaveLength(2);
    expect(names(again.container)).toContain('b.txt');
    await again.unmount();
    answers[1].reject(failure(500, null));
    await vi.waitFor(() => expect(notify.notifyError).toHaveBeenCalledTimes(1));
    expect(notify.notifyError.mock.calls[0]).toEqual([
      expect.stringMatching(/^c\.txt: /),
      'Not uploaded',
    ]);
  });

  it('keeps a file that lands while the list is being read', async () => {
    const client = fakeClient();
    const early = deferred();
    const { list } = client.files;
    client.files.list = vi.fn(list).mockReturnValueOnce(early.promise);
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('b.txt')]));
    await step(() => early.resolve(FILES));
    expect(names(container)).toContain('b.txt');
  });

  it('sends no file the project has no room for, and says how much is used', async () => {
    const client = fakeClient({
      files: [{ ...FILES[0], size: 1_240_000_000 }],
      room: 1_240_000_010,
    });
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('b.txt', 11), file('c.txt', 10), file('d.txt', 1)]));
    expect(client.files.create.mock.calls.map(([, f]) => f.name)).toEqual(['c.txt']);
    const said = (name) => `${name}: Over the project's file limit (1.2 GB of 1.2 GB used).`;
    expect(uploads(container).map((li) => li.querySelector('span').textContent)).toEqual([
      said('b.txt'),
      said('d.txt'),
    ]);
    // Room made since is found on Retry.
    await pick({ container, step }, 'f1', 'Delete');
    await step(() => byText(uploads(container)[0], 'button', 'Retry').click());
    expect(names(container)).toContain('b.txt');
  });

  it('says a refusal of the server in the same words, and sends when it cannot ask first', async () => {
    const create = vi.fn().mockRejectedValue(
      failure(413, {
        'project-full': true,
        'project-max-bytes': 5e9,
        'project-used-bytes': 4_960_000,
      }),
    );
    const client = fakeClient({ create });
    client.projects.get.mockRejectedValue(failure(0, null));
    const { container, step } = await mount({ client });
    await step(() => choose(container, [file('b.txt')]));
    expect(create).toHaveBeenCalledTimes(1);
    expect(uploads(container)[0].textContent).toContain(
      "b.txt: Over the project's file limit (5 MB of 5 GB used).",
    );
  });
});

describe('how much the files take', () => {
  const usage = (maxBytes, ownLimit = false) => ({
    fileUsage: { usedBytes: 0, maxBytes, ownLimit },
  });
  const line = (root) => root.querySelector('[data-file-usage]')?.textContent;
  const choices = () => all(document.body, '[role="radiogroup"] label').map((el) => el.textContent);
  const chosen = () => document.querySelector('[role="radiogroup"] input:checked').value;
  const press = (label) => byText(document.body, 'button', label);

  it('is one line that follows the list, with the limit where there is one', async () => {
    const view = await mount({ project: usage(5e9) });
    expect(line(view.container)).toBe('10.2 MB of 5 GB used');
    await pick(view, 'f2', 'Delete');
    await pick(view, 'f1', 'Delete');
    expect(line(view.container)).toBe('9 MB of 5 GB used');
    expect(byText(view.container, 'button', 'Change limit')).toBeFalsy();
    await view.unmount();
    expect(line((await mount({ project: usage(null) })).container)).toBe('10.2 MB used');
  });

  it('lets an admin set a limit for the project, no limit, or the server’s again', async () => {
    const client = fakeClient();
    const onLimitChanged = vi.fn();
    const { container, step } = await mount({
      client,
      project: usage(5e9),
      canSetLimit: true,
      onLimitChanged,
    });
    const open = () => step(() => byText(container, 'button', 'Change limit').click());
    await open();
    expect(choices()).toEqual(['Server setting (5 GB)', 'Limit for this project', 'No limit']);
    expect(chosen()).toBe('server');
    const size = document.querySelector('input[type="number"]');
    expect(size.value).toBe('5');
    await step(() => size.focus());
    expect(chosen(), 'Tab passing through the field chooses nothing').toBe('server');
    await step(() => typeInto(size, '0'));
    expect(chosen()).toBe('own');
    expect(press('Save').disabled).toBe(true);
    await step(() => typeInto(size, '12.5'));
    await step(() => press('Save').click());
    expect(client.projects.setFilesLimit).toHaveBeenLastCalledWith('p1', 12_500_000_000);
    expect(onLimitChanged).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    for (const [value, sent] of [
      ['none', 0],
      ['server', null],
    ]) {
      await open();
      await step(() => document.querySelector(`input[value="${value}"]`).click());
      await step(() => press('Save').click());
      expect(client.projects.setFilesLimit).toHaveBeenLastCalledWith('p1', sent);
    }
  });

  it('opens on the limit the project has, and stays open when the server refuses', async () => {
    const client = fakeClient({ serverRoom: null });
    client.projects.setFilesLimit.mockRejectedValue(failure(403, { error: 'no' }, 'PUT'));
    const { container, step } = await mount({
      client,
      project: usage(750_000_000, true),
      canSetLimit: true,
    });
    await step(() => byText(container, 'button', 'Change limit').click());
    expect(chosen()).toBe('own');
    expect(choices()[0]).toBe('Server setting (no limit)');
    expect(document.querySelector('input[type="number"]').value).toBe('750');
    expect(document.querySelector('[role="dialog"] select').value).toBe('MB');
    await step(() => press('Save').click());
    expect(notify.notifyError).toHaveBeenCalledWith(
      expect.any(String),
      'Failed to change the limit',
    );
    expect(press('Save').disabled).toBe(false);
  });
});
