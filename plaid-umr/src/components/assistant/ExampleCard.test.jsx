import { describe, it, expect } from 'vitest';
import { renderComponent, all, byText } from '@ui/test/renderComponent.jsx';
import { ExampleCard } from './ExampleCard.jsx';

const CARD = {
  documentId: 'd1',
  documentName: 'Answers',
  sentence: 2,
  text: 'The dog barked.',
  penman: '(b / bark-01\n    :ARG0 (d / dog))',
  focus: ['d'],
  words: [
    { index: 1, text: 'The' },
    { index: 2, text: 'dog' },
    { index: 3, text: 'barked' },
  ],
  lines: [],
};

const mount = (card) => renderComponent(<ExampleCard c={card} projectId="p1" />);

describe('ExampleCard', () => {
  it('opens on the graph, under a link to the sentence and its text', async () => {
    const { container, unmount } = await mount(CARD);
    const link = container.querySelector('a');
    expect(link.getAttribute('href')).toBe('#/projects/p1/documents/d1/annotate?sent=2&var=d');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.title).toBe('Open this document in the editor');
    expect(link.textContent).toBe('Answers, sentence 2, node d');
    expect(container.querySelector('[dir="auto"]').textContent).toBe('The dog barked.');
    expect(container.querySelector('[data-cited]').textContent).toContain('(d / dog)');
    expect(
      all(container, 'button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]),
    ).toEqual([
      ['Graph', 'true'],
      ['Words', 'false'],
    ]);
    await unmount();
  });

  it('switches to the words and back', async () => {
    const { container, step, unmount } = await mount(CARD);
    await step(() => byText(container, 'button', 'Words').click());
    expect(container.querySelector('pre')).toBeNull();
    expect(container.querySelector('table').textContent).toBe('123Thedogbarked');
    expect(byText(container, 'button', 'Words').getAttribute('aria-pressed')).toBe('true');
    await step(() => byText(container, 'button', 'Graph').click());
    expect(container.querySelector('pre')).not.toBeNull();
    await unmount();
  });

  it('offers no switch for a sentence nobody has annotated', async () => {
    const { container, unmount } = await mount({ ...CARD, penman: '', view: 'graph' });
    expect(container.querySelector('table')).not.toBeNull();
    expect(byText(container, 'button', 'Graph')).toBeNull();
    expect(container.querySelector('button').closest('.hidden')).not.toBeNull();
    await unmount();
  });
});
