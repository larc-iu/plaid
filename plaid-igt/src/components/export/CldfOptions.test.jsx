import { describe, it, expect } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { CldfOptions } from './CldfOptions.jsx';

const LAYERS = {
  orthographies: [],
  sentFields: [],
  wordFields: [],
  morphFields: [],
  fieldLangs: {},
  documentMetadata: [],
};

// The notice for a project with no language identity links to the settings
// section that sets it, by its own address: old settings addresses are not
// redirected.
describe('CldfOptions', () => {
  it('links a project without languages to its General settings', async () => {
    const view = await renderComponent(
      <MemoryRouter>
        <CldfOptions
          options={{}}
          layers={LAYERS}
          languages={null}
          projectId="p1"
          onChange={() => {}}
        />
      </MemoryRouter>,
    );
    const link = [...view.container.querySelectorAll('a')].find((a) =>
      a.textContent.includes('Set the languages in Settings'),
    );
    expect(link?.getAttribute('href')).toBe('/projects/p1/general');
    // Not set yet is a plain fact: the export works, nothing is broken.
    expect(link.closest('[data-tone]').getAttribute('data-tone')).toBe('info');
    await view.unmount();
  });

  it('offers a tier as a column of its own unless that very tier fills a CLDF column', async () => {
    const layers = {
      ...LAYERS,
      orthographies: ['IPA'],
      wordFields: ['Gloss', 'IPA'],
      morphFields: ['Gloss'],
      sentFields: ['Translation'],
    };
    const offered = async (options) => {
      const view = await renderComponent(
        <MemoryRouter>
          <CldfOptions
            options={options}
            layers={layers}
            languages={null}
            projectId="p1"
            onChange={() => {}}
          />
        </MemoryRouter>,
      );
      const rows = [...view.container.querySelectorAll('label')]
        .filter((l) => l.querySelector('[role="switch"]'))
        .map((l) => l.textContent.trim());
      await view.unmount();
      return rows.filter((r) => /Gloss|IPA|Translation/.test(r));
    };
    expect(
      await offered({
        glossField: 'Gloss',
        glossScope: 'word',
        translationField: 'Translation',
        primaryText: 'IPA',
      }),
    ).toEqual(['IPA (word)', 'Gloss (morpheme)']);
    expect(await offered({ glossField: 'Gloss', glossScope: 'morpheme' })).toEqual([
      'Translation (sentence)',
      'Gloss (word)',
      'IPA (word)',
      'IPA (orthography)',
    ]);
  });
});
