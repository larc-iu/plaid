import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { InlineEditor } from './InlineEditor.jsx';
import { keys } from '../../../lib/keymap.js';

const options = [
  { group: 'Senses', items: [{ value: 'lunch-01', label: 'lunch-01 ARG1 food' }] },
  { group: 'Word', items: ['lunch'] },
];

const press = (input, key) =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const type = (r, input, text) =>
  r.step(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('InlineEditor', () => {
  it('commits the prefilled value on Enter when nothing was typed or highlighted', async () => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value="lunch"
        options={options}
        onCommit={onCommit}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith('lunch', null);
    await r.unmount();
  });

  // Typed text is what Enter writes: an option whose label merely holds it is
  // shown, not taken. `lunch-` was finished as `lunch-01`, and `place` under
  // escape-01 as :ARG1, whose label reads "place or thing escaped".
  it('commits what was typed, not an option whose label holds it', async () => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        options={options}
        onCommit={onCommit}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'food');
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith('food', null);
    await r.unmount();
  });

  it('commits an option whose value is exactly what was typed', async () => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        options={options}
        onCommit={onCommit}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'lunch-01');
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith(
      'lunch-01',
      expect.objectContaining({ value: 'lunch-01' }),
    );
    await r.unmount();
  });

  it('commits the option the arrows moved to', async () => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        options={options}
        onCommit={onCommit}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'lunch-');
    await r.step(() => press(input, 'ArrowDown'));
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith(
      'lunch-01',
      expect.objectContaining({ value: 'lunch-01' }),
    );
    await r.unmount();
  });

  // Relations are a closed list: a value's beginning finishes it, the colon
  // optional, and a label still never does.
  it('completes a relation from its value, never from its label', async () => {
    const roles = [
      {
        group: 'escape-01',
        items: [
          { value: ':ARG0', label: ':ARG0 escaper' },
          { value: ':ARG1', label: ':ARG1 place or thing escaped' },
        ],
      },
      { group: 'Non-core', items: [':place', ':purpose'] },
    ];
    const run = async (typed) => {
      const onCommit = vi.fn();
      const r = await renderComponent(
        <InlineEditor
          x={0}
          y={0}
          value=""
          options={roles}
          complete
          onCommit={onCommit}
          onCancel={() => {}}
        />,
      );
      const input = r.container.querySelector('input');
      await type(r, input, typed);
      await r.step(() => press(input, 'Enter'));
      await r.unmount();
      return onCommit.mock.calls[0][0];
    };
    expect(await run('place')).toBe(':place');
    expect(await run('ARG')).toBe(':ARG0');
    expect(await run(':purp')).toBe(':purpose');
  });

  // A refused value keeps the editor open with the reason under it, so what
  // was typed is there to correct, and the corrected value commits.
  it('stays open with the reason when the value is refused', async () => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value="s1l2"
        onCommit={onCommit}
        onCancel={() => {}}
        check={(text) => (text === 's1p' ? 's1p is already in use.' : null)}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 's1p');
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).not.toHaveBeenCalled();
    expect(r.container.querySelector('[role="alert"]').textContent).toBe('s1p is already in use.');
    expect(input.value).toBe('s1p');
    await type(r, input, 's1lu');
    expect(r.container.querySelector('[role="alert"]')).toBe(null);
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith('s1lu', null);
    await r.unmount();
  });

  // Leaving the editor writes what Enter writes. `arg2` and a click away left
  // the role as it was, because the blur checked the raw text, which the
  // check refuses, while Enter finished it as :ARG2 first.
  it('commits on blur what Enter commits: a relation finished from its value', async () => {
    const roles = [{ group: 'Core', items: [':ARG0', ':ARG1', ':ARG2'] }];
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=":ARG1"
        options={roles}
        complete
        onCommit={onCommit}
        onCancel={onCancel}
        check={(text) => (/^:[A-Za-z]/.test(text) && text !== ':arg2' ? null : 'Unknown relation.')}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'arg2');
    await r.step(() => input.blur());
    expect(onCancel).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledWith(':ARG2', expect.objectContaining({ value: ':ARG2' }));
    await r.unmount();
  });

  // A blur on a value Enter would refuse drops nothing silently: the editor
  // stays with the reason, and what was typed is there to correct.
  it('stays open with the reason when a blur leaves a refused value', async () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value="s1l2"
        onCommit={onCommit}
        onCancel={onCancel}
        check={(text) => (text === 's1p' ? 's1p is already in use.' : null)}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 's1p');
    await r.step(() => input.blur());
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(r.container.querySelector('[role="alert"]').textContent).toBe('s1p is already in use.');
    expect(input.value).toBe('s1p');
    await r.step(() => input.focus());
    await type(r, input, 's1lu');
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith('s1lu', null);
    expect(onCommit).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  // The canvas answers no key while an editor is open, so a refused blur
  // that left focus on the page left the keyboard nothing to press.
  it('takes focus back after a refused blur to the page, and Escape closes it', async () => {
    const onCancel = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        onCommit={() => {}}
        onCancel={onCancel}
        check={() => "Unknown relation ':zzqq'."}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'zzqq');
    await r.step(() => {
      input.blur();
      // At once, for the key that comes next.
      expect(document.activeElement).toBe(input);
    });
    await r.step(() => new Promise((done) => setTimeout(done, 10)));
    expect(document.activeElement).toBe(input);
    await r.step(() => press(input, 'Escape'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  it('closes on Escape after a refused blur to another field', async () => {
    const onCancel = vi.fn();
    const field = document.createElement('input');
    document.body.appendChild(field);
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        onCommit={() => {}}
        onCancel={onCancel}
        check={() => "Unknown relation ':zzqq'."}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'zzqq');
    await r.step(() => field.focus());
    await r.step(() => new Promise((done) => setTimeout(done, 10)));
    expect(document.activeElement).toBe(field);
    expect(onCancel).not.toHaveBeenCalled();
    await r.step(() => press(document.body, 'Escape'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await r.unmount();
    field.remove();
  });

  // A menu or dialog opened by that click traps focus, and pulling it back to
  // the input would fight the trap and leave the menu dead.
  it.each([['menu'], ['dialog'], ['listbox']])(
    'leaves focus in a %s after a refused blur, and Escape there still closes the editor',
    async (role) => {
      const onCancel = vi.fn();
      const popup = document.createElement('div');
      popup.setAttribute('role', role);
      const item = document.createElement('div');
      item.tabIndex = -1;
      item.textContent = 'Delete';
      popup.appendChild(item);
      document.body.appendChild(popup);
      const r = await renderComponent(
        <InlineEditor
          x={0}
          y={0}
          value=""
          onCommit={() => {}}
          onCancel={onCancel}
          check={() => "Unknown relation ':zzqq'."}
        />,
      );
      const input = r.container.querySelector('input');
      await type(r, input, 'zzqq');
      await r.step(() => item.focus());
      await r.step(() => new Promise((done) => setTimeout(done, 10)));
      expect(document.activeElement).toBe(item);
      expect(onCancel).not.toHaveBeenCalled();
      await r.step(() => press(item, 'Escape'));
      expect(onCancel).toHaveBeenCalledTimes(1);
      await r.unmount();
      popup.remove();
    },
  );

  it('takes focus back after a refused blur to a plain button on the page', async () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        onCommit={() => {}}
        onCancel={() => {}}
        check={() => "Unknown relation ':zzqq'."}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'zzqq');
    // Where it ends is the browser's to say (editing.spec): the page drawn here
    // gives the button the focus whatever is asked for on the way.
    const back = vi.spyOn(input, 'focus');
    await r.step(() => button.focus());
    expect(back).toHaveBeenCalledTimes(1);
    await r.unmount();
    button.remove();
  });

  // Enter and Escape close it, and the block hands focus to the node within the
  // press. The blur that makes is no refusal: taking focus back lost the next key.
  it.each(['Enter', 'Escape'])(
    'leaves focus where it is handed when %s closes the editor',
    async (key) => {
      const node = document.createElement('div');
      node.tabIndex = -1;
      document.body.appendChild(node);
      const r = await renderComponent(
        <InlineEditor
          x={0}
          y={0}
          value="lunch"
          onCommit={() => node.focus()}
          onCancel={() => node.focus()}
        />,
      );
      const input = r.container.querySelector('input');
      const back = vi.spyOn(input, 'focus');
      await r.step(() => press(input, key));
      expect(back).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(node);
      await r.unmount();
      node.remove();
    },
  );

  // Delete the edge is a row of the keymap (node.delete), read there: both its
  // defaults work in the box, and a chord the person bound in their place is
  // the one that does (R2-RULES-8).
  it('deletes on the keymap chord for node.delete, rebound or not', async () => {
    const chord = (input, key, mods = {}) =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }),
      );
    const mount = async (onDelete) => {
      const r = await renderComponent(
        <InlineEditor
          x={0}
          y={0}
          value="ARG0"
          options={options}
          onCommit={() => {}}
          onCancel={() => {}}
          onDelete={onDelete}
        />,
      );
      return { r, input: r.container.querySelector('input') };
    };
    const byDelete = vi.fn();
    const first = await mount(byDelete);
    await first.r.step(() => chord(first.input, 'Delete', { shiftKey: true }));
    expect(byDelete).toHaveBeenCalledTimes(1);
    await first.r.unmount();

    keys.setOverrides({ 'node.delete': ['Alt+D'] });
    try {
      const rebound = vi.fn();
      const second = await mount(rebound);
      await second.r.step(() => chord(second.input, 'Backspace', { shiftKey: true }));
      expect(rebound).not.toHaveBeenCalled();
      await second.r.step(() => chord(second.input, 'd', { altKey: true, code: 'KeyD' }));
      expect(rebound).toHaveBeenCalledTimes(1);
      await second.r.unmount();
    } finally {
      keys.setOverrides({});
    }
  });

  it('cancels on Escape', async () => {
    const onCancel = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value="x"
        options={options}
        onCommit={() => {}}
        onCancel={onCancel}
      />,
    );
    await r.step(() => press(r.container.querySelector('input'), 'Escape'));
    expect(onCancel).toHaveBeenCalled();
    await r.unmount();
  });

  // The page can be busy as the editor opens, and the first keys then come
  // before any timer. A select left to a timer took the letters typed so far,
  // and the next one replaced them.
  it('selects the value as it opens, and nothing typed after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    onTestFinished(() => vi.useRealTimers());
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value="lunch"
        options={options}
        onCommit={() => {}}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'lunch'.length]);

    const select = vi.spyOn(input, 'select');
    await type(r, input, 'din');
    await r.step(() => vi.runAllTimers());
    expect(select).not.toHaveBeenCalled();
    await r.unmount();
  });

  // Chromium's select() focuses the input, so one that comes after the caret
  // has left pulls it back from wherever it went.
  it('never selects the value once the caret has left it', async () => {
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value="lunch"
        options={options}
        onCommit={() => {}}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    const elsewhere = document.createElement('input');
    document.body.appendChild(elsewhere);
    // The editor takes the caret when it opens, so leave it first and come back.
    elsewhere.focus();
    const select = vi.spyOn(input, 'select');

    await r.step(() => {
      input.focus();
      elsewhere.focus();
      select.mockClear();
    });
    await r.step(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(document.activeElement).toBe(elsewhere);
    expect(select).not.toHaveBeenCalled();
    elsewhere.remove();
    await r.unmount();
  });
});

