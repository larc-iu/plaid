import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText } from '@ui/test/renderComponent.jsx';
import { reloadHeld } from '@ui/lib/holdReload.js';

const run = { result: null, during: null };
vi.mock('@/export/runExport', () => ({
  ExportCancelled: class ExportCancelled extends Error {},
  runExport: async (opts) => {
    if (run.during) await run.during(opts);
    if (run.result instanceof Error) throw run.result;
    return run.result;
  },
}));
const downloads = [];
vi.mock('@ui/lib/download.js', () => ({ saveBlob: (blob, name) => downloads.push(name) }));

const toasts = [];
vi.mock('@/utils/feedback', async (original) => ({
  ...(await original()),
  notifySuccess: (...said) => toasts.push(['success', ...said]),
  notifyWarning: (...said) => toasts.push(['warning', ...said]),
  notifyError: (error, title) => toasts.push(['error', error.message, title]),
}));

const { ExportRunner } = await import('./ExportRunner.jsx');

const PROJECT = {
  id: 'p1',
  name: 'P',
  config: {
    igt: { export: { presets: [{ id: 'x', name: 'Archive', format: 'plaid-igt-json' }] } },
  },
};

const mount = () =>
  renderComponent(
    <MemoryRouter>
      <ExportRunner
        client={{}}
        project={PROJECT}
        defaultScope={{ type: 'document', id: 'd1', name: 'D' }}
      />
    </MemoryRouter>,
  );

const exportButton = (root) => byText(root, 'button', 'Export');
const outcome = (root) => root.querySelector('[data-testid="export-outcome"]');

