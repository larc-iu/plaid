// This app's keyboard shortcuts, as one table. A handler asks `keys.is(id, e)`,
// a legend asks `keys.caps(id)`, and a person's own bindings (Profile,
// Keyboard) are laid over the defaults here. See @ui/lib/keymap.js for the
// shape of an action and @ui/lib/chords.js for the chord grammar.
//
// Positional keys stay put and are listed as `fixed` rows so nothing can be
// bound over them: the arrows move between nodes, Tab starts a child (and,
// from the sentence itself after Escape, goes on to the next sentence), Enter
// opens the concept, Escape backs out of a mode or a picker. Bare letters
// are `outsideText`: a node is not a text box, and a picker's input is.

import { createKeymap } from '@ui/lib/keymap.js';
import { msg } from '@ui/lib/i18n.js';

// Labels are messages (msg): the screen that shows one translates it.

const fixed = (scope, ...keyList) =>
  keyList.map((k) => ({
    id: `fixed:${scope}:${k}`,
    scope,
    group: null,
    label: k,
    keys: [k],
    fixed: true,
  }));

export const KEY_GROUPS = [
  { id: 'canvas', label: msg('Canvas') },
  { id: 'node', label: msg('Canvas: the focused node') },
];

export const KEY_ACTIONS = [
  // ---- the focused node -------------------------------------------------
  {
    id: 'node.takeEntry',
    scope: 'canvas',
    group: 'node',
    label: msg('Take the new value of the vocabulary entry the concept was picked from'),
    keys: ['e'],
    outsideText: true,
  },
  {
    id: 'node.takeEntryAll',
    scope: 'canvas',
    group: 'node',
    label: msg('Take the new value of the vocabulary entry for every node picked from it'),
    keys: ['Shift+E'],
    outsideText: true,
  },
  {
    id: 'node.relation',
    scope: 'canvas',
    group: 'node',
    label: msg('Change the relation to the parent'),
    keys: [':'],
    outsideText: true,
  },
  {
    id: 'node.attributes',
    scope: 'canvas',
    group: 'node',
    label: msg('Edit the attributes'),
    keys: ['a'],
    outsideText: true,
  },
  {
    id: 'node.variable',
    scope: 'canvas',
    group: 'node',
    label: msg('Rename the variable'),
    keys: ['v'],
    outsideText: true,
  },
  {
    id: 'node.anchor',
    scope: 'canvas',
    group: 'node',
    label: msg('Change the anchor: click words or type their numbers, Escape to finish'),
    keys: ['u'],
    outsideText: true,
  },
  {
    id: 'node.move',
    scope: 'canvas',
    group: 'node',
    label: msg('Move under another node: pick it'),
    keys: ['m'],
    outsideText: true,
  },
  {
    id: 'node.earlier',
    scope: 'canvas',
    group: 'node',
    label: msg('Move earlier among its siblings'),
    keys: ['Alt+ArrowLeft'],
  },
  {
    id: 'node.later',
    scope: 'canvas',
    group: 'node',
    label: msg('Move later among its siblings'),
    keys: ['Alt+ArrowRight'],
  },
  {
    id: 'node.reentrancy',
    scope: 'canvas',
    group: 'node',
    label: msg('Add a second parent: pick it'),
    keys: ['r'],
    outsideText: true,
  },
  {
    id: 'node.root',
    scope: 'canvas',
    group: 'node',
    label: msg('Make this node the root'),
    keys: ['Mod+Shift+R'],
  },
  {
    id: 'node.confirm',
    scope: 'canvas',
    group: 'node',
    label: msg('Accept the node and its relation to its parent'),
    keys: ['Mod+Enter'],
  },
  {
    id: 'node.delete',
    scope: 'canvas',
    group: 'node',
    label: msg('Delete the edge to the parent, with nodes only it reached'),
    keys: ['Shift+Backspace', 'Shift+Delete'],
  },
  {
    id: 'node.deleteNode',
    scope: 'canvas',
    group: 'node',
    label: msg('Delete the node and everything under it'),
    keys: ['Mod+Shift+Backspace', 'Mod+Shift+Delete'],
  },
  {
    id: 'node.coref',
    scope: 'canvas',
    group: 'node',
    label: msg('Coreference with another node: pick it'),
    keys: ['c'],
    outsideText: true,
  },
  {
    id: 'node.temporal',
    scope: 'canvas',
    group: 'node',
    label: msg('Temporal relation: pick the other end'),
    keys: ['t'],
    outsideText: true,
  },
  {
    id: 'node.modal',
    scope: 'canvas',
    group: 'node',
    label: msg('Modal relation: pick the conceiver'),
    keys: ['o'],
    outsideText: true,
  },
  {
    id: 'node.docRelations',
    scope: 'canvas',
    group: 'node',
    label: msg('Change a document relation: pick it'),
    keys: ['d'],
    outsideText: true,
  },
  {
    id: 'canvas.nextSentence',
    scope: 'canvas',
    group: 'canvas',
    label: msg('Next sentence'),
    keys: ['PageDown'],
    // Never from a text box (SentenceBlock), so a letter may take it.
    outsideText: true,
  },
  {
    id: 'canvas.previousSentence',
    scope: 'canvas',
    group: 'canvas',
    label: msg('Previous sentence'),
    keys: ['PageUp'],
    // Never from a text box (SentenceBlock), so a letter may take it.
    outsideText: true,
  },
  {
    id: 'canvas.newRoot',
    scope: 'canvas',
    group: 'canvas',
    label: msg('New node with no parent'),
    keys: ['n'],
    outsideText: true,
  },
  ...fixed('canvas', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter', 'Escape'),
];

export const keys = createKeymap(KEY_ACTIONS);

// The canvas actions a key can reach, in one list, for `keys.which`. Derived
// rather than restated: a row added to the table above used to need adding
// to a second list in SentenceBlock as well, and a key bound in one and
// missing from the other did nothing at all. The `fixed` rows are left out
// because the canvas handles those positional keys itself, by name.
export const CANVAS_ACTIONS = KEY_ACTIONS.filter((a) => !a.fixed).map((a) => a.id);
