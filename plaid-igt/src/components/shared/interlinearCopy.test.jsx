import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { interlinearFields } from '@/domain/interlinearFields.js';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import { copyInterlinear } from './interlinearCopy.js';
import { InterlinearSentence } from './InterlinearSentence.jsx';

let view;
afterEach(() => {
  window.getSelection().removeAllRanges();
  return view?.unmount();
});

// "cats, ran": cat-s glossed, ran a word nobody has divided.
const mount = async ({ links = {}, lexicons } = {}) => {
  const raw = buildRawDoc({
    body: 'cats, ran',
    words: [
      { id: 'w-1', begin: 0, end: 4 },
      { id: 'w-2', begin: 6, end: 9 },
    ],
    morphemes: [
      { id: 'm-1', text: 'text-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'cat' } },
      { id: 'm-2', text: 'text-1', begin: 0, end: 4, precedence: 2, metadata: { form: 's' } },
    ],
    morphFields: ['Gloss'],
    wordFields: ['POS'],
    sentFields: ['Translation'],
  });
  const values = {
    'msl-0': { 'm-1': 'feline', 'm-2': 'PL' },
    'wsl-0': { 'w-2': 'V' },
    'ssl-0': { 's-1': 'The cats ran.' },
  };
  for (const layer of raw.textLayers[0].tokenLayers.flatMap((l) => l.spanLayers)) {
    layer.spans = Object.entries(values[layer.id] ?? {}).map(([token, value]) => ({
      id: `${layer.id}-${token}`,
      tokens: [token],
      value,
    }));
  }
  const doc = makeIgtDoc({ raw });
  const [sentence] = doc.sentences;
  for (const m of sentence.tokens[0].morphemes) if (links[m.id]) m.vocabItem = links[m.id];
  const fields = interlinearFields(doc.layerInfo);
  view = await renderComponent(
    <div>
      <div onCopy={copyInterlinear}>
        <p>Before</p>
        {[1, 2].map((n) => (
          <InterlinearSentence
            key={n}
            sentence={sentence}
            fields={fields}
            dir="ltr"
            lexicons={lexicons}
          />
        ))}
      </div>
      <p>After</p>
    </div>,
  );
  return view.container.firstElementChild;
};

// What copying from the first of `from` to the last of `to` puts on the
// clipboard, null when it is left to the browser.
const copied = async (from, to) => {
  window.getSelection().setBaseAndExtent(from, 0, to, to.childNodes.length);
  const event = new Event('copy', { bubbles: true, cancelable: true });
  event.clipboardData = { setData: vi.fn() };
  await view.step(() => from.dispatchEvent(event));
  const [call] = event.clipboardData.setData.mock.calls;
  expect(event.defaultPrevented).toBe(!!call);
  return call ? call[1] : null;
};

const ROWS = ['cats,      ran', '           V', 'cat-s      ran', 'feline-PL'].join('\n');

describe('copying interlinear text', () => {
  it('writes several words row by row, lined up, then the fields in the selection', async () => {
    const [first] = (await mount()).querySelectorAll('[data-interlinear]');
    const [one, two] = first.querySelectorAll('[data-word]');
    expect(await copied(one, two)).toBe(ROWS);
    expect(await copied(one, first.querySelector('[data-field]'))).toBe(`${ROWS}\n‘The cats ran.’`);
  });

  it('writes the entries of the morphemes apart, a dash for none', async () => {
    const lexicons = { A: { id: 'A', items: ['k1', 'k2'].map((id) => ({ id, form: 'cat' })) } };
    const cat = { id: 'k2', form: 'cat', vocabId: 'A' };
    const linesWith = async (links) => {
      const root = await mount({ links, lexicons });
      const [one, two] = root.querySelectorAll('[data-word]');
      return (await copied(one, two)).split('\n');
    };
    expect(await linesWith({ 'm-1': cat, 'm-2': { ...cat, id: 'k1' } })).toContain('cat2 cat1');
    await view.unmount();
    expect(await linesWith({ 'm-1': cat })).toContain('cat2 -');
  });

  it('writes several sentences with a line between', async () => {
    const [first, second] = (await mount()).querySelectorAll('[data-interlinear]');
    const words = second.querySelectorAll('[data-word]');
    expect(await copied(first.querySelector('[data-word]'), words[1])).toBe(
      `${ROWS}\n‘The cats ran.’\n\n${ROWS}`,
    );
  });

  it('leaves a selection in one word, in a field or elsewhere to the browser', async () => {
    const root = await mount();
    const word = root.querySelector('[data-word]');
    expect(await copied(word, word)).toBe(null);
    const field = root.querySelector('[data-field]');
    expect(await copied(field, field)).toBe(null);
    const before = root.querySelector('p');
    expect(await copied(before, before)).toBe(null);
  });

  it('leaves a selection that goes on past the sentences to the browser, all of it', async () => {
    const root = await mount();
    expect(await copied(root.querySelector('[data-word]'), root.lastElementChild)).toBe(null);
  });
});
