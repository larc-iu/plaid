import { describe, it, expect } from 'vitest';
import {
  canonicalChord,
  chordsOf,
  chordTypes,
  isReservedChord,
  chordCaps,
  chordText,
  isEnter,
} from './chords.js';

const ev = (key, init = {}) => ({ key, code: '', ...init });

describe('canonicalChord', () => {
  it('orders modifiers and folds their aliases', () => {
    expect(canonicalChord('shift+ctrl+ArrowDown')).toBe('Mod+Shift+ArrowDown');
    expect(canonicalChord('Cmd+Enter')).toBe('Mod+Enter');
    expect(canonicalChord('Option+0')).toBe('Alt+0');
  });

  it('lower-cases a letter, spells Space out, and keeps a plus as a key', () => {
    expect(canonicalChord('Mod+K')).toBe('Mod+k');
    expect(canonicalChord('Shift+ ')).toBe('Shift+Space');
    expect(canonicalChord('Mod++')).toBe('Mod++');
    expect(canonicalChord('+')).toBe('+');
  });

  it('drops Shift from a character that is not a letter', () => {
    expect(canonicalChord('Shift+?')).toBe('?');
    expect(canonicalChord('Shift+a')).toBe('Shift+a');
  });

  it('refuses what is not a chord', () => {
    expect(canonicalChord('')).toBeNull();
    expect(canonicalChord('Hyper+x')).toBeNull();
    expect(canonicalChord('Ctrl+Shift+')).toBeNull();
    expect(canonicalChord('Mod+Process')).toBeNull();
    expect(canonicalChord('Mod+not a key')).toBeNull();
    expect(canonicalChord(null)).toBeNull();
  });
});

