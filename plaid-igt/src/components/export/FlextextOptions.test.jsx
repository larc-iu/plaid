import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { FlextextOptions } from './FlextextOptions.jsx';

// A preset's metadata mapping is stored. Opening a preset that has none
// proposes nothing (existing presets got theirs from a backfill), so an
// untouched preset is never changed by being looked at.
describe('FlextextOptions', () => {
  it('opens a preset without a metadata mapping and changes nothing', async () => {
    const onChange = vi.fn();
    const layers = {
      orthographies: [],
      sentFields: [],
      wordFields: [],
      morphFields: [],
      fieldLangs: {},
      documentMetadata: ['Title', 'Source'],
    };
    const view = await renderComponent(
      <FlextextOptions options={{ langs: {}, fieldMap: {} }} layers={layers} onChange={onChange} />,
    );
    await view.step(async () => {});
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Document metadata');
    await view.unmount();
  });

  const LAYERS = {
    orthographies: [],
    sentFields: [],
    wordFields: [],
    morphFields: [],
    fieldLangs: {},
    documentMetadata: [],
  };
  const notices = async (options, layers) => {
    const view = await renderComponent(
      <FlextextOptions
        options={{ langs: {}, fieldMap: {}, ...options }}
        layers={{ ...LAYERS, ...layers }}
        onChange={() => {}}
      />,
    );
    const text = [...document.querySelectorAll('span')]
      .map((s) => s.textContent)
      .filter((s) => s.includes('both go out as'));
    const placeholders = [...document.querySelectorAll('input')].map((i) => i.placeholder);
    await view.unmount();
    return { text: [...new Set(text)], placeholders };
  };

  it('says when the baseline and an orthography go out under one tag, and which are not exported', async () => {
    const layers = { orthographies: ['Кириллица', 'IPA', 'New'] };
    const { text, placeholders } = await notices(
      { langs: { orthographies: { Кириллица: 'und', IPA: 'ipa' } } },
      layers,
    );
    expect(text).toEqual([
      'Baseline text and Кириллица both go out as Word text (txt) in und. FLEx keeps one value per writing system. Give one of them its own tag.',
    ]);
    expect(placeholders).toEqual(['und', 'Not exported', 'Not exported', 'Not exported', 'en']);
    // Two empty boxes are two orthographies left out, not a clash.
    expect((await notices({}, layers)).text).toEqual([]);
  });

  it('says when a metadata field goes out as a second title in the language of the name', async () => {
    const layers = { documentMetadata: ['Title', 'Genre'] };
    const langs = { baseline: 'lez' };
    const at = (entry) => notices({ langs, metadataMap: { Title: entry } }, layers);
    expect((await at({ type: 'title' })).text).toEqual([
      'Document name and Title both go out as Title in lez. FLEx keeps one value per writing system. Give one of them its own tag.',
    ]);
    expect((await at({ type: 'title', lang: 'en' })).text).toEqual([]);
    expect((await notices({ langs }, layers)).text).toEqual([]);
  });
});
