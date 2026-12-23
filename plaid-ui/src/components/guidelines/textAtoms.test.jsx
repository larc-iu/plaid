import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { GuidelineEditor } from './GuidelineEditor.jsx';
import { parseMarkdown, serializeMarkdown } from './guidelineMarkdown.js';
import { matching, withAtoms, withoutAtoms } from './textAtoms.js';

const pattern = '\\{\\s*(q\\d+)\\s*\\}';
const settled = (v) => v.step(() => new Promise((r) => setTimeout(r, 50)));
const atoms = {
  pattern,
  mark: (text) => [{ text: `<${text}>`, className: 'chip', href: '#x', name: 'q1' }],
  options: [
    { text: '{q1}', label: 'Prefixes', hint: '3' },
    { text: '{q2}', label: 'Suffixes', hint: '12' },
  ],
};

const open = async (value) => {
  const onChange = vi.fn();
  const Held = () => {
    const [now, setNow] = useState(value);
    return (
      <GuidelineEditor
        value={now}
        onChange={(next) => {
          setNow(next);
          onChange(next);
        }}
        atoms={atoms}
        autoFocus
      />
    );
  };
  const v = await renderComponent(<Held />);
  await settled(v);
  const doc = v.container.querySelector('.guideline-editor__doc');
  const type = (text) => v.step(() => doc.editor.commands.insertContent({ type: 'text', text }));
  const press = (key) =>
    v.step(() => {
      doc.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  return { v, doc, onChange, type, press };
};
const listed = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);

describe('text atoms', () => {
  it.each([
    'All {q1} of them, { Q2 }.',
    '**All {q1} of** it and **{q2}**',
    '- a {q1}\n- *{q1}{q2}*',
    '| a | b |\n| - | - |\n| {q1} | 22 |',
    '[see {q1}](https://x.org) `{q1}`',
    '```\n{q1}\n```',
  ])('leaves the Markdown of %j as it is without them', (markdown) => {
    const plain = parseMarkdown(markdown);
    const doc = withAtoms(plain, pattern);
    expect(serializeMarkdown(withoutAtoms(doc))).toBe(serializeMarkdown(plain));
    const inCode = JSON.stringify(plain).includes('code');
    if (!inCode) expect(JSON.stringify(doc)).toMatch(/textAtom/);
  });

  it('draws one as its mark, with no link, and opening is no edit', async () => {
    const { doc, onChange } = await open('All {q1} and `{q1}`.');
    expect(doc.querySelectorAll('.chip')).toHaveLength(1);
    expect(doc.querySelector('.chip').textContent).toBe('<{q1}>');
    expect(doc.querySelector('a, [tabindex="0"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('makes one of what is typed, and deletes it whole', async () => {
    const { v, doc, onChange, type } = await open('All');
    await type(' {q2}');
    expect(doc.querySelector('.chip').textContent).toBe('<{q2}>');
    expect(onChange.mock.lastCall[0].trim()).toBe('All {q2}');
    const { from } = doc.editor.state.selection;
    await v.step(() => doc.editor.commands.deleteRange({ from: from - 1, to: from }));
    expect(onChange.mock.lastCall[0].trim()).toBe('All');
  });

  it('lists the options that begin with what is typed first', () => {
    const [q1, q2] = atoms.options;
    const r1 = { text: '{r1}', label: 'me', hint: '‘NEG’' };
    const texts = (query) => matching([q1, q2, r1], query).map((o) => o.text);
    expect(texts('r')).toEqual(['{r1}', '{q1}']);
    expect(texts('neg')).toEqual(['{r1}']);
    expect(texts('q2')).toEqual(['{q2}']);
    expect(texts('zz')).toEqual([]);
  });

  it('offers the options at a brace, and the keyboard picks one', async () => {
    const { onChange, type, press } = await open('See');
    await type(' {');
    expect(listed()).toEqual(['{q1}Prefixes3', '{q2}Suffixes12']);
    await press('ArrowDown');
    await press('Enter');
    expect(onChange.mock.lastCall[0].trim()).toBe('See {q2}');
    expect(listed()).toEqual([]);

    await type(' {pre');
    expect(listed()).toEqual(['{q1}Prefixes3']);
    await press('Escape');
    expect(listed()).toEqual([]);
    await type('f');
    expect(listed()).toEqual([]);
  });
});
