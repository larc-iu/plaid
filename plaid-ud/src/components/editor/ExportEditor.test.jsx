import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConlluDocument } from '../../domain/ConlluDocument.js';
import { rawDocFromConllu } from '../../../test/helpers/rawDoc.js';

// The file is written from this page's copy of the document, and an edit
// another tab saved (an XPOS, say) reached that copy only on a reload: the
// download left it out with no sign that it had.

const editor = vi.hoisted(() => ({ value: null }));
vi.mock('@ui/hooks/useDocumentEditor.js', () => ({ useDocumentEditor: () => editor.value }));
vi.mock('./ConlluPreview.jsx', () => ({ ConlluPreview: () => null }));

const { ExportEditor } = await import('./ExportEditor.jsx');

describe('the Export tab', () => {
  it('reads the document again when it opens', async () => {
    const reload = vi.fn(async () => {});
    editor.value = {
      doc: { name: 'd', toConllu: () => '# text = a', conlluLosses: () => [] },
      project: { name: 'p' },
      reload,
    };
    const view = await renderComponent(<ExportEditor />);
    expect(reload).toHaveBeenCalledTimes(1);
    await view.rerender(<ExportEditor />);
    expect(reload).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('says when the document could not be read again, until it is', async () => {
    const reload = vi.fn(async () => true).mockResolvedValueOnce(false);
    editor.value = {
      doc: { name: 'd', toConllu: () => '# text = a', conlluLosses: () => [] },
      project: { name: 'p' },
      reload,
    };
    const view = await renderComponent(<ExportEditor />);
    await view.step(async () => {});
    expect(view.container.querySelector('[role="alert"]').textContent).toContain(
      'The document could not be read again.',
    );
    const retry = [...view.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Retry',
    );
    await view.step(() => retry.click());
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await view.unmount();
  });

  // `toConllu` answers a placeholder line where it can write no file, and the
  // tab offered that line to copy and download.
  it('offers no file for a document with no tokens, and says why', async () => {
    const show = (raw) => {
      const doc = new ConlluDocument({ raw });
      editor.value = { doc, project: { name: 'p' }, reload: async () => {} };
      return renderComponent(<ExportEditor />);
    };
    const buttons = (view) => [...view.container.querySelectorAll('button')].map((b) => b.disabled);

    const raw = rawDocFromConllu('1\ta\t_\t_\t_\t_\t_\t_\t_\t_', 'd');
    const full = await show(structuredClone(raw));
    expect(buttons(full)).toEqual([false, false]);
    await full.unmount();

    for (const layer of raw.textLayers[0].tokenLayers) layer.tokens = [];
    const empty = await show(raw);
    expect(buttons(empty)).toEqual([true, true]);
    expect(empty.container.textContent).toContain('No tokens.');
    expect(empty.container.textContent).not.toContain('#');
    await empty.unmount();
  });
});
