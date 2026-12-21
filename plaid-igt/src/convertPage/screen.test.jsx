import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { eaf, wav } from '../../../plaid-convert/test/fixtures.js';
import { describe as describeFiles } from '../../../plaid-convert/tool/index.js';
import { mountScreen } from './screen.jsx';
import { choicesOf } from './choices.js';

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
  nt: 'nt@',
};

describe('the ELAN screen on the converter page', () => {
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
    // The converter settles on them with nothing left to choose.
    const plain = [eaf(), eaf('river.eaf', { media: null, note: true }), wav()];
    const said = await describeFiles(plain, { from: 'eaf', choices });
    expect(said.problems).toEqual([]);

    // Gone, the page's element is back where it was.
    await act(async () => unmount());
    unmount = null;
    expect(slot.parentElement).toBe(home);
    expect(host.classList.contains('plaid-screen')).toBe(false);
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
    expect(tip.textContent).toMatch(/Not converted: not inside any word\.$/);
  });

  it('reads no recording', async () => {
    await mount([eaf(), wav()].map(asFile));
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(host.textContent).not.toContain('lake.wav');
  });
});

describe('choicesOf', () => {
  it('gives every setting, and a field name only where there is one', () => {
    const settings = new Map([
      ['A', { becomes: 'sentences', field: 'A' }],
      ['w', { becomes: 'words' }],
      ['ft', { becomes: 'onSentence', field: 'Translation' }],
    ]);
    expect(choicesOf(settings)).toEqual({
      roles: { value: { A: 'sentences', w: 'words', ft: 'onSentence' } },
      fieldNames: { value: { A: 'A', ft: 'Translation' } },
    });
  });
});
