import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { SentenceRow } from './SentenceRow.jsx';
import { EditorSessionContext } from './editorSession.js';

// The read-only gloss line under the words: IGT's morphemes and glosses of
// the same tokens. "dogs del bark", where "del" is a multi-word token.

vi.mock('../../../utils/feedback.jsx', () => ({ notifyWarning: vi.fn() }));

const SESSION = {
  isReadOnly: false,
  onAnnotationUpdate: vi.fn(() => Promise.resolve()),
  visibleFields: { lemma: true, xpos: true, upos: true, feats: false, gloss: true },
  vocab: {},
  validators: {},
  descriptions: {},
  colors: {},
  reviewable: () => false,
};

const row = (id, form, word, parts = 1) => ({
  token: { id, begin: 0, end: 1, metadata: {} },
  tokenForm: form,
  wordForm: form,
  word,
  wordHasMultipleMorphemes: parts > 1,
  form: { id: `${id}-f`, metadata: {} },
  lemma: { id: `${id}-l`, value: form, metadata: {} },
  xpos: { id: `${id}-x`, value: '', metadata: {} },
  upos: { id: `${id}-u`, value: 'NOUN', metadata: {} },
  feats: [],
  spanIds: { form: `${id}-f`, lemma: `${id}-l`, upos: `${id}-u`, xpos: `${id}-x`, features: [] },
});

const del = { id: 'w2', metadata: {} };
const tokens = [
  row('t1', 'dogs', { id: 'w1', metadata: {} }),
  row('t2', 'de', del, 2),
  row('t3', 'el', del, 2),
  row('t4', 'bark', { id: 'w3', metadata: {} }),
];

// As domain/interlinearRows.js gives it.
const GLOSS = {
  lines: [
    { kind: 'word', layer: { id: 'wg', name: 'Word gloss' }, perWord: [['_'], ['bark']] },
    { kind: 'forms', layer: null, perWord: [['dog', 's'], ['bark']] },
    { kind: 'morpheme', layer: { id: 'en', name: 'Gloss (en)' }, perWord: [['dog', 'PL'], ['_']] },
    { kind: 'morpheme', layer: { id: 'fr', name: 'Gloss (fr)' }, perWord: [['chien', '_'], ['_']] },
  ],
  joiners: [['', '-'], []],
  columns: [0, -1, -1, 1],
};

const mountRow = ({ gloss = GLOSS, session = {} } = {}) =>
  renderComponent(
    <EditorSessionContext.Provider value={{ ...SESSION, onToggleField: vi.fn(), ...session }}>
      <SentenceRow
        sentenceData={{ tokens, relations: [], enhancedRelations: [], lemmaSpans: [] }}
        gloss={gloss}
        totalTokensBefore={0}
        sentenceIndex={0}
      />
    </EditorSessionContext.Provider>,
  );

const texts = (el, sel) => all(el, sel).map((n) => n.textContent);

describe('the gloss line', () => {
  it('lies under each word that has its own token, and under a multi-word token’s words lies nothing', async () => {
    const { container, unmount } = await mountRow();
    const columns = all(container, '.token-column');
    const cells = columns.map((c) => c.querySelector('.gloss-cell'));
    expect(cells.every(Boolean)).toBe(true);
    expect(cells[1].textContent).toBe('');
    expect(cells[2].textContent).toBe('');
    // dogs: no word gloss, then dog-s over dog-PL and chien.
    expect(texts(cells[0], '.gloss-morpheme:first-of-type .gloss-line')).toEqual([
      'dog',
      'dog',
      'chien',
    ]);
    expect(texts(cells[0], '.gloss-joiner')).toEqual(['-']);
    expect(texts(cells[3], ':scope > .gloss-line')).toEqual(['bark']);
    // All four blocks are as tall, and so is the header, so the rows stay level.
    const heights = [...cells.map((c) => c.style.height)];
    const header = container.querySelector('.labels-column .row-label[role="button"]');
    expect(new Set([...heights, header.style.height]).size).toBe(1);
    await unmount();
  });

  it('sets grammatical tags in small caps and leaves the forms as they are', async () => {
    const { container, unmount } = await mountRow();
    expect(texts(container, '.gloss-cell .plaid-sc')).toEqual(['PL']);
    expect(all(container, '.gloss-line--form .plaid-sc').length).toBe(0);
    await unmount();
  });

  it('names each line by its layer, and reads each value in its own direction', async () => {
    const { container, unmount } = await mountRow({ session: { textDirection: 'rtl' } });
    const lines = all(all(container, '.token-column')[0], '.gloss-line');
    expect(lines.map((l) => l.getAttribute('title'))).toContain('Gloss (fr)');
    expect(lines.every((l) => l.getAttribute('dir') === 'auto')).toBe(true);
    await unmount();
  });

  it('cannot be edited or focused', async () => {
    const { container, unmount } = await mountRow();
    expect(
      all(container, '.gloss-cell input, .gloss-cell button, .gloss-cell [tabindex]').length,
    ).toBe(0);
    expect(all(container, '.gloss-cell [contenteditable]').length).toBe(0);
    await unmount();
  });

  it('has a header in the row labels that hides it, as the other rows are hidden', async () => {
    const onToggleField = vi.fn();
    const { container, unmount } = await mountRow({ session: { onToggleField } });
    const header = all(container, '.labels-column .row-label').find((l) =>
      l.textContent.includes('GLOSS'),
    );
    expect(header.getAttribute('title')).toBe('Hide GLOSS');
    header.click();
    expect(onToggleField).toHaveBeenCalledWith('gloss');
    await unmount();
  });

  it('hidden, keeps an empty row in every column and its header to show it again', async () => {
    const { container, unmount } = await mountRow({
      session: { visibleFields: { ...SESSION.visibleFields, gloss: false } },
    });
    expect(all(container, '.gloss-cell').length).toBe(0);
    const header = all(container, '.labels-column .row-label').find((l) =>
      l.textContent.includes('GLOSS'),
    );
    expect(header.getAttribute('title')).toBe('Show GLOSS');
    await unmount();
  });

  it('is not there, nor its header, in a sentence with no gloss line', async () => {
    const { container, unmount } = await mountRow({ gloss: null });
    expect(all(container, '.gloss-cell').length).toBe(0);
    expect(texts(container, '.labels-column .row-label').some((t) => t.includes('GLOSS'))).toBe(
      false,
    );
    await unmount();
  });
});
