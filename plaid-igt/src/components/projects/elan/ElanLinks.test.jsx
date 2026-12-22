import { describe, it, expect, afterEach } from 'vitest';
import { eafOf, screenOf } from '@/test/elanScreen.js';

// Pointing at In Plaid marks the drawing, and the other way round.

let screen;
afterEach(async () => {
  await screen?.close();
  screen = null;
});

const FILE = eafOf([
  {
    id: 'tx',
    anns: [
      ['s1', 0, 1000, 'perros mi'],
      ['s2', 1000, 2000, 'sin palabras'],
    ],
  },
  {
    id: 'wd',
    parent: 'tx',
    anns: [
      ['w1', 's1', 'perros'],
      ['w2', 's1', 'mi'],
    ],
  },
  {
    id: 'mb',
    parent: 'wd',
    anns: [
      ['m1', 'w1', 'perro'],
      ['m2', 'w1', '-s'],
      ['m3', 'w2', 'mi'],
    ],
  },
  {
    id: 'ge',
    parent: 'mb',
    type: 'assoc',
    anns: [
      ['g1', 'm1', 'dog'],
      ['g2', 'm2', '-PL'],
      ['g3', 'm3', 'my'],
    ],
  },
  { id: 'ft', parent: 'tx', type: 'assoc', anns: [['f1', 's1', 'my dogs']] },
]);

const over = (el) =>
  screen.step(() => el.dispatchEvent(new Event('pointerover', { bubbles: true })));
const preview = () => screen.host.querySelector('section[aria-label="Preview"]');
const part = (text) =>
  [...preview().querySelectorAll('[data-part]')].filter((x) => x.textContent === text);
const box = (ann) => screen.host.querySelector(`[data-annotation="${ann}"]`);
const lit = () => ({
  drawing: [...screen.host.querySelectorAll('[data-annotation][data-lit]')].map(
    (x) => x.dataset.annotation,
  ),
  preview: [...preview().querySelectorAll('[data-part][data-lit]')].map((x) => x.textContent),
});
const open = async () => {
  screen = await screenOf([['a.eaf', FILE]]);
  await screen.assign({
    tx: 'sentences',
    wd: 'words',
    mb: 'morphemes',
    ge: 'glosses',
    ft: 'onSentence',
  });
};

describe('marking between the drawing and the preview', () => {
  it('marks nothing until something is pointed at, then both sides, and nothing after', async () => {
    await open();
    expect(lit()).toEqual({ drawing: [], preview: [] });
    await over(part('-PL')[0]);
    expect(lit()).toEqual({ drawing: ['g2'], preview: ['-PL'] });
    await over(part('perros')[0]);
    expect(lit().drawing).toEqual(['w1']);
    await over(part('-s')[0]);
    expect(lit().drawing).toEqual(['m2']);
    await over(part('my dogs')[0]);
    expect(lit().drawing).toEqual(['f1']);
    await over(box('m1'));
    expect(lit()).toEqual({ drawing: ['m1'], preview: ['perro'] });
    // The sentence is shown as its words, so it is them.
    await over(box('s1'));
    expect(lit().preview).toEqual(['perros', 'mi']);
    await over(preview());
    expect(lit()).toEqual({ drawing: [], preview: [] });
  });

  it('marks the sentence a word was made of where no tier has it', async () => {
    await open();
    await screen.step(() => screen.button('Show next sentence').click());
    await over(part('palabras')[0]);
    expect(lit()).toEqual({ drawing: ['s2'], preview: ['sin', 'palabras'] });
  });

  it('is one stop of the Tab key, the arrows going from part to part', async () => {
    await open();
    const stops = () => [...preview().querySelectorAll('[data-part][tabindex="0"]')];
    expect(stops().map((x) => x.textContent)).toEqual(['perros']);
    await screen.step(() => stops()[0].focus());
    expect(lit().drawing).toEqual(['w1']);
    const key = (k) =>
      screen.step(() =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
        ),
      );
    await key('ArrowRight');
    expect(lit()).toEqual({ drawing: ['m1'], preview: ['perro'] });
    await key('ArrowDown');
    expect(lit().drawing).toEqual(['m2']);
    await key('ArrowLeft');
    await key('ArrowUp');
    await key('ArrowUp');
    expect(document.activeElement.textContent).toBe('perros');
    expect(stops()).toHaveLength(1);
    await screen.step(() => document.activeElement.blur());
    expect(lit()).toEqual({ drawing: [], preview: [] });
  });
});
