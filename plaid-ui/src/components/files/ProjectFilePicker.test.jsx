import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent, all, texts } from '../../test/renderComponent.jsx';

const { notify } = vi.hoisted(() => ({ notify: { notifyError: vi.fn() } }));
vi.mock('../../lib/notify.js', () => notify);

const { ProjectFilePicker } = await import('./ProjectFilePicker.jsx');

const row = (id, name, size) => ({ id, name, size, createdAt: '2026-12-01T10:00:00Z' });
const FILES = [
  row('f1', 'nasu.wav', 9_000_000),
  row('f2', 'words.csv', 2_000),
  row('f3', 'corpus.txt', 5_000_000),
  row('f4', 'Atlas.pdf', 5_000_000),
  row('f5', 'scan.pdf', 100_000_001),
];

const mount = async ({ files = FILES, download, ...props } = {}) => {
  const client = {
    files: {
      list: vi.fn(async () => files),
      download: vi.fn(download ?? (async () => new Blob(['form,gloss\n']))),
    },
  };
  const onPick = vi.fn(async () => true);
  const onClose = vi.fn();
  const view = await renderComponent(
    <ProjectFilePicker
      client={client}
      projectId="p1"
      onPick={onPick}
      onClose={onClose}
      {...props}
    />,
  );
  const rows = () => all(document.body, '[role="dialog"] li button');
  const choose = (name) =>
    view.step(() =>
      rows()
        .find((el) => el.textContent.startsWith(name))
        .click(),
    );
  return { ...view, client, onPick, onClose, rows, choose };
};

beforeEach(() => vi.clearAllMocks());

describe('choosing one of the project files', () => {
  it('lists those a message can carry first, and the others with the reason', async () => {
    const view = await mount();
    expect(texts(document.body, '[role="dialog"] li button > span:first-child')).toEqual([
      'Atlas.pdf',
      'words.csv',
      'corpus.txt',
      'nasu.wav',
      'scan.pdf',
    ]);
    expect(view.rows().map((el) => el.disabled)).toEqual([false, false, true, true, true]);
    const said = view.rows().map((el) => el.textContent);
    expect(said[2]).toContain('Over the 4 MB limit');
    expect(said[3]).toContain('Not a kind the assistant reads');
    expect(said[4]).toContain('Over the 100 MB limit for a PDF');
    expect(view.client.files.download).not.toHaveBeenCalled();
  });

  it('hands over the chosen file, read, and closes', async () => {
    const view = await mount();
    await view.choose('words.csv');
    expect(view.client.files.download.mock.calls.map(([id]) => id)).toEqual(['f2']);
    const [[file]] = view.onPick.mock.calls;
    expect(file.name).toBe('words.csv');
    expect(await file.text()).toBe('form,gloss\n');
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open when the file was not taken', async () => {
    const view = await mount({ onPick: async () => false });
    await view.choose('Atlas.pdf');
    expect(view.onClose).not.toHaveBeenCalled();
    expect(view.rows()[0].hasAttribute('aria-disabled')).toBe(false);
  });

  it('hands over nothing once it is closed', async () => {
    let come;
    const view = await mount({ download: () => new Promise((r) => (come = r)) });
    await view.choose('words.csv');
    // One at a time.
    await view.choose('Atlas.pdf');
    expect(view.client.files.download).toHaveBeenCalledTimes(1);
    await view.unmount();
    come(new Blob(['x']));
    await new Promise((r) => setTimeout(r, 5));
    expect(view.onPick).not.toHaveBeenCalled();
  });

  it('says that a file is gone, and reads the list again', async () => {
    const view = await mount({
      download: async () => {
        throw Object.assign(new Error('HTTP 404'), { status: 404 });
      },
    });
    await view.choose('words.csv');
    expect(notify.notifyError).toHaveBeenCalledWith('words.csv is no longer on the server.');
    expect(view.client.files.list).toHaveBeenCalledTimes(2);
    expect(view.onClose).not.toHaveBeenCalled();
  });

  it('searches by name', async () => {
    const view = await mount();
    const box = document.querySelector('[role="dialog"] input');
    const type = (value) =>
      view.step(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, value);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('PDF');
    expect(view.rows()).toHaveLength(2);
    await type('nothing');
    expect(document.querySelector('[role="dialog"]').textContent).toContain('No matching files.');
  });

  it('takes none when the message is full', async () => {
    const view = await mount({ full: true });
    expect(view.rows().every((el) => el.disabled)).toBe(true);
    expect(document.querySelector('[role="dialog"]').textContent).toContain(
      'A message carries at most 5 files.',
    );
  });

  it('draws the first 100 of many', async () => {
    const many = Array.from({ length: 150 }, (_, i) => row(`m${i}`, `m${i}.txt`, 10));
    const view = await mount({ files: many });
    expect(view.rows()).toHaveLength(100);
    expect(document.querySelector('[role="dialog"]').textContent).toContain(
      'Showing the first 100 matches.',
    );
  });
});
