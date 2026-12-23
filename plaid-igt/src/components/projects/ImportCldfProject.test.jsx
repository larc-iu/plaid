import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { renderComponent, texts } from '@ui/test/renderComponent.jsx';

const auth = vi.hoisted(() => ({
  client: { server: { limits: async () => ({}) } },
  user: { id: 'u', isAdmin: true },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
// The run is a stand-in that ends at once, with the warnings the test gives.
const run = vi.hoisted(() => ({ warnings: [] }));
vi.mock('@/hooks/useProjectImportRun', () => ({
  useProjectImportRun: () => {
    const [stage, setStage] = useState('pick');
    return {
      stage,
      setStage,
      results: stage === 'done' ? { imported: 1, failures: [], warnings: run.warnings } : null,
      projectIdRef: { current: 'p1' },
      start: ({ onWarning }) => {
        for (const w of run.warnings) onWarning(w, { document: 'Story' });
        setStage('done');
      },
    };
  },
}));

const { ImportCldfProject } = await import('./ImportCldfProject.jsx');

const TERMS = 'http://cldf.clld.org/v1.0/terms.rdf#';
const list = { separator: '\t', null: [] };
const FILES = {
  'cldf-metadata.json': JSON.stringify({
    'dc:conformsTo': `${TERMS}TextCorpus`,
    'dc:title': 'Lake',
    tables: [
      {
        url: 'examples.csv',
        'dc:conformsTo': `${TERMS}ExampleTable`,
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: `${TERMS}id` },
            { name: 'Primary_Text', propertyUrl: `${TERMS}primaryText` },
            { name: 'Analyzed_Word', propertyUrl: `${TERMS}analyzedWord`, ...list },
            { name: 'POS', ...list },
          ],
        },
      },
      {
        url: 'entries.csv',
        'dc:conformsTo': `${TERMS}EntryTable`,
        tableSchema: { columns: [{ name: 'ID', propertyUrl: `${TERMS}id` }] },
      },
    ],
  }),
  'examples.csv': 'ID,Primary_Text,Analyzed_Word,POS\r\n1,a dog,a\tdog,D\tN\r\n',
};

const open = async () => {
  const view = await renderComponent(
    <MemoryRouter>
      <ImportCldfProject />
    </MemoryRouter>,
  );
  const zip = zipSync(Object.fromEntries(Object.entries(FILES).map(([p, s]) => [p, strToU8(s)])));
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File([zip], 'lake.zip')] });
  await view.step(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await vi.waitFor(async () => {
    await view.step(async () => {});
    expect(view.container.textContent).toContain('Other columns');
  });
  return view;
};
const importButton = (view) =>
  [...view.container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Create project and import',
  );

describe('ImportCldfProject', () => {
  it('shows what reading the dataset said', async () => {
    const view = await open();
    expect(texts(view.container, 'li')).toContain(
      'Table file missing from the archive: entries.csv',
    );
    await view.unmount();
  });

  it('imports nothing while a column that is on has no field name', async () => {
    const view = await open();
    expect(importButton(view).disabled).toBe(false);
    const box = [...view.container.querySelectorAll('input')].find((i) => i.value === 'POS');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const type = (value) =>
      view.step(async () => {
        set.call(box, value);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type(' ');
    expect(importButton(view).disabled).toBe(true);
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(view.container.textContent).toContain('Every imported column needs a field name.');
    await type('Tag');
    expect(importButton(view).disabled).toBe(false);
    expect(view.container.textContent).not.toContain('Every imported column needs a field name.');
    await view.unmount();
  });

  it('lists every warning of the import, under its text', async () => {
    run.warnings = Array.from({ length: 48 }, (_, i) => `Example ${i + 1}: no text left.`);
    const view = await open();
    await view.step(async () => importButton(view).click());
    const shown = texts(view.container, 'li');
    for (const w of run.warnings) expect(shown).toContain(w);
    expect(texts(view.container, 'p')).toContain('48 warnings');
    expect(texts(view.container, 'p')).toContain('Story');
    await view.unmount();
  });
});
