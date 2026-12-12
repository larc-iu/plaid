import { Kbd } from '@ui/components/shared/Kbd.jsx';
import { LegendRow as Row } from '@ui/components/shared/LegendRow.jsx';
import { MarksRow } from '@ui/components/shared/MarksRow.jsx';
import { t, tx } from '@ui/lib/i18n.js';

// The grid's gestures and marks, the help of the Annotate tab's RunBar, so
// they are one click away and nothing while you work. A quick reference, one
// short clause per key or gesture, as every legend is. What they lead to is in
// the guide's Keyboard Shortcuts (C5).

// Key names stay as the keyboard shows them. This app's keys are fixed.
const CTRL = <Kbd>Ctrl</Kbd>; // i18n-ignore: a key name
const CMD = <Kbd>Cmd</Kbd>; // i18n-ignore: a key name
const ALT = <Kbd>Alt</Kbd>; // i18n-ignore: a key name
const ESC = <Kbd>Esc</Kbd>; // i18n-ignore: a key name
const TAB = <Kbd>Tab</Kbd>; // i18n-ignore: a key name
const ENTER = <Kbd>↵</Kbd>;
const BACKSPACE = <Kbd>⌫</Kbd>;
const SHIFT = <Kbd>⇧</Kbd>;
const UP = <Kbd>↑</Kbd>;
const DOWN = <Kbd>↓</Kbd>;
const LEFT = <Kbd>←</Kbd>;
const RIGHT = <Kbd>→</Kbd>;
const D = <Kbd>D</Kbd>;
const E = <Kbd>E</Kbd>;

// Ctrl or Cmd, then the rest of the chord.
const mod = (...rest) => (
  <>
    {CTRL}/{CMD}
    {rest.map((key, i) => (
      <span key={i}>+{key}</span>
    ))}
  </>
);

export const EditorLegend = ({ project }) => (
  <>
    <MarksRow project={project} lowConfidence>
      {t('plain: settled')}
      {' · '}
      {t('a dashed arc: an unreviewed relation')}
    </MarksRow>

    <Row
      title={t('Review')}
      clauses={[
        tx('{keys} to accept a word and move to the next', { keys: mod(ENTER) }),
        tx('{keys} to discard the machine’s work on it', { keys: mod(BACKSPACE) }),
        tx('{keys} the previous / next word needing a look', {
          keys: mod(
            SHIFT,
            <>
              {UP} {DOWN}
            </>,
          ),
        }),
      ]}
    />

    <Row
      title={t('Grid')}
      clauses={[
        tx('{tab} to the next cell, {shift}+{tab} to the previous', { tab: TAB, shift: SHIFT }),
        tx('{up} {down} the row above or below', { up: UP, down: DOWN }),
        tx('{left} {right} along the row, from the ends of a value', {
          left: LEFT,
          right: RIGHT,
        }),
        tx('{enter} to save, {esc} to put it back', { enter: ENTER, esc: ESC }),
        tx('{backspace} on an empty FEATS input to select the last feature', {
          backspace: BACKSPACE,
        }),
        tx('{alt}+{down} in a lemma, XPOS or FEATS cell to list earlier values', {
          alt: ALT,
          down: DOWN,
        }),
        tx('{alt}+click a word to open its sentence in the Text Editor', { alt: ALT }),
      ]}
    />

    <Row
      title={t('Tree')}
      clauses={[
        t('drag from one word to another to draw a relation'),
        t('drag from the grey band above the tree to a word to mark the root'),
        t('click a label to rename it'),
        tx('{keys} to jump into the labels', { keys: mod(D) }),
        tx('{left} {right} between labels, {enter} to edit, {down} back to the grid', {
          left: LEFT,
          right: RIGHT,
          enter: ENTER,
          down: DOWN,
        }),
      ]}
    />

    <Row
      title={t('Enhanced')}
      clauses={[
        tx('{keys}+drag to add a relation to the enhanced graph', { keys: mod() }),
        t('the same over a relation of the tree to relabel it there'),
        tx('{keys}+click a relation of the tree, or {label} on its label, to leave it out', {
          keys: mod(),
          label: mod(E),
        }),
        tx('{keys} from the tree’s labels to the enhanced ones, and back', { keys: mod(D) }),
      ]}
    />
  </>
);