// An Arabic concept typed with a hamza on its alif finds the roleset the
// frame file keys without one, as the frame search itself folds it.
describe('InlineEditor on Arabic', () => {
  const senses = [
    {
      group: 'Rolesets',
      items: [
        { value: 'اعلن-01', label: 'اعلن-01 ARG0 announcer' },
        { value: 'اعلن-02', label: 'اعلن-02 ARG0 nominator' },
      ],
    },
  ];
  const shown = () =>
    [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim());

  it('lists and takes a roleset typed with its alif in any form', async () => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        options={senses}
        onCommit={onCommit}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, 'أعلن');
    expect(shown()).toEqual(['اعلن-01 ARG0 announcer', 'اعلن-02 ARG0 nominator']);
    await type(r, input, 'إعلن-02');
    await r.step(() => press(input, 'Enter'));
    expect(onCommit).toHaveBeenCalledWith('اعلن-02', expect.objectContaining({ value: 'اعلن-02' }));
    await r.unmount();
  });
});

// The box is placed centred under a node or a word, so one at the edge of
// the canvas (the first word of a right-to-left sentence) ran half past the
// window. It moves in, and never past the other edge.
describe('InlineEditor at the edge of the window', () => {
  const at = (x) => {
    const spy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function rect() {
        if (!this.classList.contains('umr-inline-editor')) {
          return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
        }
        const left = parseFloat(this.style.left);
        return { left, right: left + 220, top: 0, bottom: 28, width: 220, height: 28 };
      });
    return renderComponent(
      <InlineEditor x={x} y={0} value="" options={[]} onCommit={() => {}} onCancel={() => {}} />,
    ).then((r) => ({ r, spy }));
  };
  const left = (r) => parseFloat(r.container.querySelector('.umr-inline-editor').style.left);

  it('moves in from the end edge, from the start edge, and not at all in between', async () => {
    const width = window.innerWidth;
    for (const [x, want] of [
      [width - 100, width - 8 - 220],
      [-80, 8],
      [300, 300],
    ]) {
      const { r, spy } = await at(x);
      expect(left(r)).toBe(want);
      await r.unmount();
      spy.mockRestore();
    }
  });
});

