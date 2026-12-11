import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { TimecodeField } from './TimecodeField.jsx';

// The segmented duration control on its own: digits, completion, movement
// between boxes, the hours box, and the carry of a nudge across boxes.

const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (el, key, init = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(ev);
  return ev;
};
const box = (root, unit) => root.querySelector(`input[aria-label="Time ${unit}"]`);
const shown = (root) => root.querySelector('[role="group"]').dataset.value;

describe('TimecodeField', () => {
  it('shows minutes, seconds and milliseconds as boxes, hours only for a long recording', async () => {
    const r = await renderComponent(
      <TimecodeField value={65.25} label="Time" onCommit={vi.fn()} />,
    );
    expect(all(r.container, 'input').map((i) => i.value)).toEqual(['1', '05', '250']);
    expect(shown(r.container)).toBe('1:05.250');
    await r.unmount();

    const long = await renderComponent(
      <TimecodeField value={3725.25} label="Time" duration={7200} onCommit={vi.fn()} />,
    );
    expect(all(long.container, 'input').map((i) => i.value)).toEqual(['01', '02', '05', '250']);
    expect(shown(long.container)).toBe('1:02:05.250');
    await long.unmount();
  });

  it('a digit that no further digit could extend completes the box and moves on', async () => {
    const r = await renderComponent(<TimecodeField value={0} label="Time" onCommit={vi.fn()} />);
    const s = box(r.container, 'seconds');
    await r.step(() => s.focus());
    await r.step(() => setValue(s, '7')); // seconds cannot be 7x, so this is 07
    expect(s.value).toBe('07');
    expect(document.activeElement).toBe(box(r.container, 'milliseconds'));
    // A partial box reads as the decimal it shows: ".5" is half a second.
    await r.step(() => setValue(box(r.container, 'milliseconds'), '5'));
    expect(shown(r.container)).toBe('0:07.500');
    await r.unmount();
  });

  it('after Backspace the next digits replace the zeros (H10-2)', async () => {
    // Backspace zeroed the seconds box without selecting it, so a typed 0
    // made it "000", which counted as full and sent the 2 into milliseconds:
    // 0:00.002 was saved for a person who meant 0:02.
    const onCommit = vi.fn(async () => true);
    const r = await renderComponent(<TimecodeField value={1} label="Time" onCommit={onCommit} />);
    const s = box(r.container, 'seconds');
    await r.step(() => s.focus());
    await r.step(() => press(s, 'Backspace'));
    expect(s.value).toBe('00');
    expect([s.selectionStart, s.selectionEnd]).toEqual([0, 2]);
    // What the browser makes of a digit typed over the selection.
    await r.step(() => setValue(s, '0'));
    expect(document.activeElement).toBe(s);
    await r.step(() => setValue(s, '02'));
    expect(shown(r.container)).toBe('0:02.000');
    await r.step(async () => {
      press(box(r.container, 'milliseconds'), 'Enter');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(onCommit).toHaveBeenCalledWith(2);
    await r.unmount();
  });

  it('only a plain Backspace or Delete zeroes a box, never a chord', async () => {
    // Alt+Delete is the row's delete. Inside a time it must not zero the box
    // under the caret, which leaving the time would then save.
    const r = await renderComponent(
      <TimecodeField value={49.24} label="Time" onCommit={vi.fn()} />,
    );
    const ms = box(r.container, 'milliseconds');
    await r.step(() => ms.focus());
    for (const [key, init] of [
      ['Delete', { altKey: true }],
      ['Backspace', { altKey: true }],
      ['Backspace', { ctrlKey: true }],
      ['Delete', { metaKey: true }],
      ['Backspace', { shiftKey: true }],
    ]) {
      let ev;
      await r.step(() => {
        ev = press(ms, key, init);
      });
      expect(ev.defaultPrevented).toBe(true);
      expect(shown(r.container)).toBe('0:49.240');
    }
    await r.step(() => press(ms, 'Delete'));
    expect(shown(r.container)).toBe('0:49.000');
    await r.unmount();
  });

  it('Left and Right move between boxes, Enter saves what the boxes say', async () => {
    const onCommit = vi.fn(async () => true);
    const r = await renderComponent(<TimecodeField value={3} label="Time" onCommit={onCommit} />);
    const s = box(r.container, 'seconds');
    await r.step(() => s.focus());
    await r.step(() => press(s, 'ArrowRight'));
    expect(document.activeElement).toBe(box(r.container, 'milliseconds'));
    await r.step(() => press(box(r.container, 'milliseconds'), 'ArrowLeft'));
    expect(document.activeElement).toBe(s);
    // Shift+Arrow is the tab's seek, not box movement: left alone here.
    const seek = press(s, 'ArrowRight', { shiftKey: true });
    expect(seek.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(s);
    await r.step(() => setValue(s, '12'));
    await r.step(async () => {
      press(box(r.container, 'milliseconds'), 'Enter');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(onCommit).toHaveBeenCalledWith(12);
    await r.unmount();
  });

  it('a nudge carries across boxes and never goes below zero', async () => {
    const r = await renderComponent(
      <TimecodeField value={3.995} label="Time" onCommit={vi.fn()} />,
    );
    const ms = box(r.container, 'milliseconds');
    await r.step(() => ms.focus());
    await r.step(() => press(ms, 'ArrowUp'));
    expect(shown(r.container)).toBe('0:04.005');
    await r.step(() => press(box(r.container, 'seconds'), 'ArrowDown', { shiftKey: true }));
    expect(shown(r.container)).toBe('0:00.000');
    await r.unmount();
  });

  it('leaves a modified Up or Down alone', async () => {
    // Alt+Arrow is the transcript's row move and Ctrl/Cmd+Arrow the
    // platform's; neither may also nudge the time on its way through.
    const r = await renderComponent(<TimecodeField value={3} label="Time" onCommit={vi.fn()} />);
    const ms = box(r.container, 'milliseconds');
    await r.step(() => ms.focus());
    for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const e = press(ms, 'ArrowUp', init);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(shown(r.container)).toBe('0:03.000');
    await r.unmount();
  });

  it('a refused save puts the boxes back', async () => {
    const onCommit = vi.fn(async () => false);
    const r = await renderComponent(<TimecodeField value={3} label="Time" onCommit={onCommit} />);
    const s = box(r.container, 'seconds');
    await r.step(() => s.focus());
    await r.step(() => setValue(s, '09'));
    await r.step(async () => {
      press(s, 'Enter');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(onCommit).toHaveBeenCalledWith(9);
    expect(shown(r.container)).toBe('0:03.000');
    await r.unmount();
  });
});

// One tab stop and one hit area. Six boxes each taking a stop put the start's
// minutes six Shift+Tabs behind the text field, and a click aimed at the
// middle of "0:02.846" that landed on the "." focused nothing at all.
describe('TimecodeField as one control', () => {
  it('gives the whole group a single tab stop, which follows the caret', async () => {
    const r = await renderComponent(
      <TimecodeField value={65.25} label="Time" onCommit={vi.fn()} />,
    );
    const tabbable = () =>
      all(r.container, 'input')
        .filter((i) => i.tabIndex === 0)
        .map((i) => i.getAttribute('aria-label'));
    expect(tabbable()).toEqual(['Time milliseconds']);

    await r.step(() => box(r.container, 'minutes').focus());
    expect(tabbable()).toEqual(['Time minutes']);
    await r.unmount();
  });

  it('sends a click on a separator to the nearest box', async () => {
    const r = await renderComponent(
      <TimecodeField value={65.25} label="Time" onCommit={vi.fn()} />,
    );
    const group = r.container.querySelector('[role="group"]');
    const dot = all(group, 'span').find((el) => el.textContent === '.');
    expect(dot).toBeTruthy();
    // happy-dom gives every box a zero-width rect, so the nearest is simply the
    // first; what this pins is that the click is HANDLED rather than falling
    // through the group onto nothing.
    await r.step(() => {
      const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
      dot.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    });
    expect(document.activeElement.tagName).toBe('INPUT');
    await r.unmount();
  });
});

// Mounted to edit a time and closed again by the transcript row that opened it.
describe('TimecodeField opened for an edit', () => {
  it('takes the caret as it mounts: the milliseconds from the keyboard, the nearest box from a click', async () => {
    const r = await renderComponent(
      <TimecodeField value={65.25} label="Time" focusAt={{ x: null }} onCommit={vi.fn()} />,
    );
    expect(document.activeElement).toBe(box(r.container, 'milliseconds'));
    await r.unmount();
    // happy-dom's boxes all sit at 0, so the nearest to any x is the first.
    const c = await renderComponent(
      <TimecodeField value={65.25} label="Time" focusAt={{ x: 40 }} onCommit={vi.fn()} />,
    );
    expect(document.activeElement).toBe(box(c.container, 'minutes'));
    await c.unmount();
    const none = await renderComponent(
      <TimecodeField value={65.25} label="Time" onCommit={vi.fn()} />,
    );
    expect(none.container.contains(document.activeElement)).toBe(false);
    await none.unmount();
  });

  it('is done after Enter saved or Escape put the time back, never after a refused Enter', async () => {
    let answer = true;
    const onCommit = vi.fn(async () => answer);
    const onDone = vi.fn();
    const r = await renderComponent(
      <TimecodeField value={3} label="Time" onCommit={onCommit} onDone={onDone} />,
    );
    const s = box(r.container, 'seconds');
    const enter = async () =>
      r.step(async () => {
        press(s, 'Enter');
        await new Promise((res) => setTimeout(res, 0));
      });
    await r.step(() => s.focus());
    answer = false;
    await r.step(() => setValue(s, '09'));
    await enter();
    expect(onCommit).toHaveBeenCalledWith(9);
    expect(onDone).not.toHaveBeenCalled();
    answer = true;
    await r.step(() => setValue(s, '08'));
    await enter();
    expect(onCommit).toHaveBeenLastCalledWith(8);
    expect(onDone).toHaveBeenCalledTimes(1);
    await r.step(() => setValue(s, '07'));
    await r.step(() => press(s, 'Escape'));
    expect(onDone).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenCalledTimes(2);
    await r.unmount();
  });
});

describe('TimecodeField and the row it is in', () => {
  it('Alt+Enter and Alt+M save the time, then split or merge the row', async () => {
    const onCommit = vi.fn(async () => true);
    const onReshape = vi.fn();
    const r = await renderComponent(
      <TimecodeField value={1} label="Time" onCommit={onCommit} onReshape={onReshape} />,
    );
    const s = box(r.container, 'seconds');
    await r.step(() => s.focus());
    await r.step(() => setValue(s, '03'));
    let ev;
    await r.step(async () => {
      ev = press(s, 'Enter', { code: 'Enter', altKey: true });
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(onCommit).toHaveBeenCalledWith(3);
    expect(onReshape).toHaveBeenCalledWith('media.split');
    await r.step(async () => {
      press(box(r.container, 'seconds'), 'm', { code: 'KeyM', altKey: true });
    });
    expect(onReshape).toHaveBeenLastCalledWith('media.merge');
    await r.unmount();
  });
});
