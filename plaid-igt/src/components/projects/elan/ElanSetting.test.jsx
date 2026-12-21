import { describe, it, expect, afterEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import importFr from '../../../locales/fr/import.json';
import { SettingLine } from './ElanSetting.jsx';

// A tier's marker as the French interface says it.

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
  await i18nTest.switchLanguage('en');
});

const tally = (n) => ({
  annotations: 3 * n,
  imported: 3 * n,
  why: {},
  whyFiles: {},
  first: {},
  fromWords: n,
  joined: n,
  joinedInto: new Set(['a']),
});

describe('a tier’s marker in French', () => {
  it('agrees with one value and with several (H-ACCESS-4)', async () => {
    await i18nTest.switchLanguage('fr', importFr);
    const marker = async (n) => {
      view = await renderComponent(
        <SettingLine setting={{ becomes: 'sentences' }} c={tally(n)} total={1} onShow={() => {}} />,
      );
      const text = view.container.querySelector('[data-row-marker]').textContent;
      await view.unmount();
      view = null;
      return text;
    };
    expect(await marker(1)).toBe('1 refaite à partir des mots, 1 réunie');
    expect(await marker(2)).toBe('2 refaites à partir des mots, 2 réunies');
  });
});

describe('a tier’s marker in an upload of several files', () => {
  it('says its counts are those of all the files, not the tab shown (RP41 M2)', async () => {
    view = await renderComponent(
      <SettingLine setting={{ becomes: 'sentences' }} c={tally(16)} total={4} onShow={() => {}} />,
    );
    expect(view.container.querySelector('[data-row-marker]').textContent).toBe(
      'All files: 16 rebuilt from words, 16 joined',
    );
  });
});
