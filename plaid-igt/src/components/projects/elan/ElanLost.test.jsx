import { act } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { eafOf, screenOf } from '@/test/elanScreen.js';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import importFr from '../../../locales/fr/import.json';
import { ElanLost } from './ElanLost.jsx';
import { CONVERT_WORDS, HostWords, IMPORT_WORDS } from './hostWords.js';

// The Import card's stepper through the values not imported, on the
// converter's page, which says "converted".

let screen;
afterEach(async () => {
  await screen?.close();
  screen = null;
});

const tx = {
  id: 'tx',
  anns: [
    ['a1', 0, 1000, 'uno'],
    ['a2', 3000, 4000, 'dos'],
  ],
};
// Two patterns, each with notes in no sentence, the second's with a value
// that has its times from the note over it.
const FILES = [
  [
    'a.eaf',
    eafOf([
      tx,
      {
        id: 'note',
        anns: [
          ['n1', 1500, 2000, 'zz'],
          ['n2', 0, 500, 'ok'],
        ],
      },
    ]),
  ],
  [
    'b.eaf',
    eafOf([
      tx,
      { id: 'more', anns: [['m1', 5000, 6000, 'late']] },
      {
        id: 'under',
        parent: 'more',
        anns: [
          ['u1', 'm1', 'one'],
          ['u2', 'm1', 'two'],
        ],
      },
    ]),
  ],
];

const line = () => screen.host.querySelector('[data-lost]');
const said = () => line()?.querySelector('span').textContent ?? null;
const marked = () =>
  [...screen.host.querySelectorAll('[data-marked]')].map((x) => x.textContent).join();
const tip = () => document.querySelector('[data-value-tip]:not([data-state="closed"])');
const press = (label) =>
  screen.step(() => {
    const b = screen.button(label);
    b.focus();
    b.click();
  });
const tab = () => screen.host.querySelector('[role="tab"][data-state="active"]').textContent;