describe('InlineEditor, what typed text takes', () => {
  const enter = async (options, typed) => {
    const onCommit = vi.fn();
    const r = await renderComponent(
      <InlineEditor
        x={0}
        y={0}
        value=""
        options={options}
        onCommit={onCommit}
        onCancel={() => {}}
      />,
    );
    const input = r.container.querySelector('input');
    await type(r, input, typed);
    await r.step(() => press(input, 'Enter'));
    await r.unmount();
    return onCommit.mock.calls[0];
  };

  // umr-app-r1#1: hamza is folded to find a frame, and the frame came first.
  it('takes the option spelled as typed over one that differs in its hamza', async () => {
    const options = [
      { group: 'Senses', items: ['\u0627\u0646'] },
      { group: 'Word', items: ['\u0623\u0646'] },
    ];
    expect((await enter(options, '\u0623\u0646'))[0]).toBe('\u0623\u0646');
    expect((await enter(options.slice(0, 1), '\u0623\u0646'))[0]).toBe('\u0627\u0646');
  });

  // umr-app-r1#5: typing says the headword, not which of its entries.
  it('takes no entry when several share the headword, unless one is linked to the word', async () => {
    const entry = (entryId, extra) => ({
      value: 'kai',
      label: `kai ${entryId}`,
      entryId,
      ...extra,
    });
    const group = (...items) => [{ group: 'Vocabulary', items }];
    expect((await enter(group(entry('e1'), entry('e2')), 'kai'))[1]?.entryId).toBeUndefined();
    expect((await enter(group(entry('e1')), 'kai'))[1].entryId).toBe('e1');
    const linked = group(entry('e2', { linked: true }), entry('e1'));
    expect((await enter(linked, 'kai'))[1].entryId).toBe('e2');
  });
});
