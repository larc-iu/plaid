import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import vocabulariesFr from '@/locales/fr/vocabularies.json';
import { settle } from '@/domain/test-helpers.js';
import { ReplaceDialog } from './ReplaceDialog.jsx';

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
}));

const setValue = (id, value) => {
  const el = document.getElementById(id);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const buttons = () => all(document.body, 'button');

const mount = (props) =>
  renderComponent(
    <ReplaceDialog
      open
      onOpenChange={() => {}}
      vocabularyId="v1"
      vocabularyName="Lexicon"
      tagsetFor={() => null}
      canRename={false}
      client={{}}
      onApplied={async () => {}}
      {...props}
    />,
  );

describe('Find and replace in a vocabulary', () => {
  // bulk-edit-r5#3
  it('names the tagset that refuses a value', async () => {
    const tagset = { mode: 'closed', delimiters: '', values: [{ value: 'V' }] };
    const view = await mount({
      fields: [{ name: 'pos', type: 'text', tagset: 'Word classes' }],
      tagsetFor: () => tagset,
      items: [{ id: 'a', form: 'kai', metadata: { pos: 'V' } }],
    });
    await view.step(() => setValue('vocab-replace-find', 'V'));
    await view.step(() => setValue('vocab-replace-with', 'X'));
    expect(document.body.textContent).toContain(
      '1 value would fall outside the Word classes tagset and cannot be written.',
    );
    await view.unmount();
  });

  // x-i18n-rtl-r1#2
  describe('in French', () => {
    // The catalogs that hold this dialog's words, as each app loads them.
    beforeAll(() => i18nTest.switchLanguage('fr', vocabulariesFr));
    afterAll(() => i18nTest.switchLanguage('en'));

    it("shows the field's French name and stores the English one in the History", async () => {
      const labels = [];
      const view = await mount({
        fields: [{ name: 'gloss', type: 'text' }],
        items: [{ id: 'a', form: 'kai', metadata: { gloss: 'eat' } }],
        send: async (label) => {
          labels.push(label);
          return { landed: true };
        },
      });
      expect(document.body.textContent).toContain('Glose');
      await view.step(() => setValue('vocab-replace-find', 'eat'));
      await view.step(() => setValue('vocab-replace-with', 'go'));
      await view.step(async () => {
        buttons().at(-2).click();
        await settle(5);
      });
      expect(labels).toEqual(['Replace “eat” → “go” in Gloss of Lexicon']);
      await view.unmount();
    });
  });
});
