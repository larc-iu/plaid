import { beforeEach, describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { metadataFreqQuery } from '@/domain/refusedMetadata.js';
import { DocumentMetadataSettings } from './DocumentMetadataSettings.jsx';

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

// The settings table over a store that keeps, as core does, only what is
// written: the fields that are on.
const storeOf = (documentMetadata) => ({
  id: 'p1',
  textLayers: [],
  config: {
    igt: {
      tagsets: { Genres: { mode: 'suggest', delimiters: '', values: [] } },
      documentMetadata,
    },
  },
});
const mount = async (documentMetadata, store = storeOf(documentMetadata)) => {
  const setConfig = (_id, _ns, key, value) => (store.config.igt[key] = value);
  const client = {
    projects: { get: async () => structuredClone(store), setConfig },
    query: async () => ({ results: [] }),
    withOperation: async (_label, fn) => fn(),
    batched: async (fn) => fn({ projects: { setConfig } }),
  };
  const Page = () => {
    const [project, setProject] = useState(() => structuredClone(store));
    return (
      <MemoryRouter>
        <DocumentMetadataSettings
          project={project}
          projectId="p1"
          client={client}
          tagsetNames={['Genres']}
          onProjectUpdate={async () => setProject(structuredClone(store))}
        />
      </MemoryRouter>
    );
  };
  const view = await renderComponent(<Page />);
  const control = (label) => view.container.querySelector(`[aria-label="${label}"]`);
  const press = (label) =>
    view.step(async () => {
      control(label).click();
      await new Promise((r) => setTimeout(r, 0));
    });
  return { ...view, store, control, press, stored: () => store.config.igt.documentMetadata };
};

beforeEach(() => sessionStorage.clear());

describe('Settings > Document metadata', () => {
  it('gives a built-in field switched off and on again its tagset back', async () => {
    const page = await mount([{ name: 'Genre', tagset: 'Genres' }]);
    await page.press('Disable Genre');
    expect(page.stored()).toEqual([]);
    await page.press('Enable Genre');
    expect(page.stored()).toEqual([{ name: 'Genre', tagset: 'Genres' }]);
    await page.unmount();
  });

  it('gives it back after a reload of the page too, while the tagset is there', async () => {
    const before = await mount([{ name: 'Genre', tagset: 'Genres' }]);
    await before.press('Disable Genre');
    await before.unmount();
    const page = await mount(null, before.store);
    await page.press('Enable Genre');
    expect(page.stored()).toEqual([{ name: 'Genre', tagset: 'Genres' }]);
    await page.press('Disable Genre');
    await page.unmount();
    page.store.config.igt.tagsets = {};
    const later = await mount(null, page.store);
    await later.press('Enable Genre');
    expect(later.stored()).toEqual([{ name: 'Genre' }]);
    await later.unmount();
  });

  it('moves a field only among those that are on', async () => {
    const page = await mount([{ name: 'A' }, { name: 'B' }]);
    expect(page.control('Move B down').disabled).toBe(true);
    expect(page.control('Move Genre up').disabled).toBe(true);
    await page.press('Move A down');
    expect(page.stored()).toEqual([{ name: 'B' }, { name: 'A' }]);
    await page.unmount();
  });

  it('stores a field’s place in the document list with the field, and only when chosen', async () => {
    const page = await mount([{ name: 'Status', tagset: 'Genres' }, { name: 'Date' }]);
    const box = (name) => page.control(`Show ${name} in document list`);
    expect(box('Status').checked).toBe(false);
    expect(box('Genre').disabled).toBe(true);
    await page.press('Show Status in document list');
    expect(page.stored()).toEqual([
      { name: 'Status', tagset: 'Genres', inList: true },
      { name: 'Date' },
    ]);
    expect(box('Status').checked).toBe(true);
    // Another change of the table keeps it.
    await page.press('Move Status down');
    expect(page.stored()[1]).toEqual({ name: 'Status', tagset: 'Genres', inList: true });
    await page.press('Show Status in document list');
    expect(page.stored()).toEqual([{ name: 'Date' }, { name: 'Status', tagset: 'Genres' }]);
    await page.unmount();
    // Read back on a page opened later.
    const later = await mount([{ name: 'Status', inList: true }]);
    expect(later.control('Show Status in document list').checked).toBe(true);
    await later.unmount();
  });

  it('gives a built-in field switched off and on again its place in the list back', async () => {
    const page = await mount([{ name: 'Genre', inList: true }]);
    await page.press('Disable Genre');
    await page.press('Enable Genre');
    expect(page.stored()).toEqual([{ name: 'Genre', inList: true }]);
    await page.unmount();
  });
});

describe('the values of a metadata field with a period in its name', () => {
  it('are asked for by the whole name', () => {
    expect(metadataFreqQuery('p1', 'dc.genre').return.group).toEqual(['?d.metadata.dc\\.genre']);
  });
});
