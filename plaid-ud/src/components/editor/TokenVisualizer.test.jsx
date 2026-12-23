import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// The Token Visualization is a data surface, so it follows the rule the
// annotation grid follows: LAYOUT takes the document's direction, a VALUE
// takes its own. An Arabic sentence's badges ran left to right under a text
// box that showed the same words right to left.

vi.mock('../../utils/feedback.jsx', () => ({ notifyError: vi.fn() }));

const { TokenVisualizer } = await import('./TokenVisualizer.jsx');

// "قرأ الولد": read.PST the.boy.
const TEXT = 'قرأ الولد';
const words = [
  { id: 'w1', begin: 0, end: 3 },
  { id: 'w2', begin: 4, end: 9 },
];
const sentences = [{ id: 's1', begin: 0, end: 9 }];

const mount = (props) =>
  renderComponent(
    <TokenVisualizer
      text={TEXT}
      originalText={TEXT}
      sentenceTokens={sentences}
      wordTokens={words}
      {...props}
    />,
  );

describe('the Token Visualization', () => {
  // H3-3-1: a sentence that begins on text no token covers (a line's leading
  // spaces, a deleted `«`) showed no start and ran into the block before.
  it("marks each sentence's first token as its start, wherever in the sentence it begins", async () => {
    const text = '  Hello there.\n« Second line.';
    const view = await mount({
      text,
      originalText: text,
      textDirection: 'ltr',
      sentenceTokens: [
        { id: 's1', begin: 0, end: 15 },
        { id: 's2', begin: 15, end: 29 },
      ],
      wordTokens: [
        { id: 'w1', begin: 2, end: 7 },
        { id: 'w2', begin: 8, end: 13 },
        { id: 'w3', begin: 13, end: 14 },
        { id: 'w4', begin: 17, end: 23 },
        { id: 'w5', begin: 24, end: 28 },
        { id: 'w6', begin: 28, end: 29 },
      ],
    });
    const starts = all(view.container, '[data-sent-start="true"]').map((b) => b.textContent);
    expect(starts).toEqual(['Hello', 'Second']);
    const blocks = all(view.container, '[data-sentence-block]');
    expect(blocks.map((b) => b.dataset.sentenceBlock)).toEqual(['s1', 's2']);
    await view.unmount();
  });

  it('lays the badges out in the document direction, each badge on its own', async () => {
    const view = await mount({ textDirection: 'rtl' });
    const box = view.container.querySelector('[dir="rtl"]');
    expect(box).not.toBeNull();
    const badges = all(box, '[data-mwt]');
    expect(badges.map((b) => b.textContent)).toEqual(['قرأ', 'الولد']);
    expect(badges.every((b) => b.getAttribute('dir') === 'auto')).toBe(true);
    // The help line under the badges is chrome, outside the mirrored block.
    expect(box.contains(view.container.querySelector('p'))).toBe(false);
    await view.unmount();
  });

  it('mirrors the untokenized text too', async () => {
    const view = await mount({ textDirection: 'rtl', wordTokens: [] });
    const box = view.container.querySelector('[dir="rtl"]');
    expect(box?.textContent).toBe(TEXT);
    await view.unmount();
  });

  it('says to make tokens only where they can be made', async () => {
    const lineOf = async (props) => {
      const view = await mount({ textDirection: 'ltr', wordTokens: [], ...props });
      const line = view.container.querySelector('p').textContent;
      await view.unmount();
      return line;
    };
    expect(await lineOf({ onWordCreate: () => {} })).toContain('Tokenize the text');
    expect(await lineOf({})).toBe('No tokens.');
  });

  it('stays left to right for a left-to-right document', async () => {
    const view = await mount({
      text: 'The dog',
      originalText: 'The dog',
      wordTokens: [
        { id: 'w1', begin: 0, end: 3 },
        { id: 'w2', begin: 4, end: 7 },
      ],
      sentenceTokens: [{ id: 's1', begin: 0, end: 7 }],
      textDirection: 'ltr',
    });
    expect(view.container.querySelector('[dir="rtl"]')).toBeNull();
    expect(view.container.querySelector('[dir="ltr"]')).not.toBeNull();
    await view.unmount();
  });

  it('keeps the stale-token count left to right inside a mirrored block', async () => {
    // "3 tokens no longer match" in an RTL paragraph moves its full stop to
    // the left. The line is chrome, not the document's text.
    const view = await mount({ textDirection: 'rtl', text: 'xyz', originalText: TEXT });
    const note = all(view.container, 'p').find((p) => p.textContent.includes('no longer match'));
    expect(note?.getAttribute('dir')).toBe('ltr');
    await view.unmount();
  });

  // Unsaved text is a plain fact, not a fault: a warm banner means broken.
  it('says the positions are against the unsaved text as plain information', async () => {
    const view = await mount({ text: 'xyz', originalText: TEXT });
    const line = all(view.container, '[data-tone]').find((n) =>
      n.textContent.includes('Token positions are shown against the unsaved text.'),
    );
    expect(line.getAttribute('data-tone')).toBe('info');
    await view.unmount();
  });
});

describe('a sentence whose final period no word holds', () => {
  it('keeps the period on its own sentence line, not at the start of the next (N1-CASCADE)', async () => {
    const text = 'the dog barks.\nall good.';
    const view = await renderComponent(
      <TokenVisualizer
        text={text}
        originalText={text}
        sentenceTokens={[
          { id: 's1', begin: 0, end: 15 },
          { id: 's2', begin: 15, end: 24 },
        ]}
        wordTokens={[
          { id: 'w1', begin: 0, end: 3 },
          { id: 'w2', begin: 4, end: 7 },
          { id: 'w3', begin: 8, end: 13 },
          { id: 'w4', begin: 15, end: 18 },
          { id: 'w5', begin: 19, end: 23 },
        ]}
      />,
    );
    const blocks = all(view.container, '[data-sentence-block]').map((b) => b.textContent);
    expect(blocks).toEqual(['the dog barks.\n', 'all good.']);
    await view.unmount();
  });
});

describe('letters deleted in the text box and not saved', () => {
  it('shows each stretch of the text once', async () => {
    const view = await renderComponent(
      <TokenVisualizer
        text={'bark.\nCats meow.'}
        originalText={'Dogs bark.\nCats meow.'}
        sentenceTokens={[
          { id: 's1', begin: 0, end: 11 },
          { id: 's2', begin: 11, end: 21 },
        ]}
        wordTokens={[
          { id: 'w2', begin: 5, end: 9 },
          { id: 'w3', begin: 9, end: 10 },
          { id: 'w4', begin: 11, end: 15 },
          { id: 'w5', begin: 16, end: 20 },
        ]}
      />,
    );
    const blocks = all(view.container, '[data-sentence-block]').map((b) => b.textContent);
    expect(blocks.join('')).toBe('bark.\nCats meow');
  });
});