describe('ExportRunner', () => {
  beforeEach(() => {
    downloads.length = 0;
    toasts.length = 0;
    run.during = null;
  });

  // SCL5-2, SCL5-3: once every document is read the run writes and zips the
  // file for seconds. The page says so, and a Cancel pressed then saves nothing.
  it('says it is writing the file, and saves nothing when Cancel is pressed then', async () => {
    run.result = { filename: 'D.zip', blob: new Blob([]), warnings: [] };
    let finish;
    run.during = ({ onProgress }) => {
      onProgress({ done: 1, total: 1, name: null, writing: true });
      return new Promise((resolve) => (finish = resolve));
    };
    const view = await mount();
    await view.step(async () => exportButton(view.container).click());
    expect(view.container.textContent).toContain('Writing the file…');
    await view.step(async () => byText(view.container, 'button', 'Cancel').click());
    await view.step(async () => finish());
    expect(downloads).toEqual([]);
    await view.unmount();
  });

  it('says on the page, until dismissed, that an export failed and nothing was downloaded', async () => {
    run.result = new Error('"EP00" could not be read: Failed to reach the server.');
    const view = await mount();
    await view.step(async () => exportButton(view.container).click());
    expect(downloads).toEqual([]);
    const box = outcome(view.container);
    expect(box.getAttribute('data-tone')).toBe('error');
    expect(box.textContent).toContain('Failed to export');
    expect(box.textContent).toContain('"EP00" could not be read');
    expect(box.textContent).toContain('Nothing was downloaded.');
    await view.step(async () => box.querySelector('button[aria-label="Dismiss"]').click());
    expect(outcome(view.container)).toBeNull();
    await view.unmount();
  });

  it('exports ticked documents in number order by name, not in the order of the ticks (H-EXPORT-4)', async () => {
    run.result = { filename: 'P.zip', blob: new Blob([]), warnings: [] };
    let scope = null;
    run.during = async (opts) => {
      scope = opts.scope;
    };
    const documents = [
      { id: 'd1', name: 'Text 1' },
      { id: 'd10', name: 'Text 10' },
      { id: 'd2', name: 'Text 2' },
    ];
    const view = await renderComponent(
      <MemoryRouter>
        <ExportRunner client={{}} project={PROJECT} documents={documents} />
      </MemoryRouter>,
    );
    await view.step(async () =>
      view.container.querySelectorAll('input[name="export-scope"]')[1].click(),
    );
    for (const name of ['Text 10', 'Text 1', 'Text 2']) {
      const label = [...view.container.querySelectorAll('label')].find(
        (l) => l.textContent.trim() === name,
      );
      await view.step(async () => label.querySelector('input').click());
    }
    await view.step(async () => exportButton(view.container).click());
    expect(scope).toEqual({ type: 'documents', ids: ['d1', 'd2', 'd10'] });
    await view.unmount();
  });

  it.each([
    [
      'a file with warnings',
      { filename: 'D.zip', blob: new Blob([]), warnings: ['one', 'two'] },
      ['warning', 'Downloaded D.zip with 2 warnings'],
    ],
    ['a failure', new Error('no answer'), ['error', 'no answer', 'Failed to export']],
  ])('tells of %s in a toast when its panel went away during the run', async (_, result, said) => {
    run.result = result;
    let finish;
    run.during = () => new Promise((resolve) => (finish = resolve));
    const view = await mount();
    await view.step(async () => exportButton(view.container).click());
    expect(reloadHeld()).toBe(true);
    await view.unmount();
    expect(reloadHeld()).toBe(true);
    finish();
    await vi.waitFor(() => expect(toasts).toEqual([said]));
    expect(reloadHeld()).toBe(false);
  });

  const TWO = {
    ...PROJECT,
    config: {
      igt: {
        export: {
          presets: [
            { id: 'x', name: 'Archive', format: 'plaid-igt-json' },
            { id: 'y', name: 'Tiers', format: 'elan' },
          ],
        },
      },
    },
  };
  const element = (props) => (
    <MemoryRouter>
      <ExportRunner client={{}} project={TWO} documents={[]} {...props} />
    </MemoryRouter>
  );

  it('starts on the preset a link names, and on the first when there is none', async () => {
    for (const [initialPresetId, name] of [
      ['y', 'Tiers'],
      ['gone', 'Archive'],
      [null, 'Archive'],
    ]) {
      const view = await renderComponent(element({ initialPresetId }));
      const checked = view.container.querySelector('input[name="export-preset"]:checked');
      expect(checked.closest('label').textContent).toContain(name);
      await view.unmount();
    }
  });

  it('says each preset’s format by its name', async () => {
    const view = await renderComponent(element({}));
    const said = [...view.container.querySelectorAll('input[name="export-preset"]')].map((i) =>
      [...i.closest('label').querySelectorAll('span')].map((x) => x.textContent),
    );
    expect(said).toEqual([
      ['Archive', 'Plaid IGT JSON (lossless .zip archive)'],
      ['Tiers', 'ELAN annotation file (.eaf)'],
    ]);
    await view.unmount();
  });

  it('shows why nothing can be run, and still the run under way and how it ended', async () => {
    run.result = { filename: 'P.zip', blob: new Blob([]), warnings: ['one'] };
    let finish;
    run.during = () => new Promise((resolve) => (finish = resolve));
    const view = await renderComponent(element({ presetId: 'y' }));
    await view.step(async () => exportButton(view.container).click());
    await view.rerender(element({ presetId: 'y', blocked: 'Save first.' }));
    expect(byText(view.container, 'button', 'Cancel')).toBeTruthy();
    await view.step(async () => finish());
    expect(outcome(view.container).textContent).toContain('Downloaded P.zip with 1 warning');
    expect(view.container.textContent).toContain('Save first.');
    expect(exportButton(view.container)).toBeFalsy();
    await view.unmount();
  });

  it('lists the warnings of a finished export on the page', async () => {
    run.result = { filename: 'D.zip', blob: new Blob([]), warnings: ['one', 'two'] };
    const view = await mount();
    await view.step(async () => exportButton(view.container).click());
    expect(downloads).toEqual(['D.zip']);
    const box = outcome(view.container);
    expect(box.getAttribute('data-tone')).toBe('warning');
    expect(box.textContent).toContain('Downloaded D.zip with 2 warnings');
    expect([...box.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['one', 'two']);
    await view.unmount();
  });
});
