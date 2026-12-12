import { keys } from '@/lib/keymap.js';

// An action's first chord as aria-keyshortcuts spells one: `F2`, `Alt+Delete`.
export const ariaKeys = (id) =>
  keys
    .chords(id)[0]
    .replace(/^Mod\+/, 'Control+')
    .replace(/(^|\+)([a-z])$/, (_, sep, ch) => sep + ch.toUpperCase());