describe('chordsOf', () => {
  it('treats Ctrl and Cmd as the one modifier', () => {
    expect(chordsOf(ev('Enter', { ctrlKey: true }))).toEqual(['Mod+Enter']);
    expect(chordsOf(ev('Enter', { metaKey: true }))).toEqual(['Mod+Enter']);
  });

  it('matches modifiers exactly', () => {
    const e = ev('ArrowDown', { ctrlKey: true, shiftKey: true });
    expect(chordsOf(e).includes('Mod+Shift+ArrowDown')).toBe(true);
    expect(chordsOf(e).includes('Mod+ArrowDown')).toBe(false);
  });

  // `/` is Shift+7 on a German keyboard: the same key as far as a chord goes.
  it('reads a shifted character as the character', () => {
    expect(chordsOf(ev('/', { shiftKey: true, code: 'Digit7' }))).toEqual(['/']);
    expect(chordsOf(ev('A', { shiftKey: true, ctrlKey: true }))).toEqual(['Mod+Shift+a']);
  });

  it('finds Space by its physical key', () => {
    expect(chordsOf(ev(' ', { code: 'Space', shiftKey: true }))).toEqual(['Shift+Space']);
    expect(chordsOf(ev(' ', { code: 'Space', shiftKey: true }))).toEqual(['Shift+Space']);
  });

  // macOS rewrites the character under Option, which once left Alt+0, Alt+- and
  // Alt+= dead there.
  it('answers to the physical key when Alt has rewritten the character', () => {
    expect(chordsOf(ev('º', { altKey: true, code: 'Digit0' }))).toEqual(['Alt+0']);
    expect(chordsOf(ev('–', { altKey: true, code: 'Minus' }))).toEqual(['Alt+-']);
    expect(chordsOf(ev('≠', { altKey: true, code: 'Equal' }))).toEqual(['Alt+=']);
    expect(chordsOf(ev('0', { altKey: true, code: 'Numpad0' }))).toEqual(['Alt+0']);
  });

  // A layout with `-` on another physical key keeps its Alt+- too.
  it('answers to both the character and the physical key under Alt', () => {
    expect(chordsOf(ev('-', { altKey: true, code: 'Slash' }))).toEqual(['Alt+-', 'Alt+/']);
    expect(chordsOf(ev('ArrowDown', { altKey: true, code: 'ArrowDown' }))).toEqual([
      'Alt+ArrowDown',
    ]);
  });

  // Windows reports AltGr as Ctrl AND Alt. The right Alt of a Dutch or German
  // keyboard is one, so without this Right-Alt+↓ never opened a list.
  // x-unicode-offsets-r6#1, x-i18n-rtl-r6#3
  it('answers to the letter key too while a layout without Latin letters is on', () => {
    expect(chordsOf(ev('ф', { code: 'KeyA' }))).toEqual(['ф', 'a']);
    expect(chordsOf(ev('ش', { code: 'KeyA' }))).toEqual(['ش', 'a']);
    expect(chordsOf(ev('Ь', { code: 'KeyM', shiftKey: true }))).toEqual(['Shift+ь', 'Shift+m']);
    expect(chordsOf(ev('К', { code: 'KeyR', ctrlKey: true, shiftKey: true }))).toEqual([
      'Mod+Shift+к',
      'Mod+Shift+r',
    ]);
    // A French é is on the 2 key, and an A typed on the Q key is an A.
    expect(chordsOf(ev('é', { code: 'Digit2' }))).toEqual(['é']);
    expect(chordsOf(ev('a', { code: 'KeyQ' }))).toEqual(['a']);
  });

  it('reads AltGr as Alt, and as typing once it has made a character', () => {
    const altGr = { ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' };
    expect(chordsOf(ev('ArrowDown', { ...altGr, code: 'ArrowDown' }))).toEqual(['Alt+ArrowDown']);
    expect(chordsOf(ev('@', { ...altGr, code: 'KeyQ' }))).toEqual([]);
    // A real Ctrl+Alt, with no AltGr about it, is still both.
    expect(chordsOf(ev('ArrowDown', { ctrlKey: true, altKey: true }))).toEqual([
      'Mod+Alt+ArrowDown',
    ]);
  });

  it('is nothing for the keys an input method sends', () => {
    expect(chordsOf(ev('Process'))).toEqual([]);
  });

  it('is nothing for a bare modifier or a dead key', () => {
    expect(chordsOf(ev('Shift', { shiftKey: true }))).toEqual([]);
    expect(chordsOf(ev('Dead', { altKey: true }))).toEqual([]);
  });
});

describe('what a chord may be', () => {
  it('knows a chord that would type', () => {
    expect(chordTypes('Space')).toBe(true);
    expect(chordTypes('Shift+Space')).toBe(true);
    expect(chordTypes('/')).toBe(true);
    expect(chordTypes('Alt+0')).toBe(false);
    expect(chordTypes('Shift+ArrowUp')).toBe(false);
    expect(chordTypes('F2')).toBe(false);
  });

  it("refuses the browser's own", () => {
    expect(isReservedChord('Ctrl+C')).toBe(true);
    expect(isReservedChord('Cmd+Shift+T')).toBe(true);
    expect(isReservedChord('Mod+Enter')).toBe(false);
  });
});

describe('chordCaps', () => {
  it("prints the platform's modifiers in the legends' notation", () => {
    expect(chordCaps('Mod+Shift+ArrowDown', { mac: false })).toEqual(['Ctrl', '⇧', '↓']);
    expect(chordCaps('Mod+Backspace', { mac: true })).toEqual(['⌘', '⌫']);
    expect(chordText('Alt+k', { mac: true })).toBe('⌥+K');
    expect(chordText('Mod+Shift+Enter', { mac: false, words: true })).toBe('Ctrl+Shift+Enter');
    expect(chordText('Alt+ArrowDown', { mac: true, words: true })).toBe('Option+↓');
  });
});

describe('isEnter', () => {
  it('is an Enter that no input method is composing with', () => {
    expect(isEnter({ key: 'Enter' })).toBe(true);
    expect(isEnter({ key: 'Enter', shiftKey: true })).toBe(true);
    expect(isEnter({ key: 'a' })).toBe(false);
  });

  it('is never the Enter that confirms a candidate', () => {
    expect(isEnter({ key: 'Enter', isComposing: true })).toBe(false);
    expect(isEnter({ key: 'Enter', keyCode: 229 })).toBe(false);
    // A React event carries the flag on its native event.
    expect(isEnter({ key: 'Enter', nativeEvent: { isComposing: true } })).toBe(false);
  });
});
