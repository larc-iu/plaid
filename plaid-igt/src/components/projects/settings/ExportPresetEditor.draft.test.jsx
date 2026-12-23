import { beforeEach, describe, it, expect, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider.jsx';
import { hasUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { discoverExportLayers } from '@/export/exportLayers';
import { newPreset } from '@/export/presets';

// A preset's edit until it is saved: every way out asks about it, a save on
// its way leaves what is typed meanwhile, and the runner below stays.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));
const runner = { props: null, mounts: 0 };
vi.mock('@/components/export/ExportRunner.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    ExportRunner: (props) => {
      runner.props = props;
      useEffect(() => {
        runner.mounts += 1;
      }, []);
      return null;
    },
  };
});

const { ExportPresetEditor } = await import('./ExportPresetEditor.jsx');

const DOCUMENTS = [{ id: 'd1', name: 'One' }];

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const button = (text) => all(document.body, 'button').find((b) => b.textContent.trim() === text);
const nameBox = () => document.getElementById('preset-name');

const open = async () => {
  const server = { id: 'p1', config: {}, textLayers: [] };
  const preset = newPreset('elan', discoverExportLayers(server), 'Course');
  server.config.igt = { export: { presets: [preset] } };
  // A save answers when the test says so.
  const saves = [];
  const client = {
    projects: {
      get: async () => structuredClone(server),
      setConfig: async (_id, ns, key, value) => {
        await new Promise((resolve) => saves.push(resolve));
        server.config[ns] = { ...server.config[ns], [key]: structuredClone(value) };
      },
    },
  };
  const view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/export/x']}>
      <ConfirmProvider>
        {' '}
        <Routes>
          <Route path="/projects/p1/export" element={<p>The list</p>} />
          <Route
            path="*"
            element={
              <ExportPresetEditor
                projectId="p1"
                client={client}
                documents={DOCUMENTS}
                presetId={preset.id}
              />
            }
          />
        </Routes>
      </ConfirmProvider>
    </MemoryRouter>,
  );
  await view.step(settle);
  const type = (value) =>
    view.step(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(nameBox(), value);
      nameBox().dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
  const press = (text) =>
    view.step(async () => {
      button(text).click();
      await settle();
    });
  return { view, server, saves, type, press };
};

describe('Export preset editor, an edit not saved yet', () => {
  beforeEach(() => {
    runner.props = null;
    runner.mounts = 0;
  });

  it('hands the runner the documents, and keeps it while the preset is edited', async () => {
    const { view, type } = await open();
    expect(runner.props).toMatchObject({ documents: DOCUMENTS, blocked: null });
    await type('Course 2');
    expect(runner.props.blocked).toBe('Save to run this preset.');
    await type('Course');
    expect(runner.props.blocked).toBeNull();
    expect(runner.mounts).toBe(1);
    await view.unmount();
  });

  it('is asked about on every way out, once', async () => {
    const { view, type, press } = await open();
    expect(hasUnsavedDraft()).toBeNull();
    await type('Course 2');
    expect(hasUnsavedDraft()).not.toBeNull();
    await press('Back to export presets');
    expect(document.body.textContent).toContain(
      'The change to this export preset is not saved. Leaving loses it.',
    );
    await press('Leave');
    await vi.waitFor(() => expect(document.body.textContent).toContain('The list'));
    expect(hasUnsavedDraft()).toBeNull();
    await view.unmount();
  });

  it('keeps what is changed while a save runs, as a change not saved', async () => {
    const { view, server, saves, type, press } = await open();
    await type('Course 2');
    await press('Save');
    await type('Course 23');
    await view.step(async () => {
      saves.shift()();
      await settle();
    });
    expect(server.config.igt.export.presets[0].name).toBe('Course 2');
    expect(nameBox().value).toBe('Course 23');
    expect(button('Save').disabled).toBe(false);
    await press('Save');
    await view.step(async () => {
      saves.shift()();
      await settle();
    });
    expect(server.config.igt.export.presets[0].name).toBe('Course 23');
    expect(hasUnsavedDraft()).toBeNull();
    await view.unmount();
  });
});