describe('the stepper through the values not imported', () => {
  it('goes to each in turn, its tab and file shown, marked, with its reason, and round', async () => {
    screen = await screenOf(FILES);
    expect(line()).toBeNull();
    await screen.assign({ tx: 'sentences', note: 'onSentence' });
    await screen.step(() => screen.host.querySelectorAll('[role="tab"]')[1].focus());
    await screen.assign({ more: 'onSentence', under: 'onSentence' });
    expect(said()).toBe('4 not converted');
    expect(tip()).toBeNull();

    await press('Show next value not converted');
    expect(said()).toBe('Value 1 of 4 not converted');
    expect(tab()).toContain('Pattern 1');
    expect(marked()).toBe('zz');
    expect(tip().textContent).toContain('zzNot converted: not inside any sentence.');

    await press('Show next value not converted');
    expect(tab()).toContain('Pattern 2');
    expect(marked()).toBe('late');
    // A value with no times of its own is drawn at those over it.
    await press('Show next value not converted');
    expect(marked()).toBe('one');
    await press('Show next value not converted');
    expect(marked()).toBe('two');
    await press('Show next value not converted');
    expect(said()).toBe('Value 1 of 4 not converted');
    expect(marked()).toBe('zz');
    await press('Show previous value not converted');
    expect(said()).toBe('Value 4 of 4 not converted');

    // The reason goes with the focus, the mark stays.
    await screen.step(() => screen.host.querySelector('select[data-becomes]').focus());
    expect(tip()).toBeNull();
    expect(marked()).toBe('two');
    // The drawing stepped elsewhere, the line says how many again.
    await press('Show previous sentence');
    expect(said()).toBe('4 not converted');
    await press('Show previous value not converted');
    expect(said()).toBe('Value 3 of 4 not converted');
  });

  it('is not there once every value is imported or its tier left out', async () => {
    screen = await screenOf([FILES[0]]);
    await screen.assign({ tx: 'sentences', note: 'onSentence' });
    expect(said()).toBe('1 not converted');
    await screen.assign({ note: 'out' });
    expect(line()).toBeNull();
  });

  it('says why a value in no sentence drawn is not imported', async () => {
    const file = eafOf([tx, { id: 'note', anns: [['n1', 9000, 9500, 'zz']] }]).replaceAll(
      / TIME_VALUE="9[05]00"/g,
      '',
    );
    screen = await screenOf([['a.eaf', file]]);
    await screen.assign({ tx: 'sentences', note: 'onSentence' });
    await press('Show next value not converted');
    expect(screen.host.querySelector('[data-missing]').textContent).toBe(
      '“zz” (note, a.eaf) is in no sentence shown here. Not converted: not inside any sentence.',
    );
    await screen.assign({ note: 'onDocument' });
    expect(screen.host.querySelector('[data-missing]')).toBeNull();
  });

  it('takes the outline off a value whose tier is reassigned so that it is imported', async () => {
    screen = await screenOf(FILES);
    await screen.assign({ tx: 'sentences', note: 'onSentence' });
    await press('Show next value not converted');
    expect(marked()).toBe('zz');
    // Another setting that does not import it leaves the outline.
    await screen.assign({ note: 'onWord' });
    expect(marked()).toBe('zz');
    await screen.assign({ note: 'onDocument' });
    expect(marked()).toBe('');
    expect(tip()).toBeNull();
  });

  it('outlines a value Show one points at that is imported, such as one joined', async () => {
    const file = eafOf([
      tx,
      {
        id: 'note',
        anns: [
          ['n1', 0, 400, 'one'],
          ['n2', 500, 900, 'two'],
        ],
      },
    ]);
    screen = await screenOf([['a.eaf', file]]);
    await screen.assign({ tx: 'sentences', note: 'onSentence' });
    await screen.step(() =>
      screen.host
        .querySelector('[data-row-name="note"]')
        .querySelector('[data-row-marker]')
        .click(),
    );
    await screen.step(() =>
      screen.host.querySelector('[data-row-name="note"] [data-row-detail] button').click(),
    );
    expect(marked()).toBe('one');
  });

  it('steps nowhere while the build is behind the settings', async () => {
    const lost = [{ file: 'a.eaf', ann: 'n1' }];
    for (const busy of [true, false]) {
      const onStep = vi.fn();
      const view = await renderComponent(
        <ElanLost lost={lost} shown={null} busy={busy} onStep={onStep} onLeave={() => {}} />,
      );
      const next = view.container.querySelector('[aria-label="Show next value not imported"]');
      next.focus();
      await act(async () => next.click());
      expect(onStep).toHaveBeenCalledTimes(busy ? 0 : 1);
      // The focus stays for the next press.
      expect(document.activeElement).toBe(next);
      await view.unmount();
    }
  });

  it('writes the count and the place in one number format, in French too', async () => {
    const lost = Array.from({ length: 16000 }, (_, i) => ({ file: 'a.eaf', ann: `n${i}` }));
    const saidOf = async (words, shown) => {
      const view = await renderComponent(
        <HostWords.Provider value={words}>
          <ElanLost lost={lost} shown={shown} busy={false} onStep={() => {}} onLeave={() => {}} />
        </HostWords.Provider>,
      );
      const text = view.container.querySelector('span').textContent;
      await view.unmount();
      return text;
    };
    const at = { file: 'a.eaf', ann: 'n1233' };
    expect(await saidOf(IMPORT_WORDS, null)).toBe('16,000 not imported');
    expect(await saidOf(IMPORT_WORDS, at)).toBe('Value 1,234 of 16,000 not imported');
    expect(await saidOf(CONVERT_WORDS, at)).toBe('Value 1,234 of 16,000 not converted');
    await i18nTest.switchLanguage('fr', importFr);
    try {
      const n = (x) => new Intl.NumberFormat('fr').format(x);
      expect(await saidOf(IMPORT_WORDS, null)).toBe(`${n(16000)} non importées`);
      expect(await saidOf(IMPORT_WORDS, at)).toBe(`Valeur non importée ${n(1234)} sur ${n(16000)}`);
      expect(await saidOf(CONVERT_WORDS, at)).toBe(
        `Valeur non convertie ${n(1234)} sur ${n(16000)}`,
      );
    } finally {
      await i18nTest.switchLanguage('en');
    }
  });
});
