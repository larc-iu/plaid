import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { eaf, wav } from '../../../plaid-convert/test/fixtures.js';
import { describe as describeFiles } from '../../../plaid-convert/tool/index.js';
import { mountScreen } from './screen.jsx';
import { choicesOf } from './choices.js';
import { withRename } from '@/import/elan/settings';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const step = (fn = () => {}) =>
  act(async () => {
    await fn();
    await settle();
  });
const asFile = (f) => new File([f.bytes], f.name);

let host;
let home;
let slot;
let unmount;
let states;
const mount = async (files) => {
  host = document.createElement('div');
  home = document.createElement('section');
  slot = document.createElement('div');
  slot.id = 'action';
  home.append(slot);
  document.body.append(host, home);
  states = [];
  await act(async () => {
    unmount = mountScreen(host, {
      files,
      title: 'Convert',
      slot,
      home,
      onState: (s) => states.push(s),
    });
  });
  for (let i = 0; i < 60 && !host.querySelector('select[data-becomes]'); i += 1) await step();
};
afterEach(async () => {
  if (unmount) await act(async () => unmount());
  unmount = null;
  host?.remove();
  home?.remove();
});

const menu = (key) => host.querySelector(`[data-row-key="${key}"] select[data-becomes]`);
const choose = (key, value) =>
  step(() => {
    const el = menu(key);
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
const KEYS = {
  A: 'A',
  wd: 'A > wd@ (Symbolic_Subdivision)',
  mb: 'A > wd@ > mb@ (Symbolic_Subdivision)',
  ge: 'A > wd@ > mb@ > ge@ (Symbolic_Association)',
  ft: 'A > ft@ (Symbolic_Association)',
  nt: 'nt@',
};

describe('the ELAN screen on the converter page', () => {
  it('says a file with no tiers is not read and keeps Convert off, and says nothing of recordings (H15, L8)', async () => {
    const empty = new File(
      [
        '<?xml version="1.0" encoding="UTF-8"?><ANNOTATION_DOCUMENT><HEADER/><TIME_ORDER/></ANNOTATION_DOCUMENT>',
      ],
      'empty.eaf',
    );
    await mount([asFile(eaf()), empty]);
    expect(host.textContent).toContain('empty.eaf not read');
    expect(host.textContent).toContain('This file has no tiers.');
    for (const [key, value] of [
      [KEYS.A, 'sentences'],
      [KEYS.wd, 'words'],
      [KEYS.mb, 'morphemes'],
    ])
      if (menu(key)?.value === '') await choose(key, value);
    expect(states.at(-1).ready).toBe(false);
    expect(host.textContent).not.toMatch(/recording/);
  });

  it('goes through two patterns, keeps the page’s card in place, and gives the converter’s choices', async () => {
    const files = [eaf(), eaf('river.eaf', { media: null, note: true }), wav()].map(asFile);
    await mount(files);
    // Two patterns, their tabs buttons with no address, the card the page's.
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual([
      expect.stringContaining('Pattern 1'),
      expect.stringContaining('Pattern 2'),
    ]);
    expect(tabs.every((t) => t.tagName === 'BUTTON' && !t.getAttribute('href'))).toBe(true);
    expect(host.querySelector('#import-card').textContent).toContain('Convert');
    expect(slot.closest('section[aria-labelledby="import-card"]')).not.toBeNull();
    expect(host.classList.contains('plaid-screen')).toBe(true);
    // No assistant, no vocabulary, no Import on the page.
    expect(host.textContent).not.toMatch(/Assistant|Create vocabulary|Import \d/);
    // The screen says what the page does: convert, never import.
    expect(host.querySelector('[data-choice-help="out"]').textContent).toContain('Not converted.');
    expect(host.textContent).not.toMatch(/\bimport/i);
    expect(states.at(-1).ready).toBe(false);

    await choose(KEYS.A, 'sentences');
    await choose(KEYS.wd, 'words');
    await choose(KEYS.mb, 'morphemes');
    // Under the morphemes, no preset: ge waits for a person (2026-12-21).
    expect(menu(KEYS.ge).value).toBe('');
    expect(host.querySelector('[data-next-structure]')).toBeNull();
    await choose(KEYS.ge, 'onMorpheme');
    const next = host.querySelector('[data-next-structure]');
    expect(next.tagName).toBe('BUTTON');
    expect(next.textContent).toContain('Go to pattern 2');
    await step(() => next.click());
    expect(host.querySelector('[role="tab"][aria-selected="true"]').textContent).toContain(
      'Pattern 2',
    );
    expect(states.at(-1).ready).toBe(false);
    await choose(KEYS.nt, 'onDocument');
    for (let i = 0; i < 30 && !states.at(-1).ready; i += 1) await step();
    const { choices } = states.at(-1);
    expect(states.at(-1).ready).toBe(true);
    expect(choices.roles.value).toMatchObject({
      [KEYS.A]: 'sentences',
      [KEYS.wd]: 'words',
      [KEYS.mb]: 'morphemes',
      [KEYS.nt]: 'onDocument',
    });
    expect(choices.fieldNames.value[KEYS.nt]).toBe('nt');
    // Every tier the file's speaker A, named as the file names it.
    expect(choices.speakers.value).toEqual({ A: 'A' });
    // A name typed for the sentences' speaker renames A for the converter.
    const tab1 = [...host.querySelectorAll('[role="tab"]')][0];
    await step(() => tab1.click());
    await step(() => host.querySelector('button[data-speaker-open][title="Speaker of A"]').click());
    const box = host.querySelector('input[aria-label="Speaker of A"]');
    await step(() => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
      setter.call(box, 'Ana');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await step(() =>
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    for (let i = 0; i < 30 && states.at(-1).choices.speakers.value.A !== 'Ana'; i += 1)
      await step();
    expect(states.at(-1).choices.speakers.value).toEqual({ A: 'Ana' });
    // The converter settles on them with nothing left to choose.
    const plain = [eaf(), eaf('river.eaf', { media: null, note: true }), wav()];
    const said = await describeFiles(plain, { from: 'eaf', choices: states.at(-1).choices });
    expect(said.problems).toEqual([]);
    expect(said.choices.speakers.value).toEqual({ A: 'Ana' });

    // Gone, the page's element is back where it was.
    await act(async () => unmount());
    unmount = null;
    expect(slot.parentElement).toBe(home);
    expect(host.classList.contains('plaid-screen')).toBe(false);
  });

  it('after the foot’s last button, gives the focus to Convert once it is on, else to the tiers (LOW-1)', async () => {
    for (const follows of [true, false]) {
      await mount([eaf()].map(asFile));
      const run = document.createElement('button');
      run.setAttribute('data-screen-action', '');
      run.disabled = true;
      slot.append(run);
      // The page turns Convert on as the screen says it is ready.
      states.push = (st) => {
        Array.prototype.push.call(states, st);
        if (follows) run.disabled = !st.ready;
      };
      const last = states.length;
      await choose(KEYS.A, 'sentences');
      const foot = host.querySelector('[data-leave-out]');
      expect(foot.textContent).toMatch(/^Leave out \d+ unassigned$/);
      await step(() => foot.click());
      for (let i = 0; i < 30 && !states.at(-1).ready; i += 1) await step();
      expect(states.length).toBeGreaterThan(last);
      for (let i = 0; i < 10 && document.activeElement === document.body; i += 1) await step();
      expect(document.activeElement).toBe(
        follows ? run : host.querySelector('section[aria-label="Tiers"]'),
      );
      run.remove();
      await act(async () => unmount());
      unmount = null;
      host.remove();
      home.remove();
    }
  });

  it('says why a gray value is not converted, on hover, in the page’s words', async () => {
    await mount([eaf()].map(asFile));
    expect(host.querySelector('[data-gray-help]').textContent).toBe(
      'Gray values are not converted.',
    );
    await choose(KEYS.A, 'sentences');
    await choose(KEYS.mb, 'morphemes');
    await choose(KEYS.wd, 'out');
    const box = host.querySelector('[data-drawn-tier^="mb"] [data-annotation]');
    expect(box.dataset.why).toBe('noUnit');
    await step(() => box.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })));
    const tip = document.querySelector('[data-value-tip]:not([data-state="closed"])');
    expect(tip.textContent).toMatch(/Not converted: wd@A is left out\.$/);
  });

  it('names a tier on Sentences under another on Sentences in the page’s words, and Convert stays on', async () => {
    await mount([eaf()].map(asFile));
    await choose(KEYS.A, 'sentences');
    await choose(KEYS.wd, 'words');
    await choose(KEYS.mb, 'morphemes');
    await choose(KEYS.ge, 'glosses');
    expect(host.querySelector('[data-doubled]')).toBeNull();
    await choose(KEYS.ft, 'sentences');
    expect([...host.querySelectorAll('[data-doubled]')].map((p) => p.textContent)).toEqual([
      'ft@ is under A, and both are assigned to Sentences. Each sentence will be converted twice.',
    ]);
    for (let i = 0; i < 30 && !states.at(-1).ready; i += 1) await step();
    expect(states.at(-1).ready).toBe(true);
  });

  it('reads no recording', async () => {
    await mount([eaf(), wav()].map(asFile));
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(host.textContent).not.toContain('lake.wav');
  });
});

describe('choicesOf', () => {
  const file = {
    fileName: 'a.eaf',
    linguisticTypes: {},
    tiers: ['tx@A', 'tx@B', 'w', 'ft', 'dc'].map((id) => ({ id, annotations: [] })),
  };

  it('gives every setting, and a field name only where there is one', () => {
    const settings = new Map([
      ['A', { becomes: 'sentences', field: 'A' }],
      ['w', { becomes: 'words' }],
      ['ft', { becomes: 'onSentence', field: 'Translation' }],
    ]);
    expect(choicesOf(settings, [file])).toEqual({
      roles: { value: { A: 'sentences', w: 'words', ft: 'onSentence' } },
      fieldNames: { value: { A: 'A', ft: 'Translation' } },
      speakers: { value: { A: 'A', B: 'B', 'w in w': '', 'ft in ft': '', 'dc in dc': '' } },
    });
  });

  it('gives each speaker’s name and each tier’s own speaker where a speaker means something', () => {
    const settings = withRename(
      new Map([
        ['tx@', { becomes: 'sentences' }],
        ['w', { becomes: 'words', speaker: 'Ana' }],
        ['ft', { becomes: 'out' }],
        ['dc', { becomes: 'onDocument', speaker: 'X' }],
      ]),
      'A',
      'Ana',
    );
    const choices = choicesOf(settings, [file]);
    expect(Object.keys(choices.roles.value)).toEqual(['tx@', 'w', 'ft', 'dc']);
    expect(choices.speakers).toEqual({ value: { A: 'Ana', B: 'B', 'w in w': 'Ana' } });
  });
});
