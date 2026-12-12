import { Fragment } from 'react';
import { cn } from '@ui/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { keys } from '@/lib/keymap.js';
import { t, tx } from '@ui/lib/i18n.js';

// The Media tab's "?" legend, the counterpart of the Analyze grid's: a quick
// reference of the tab's keys and gestures, one short clause each. What they
// lead to, and the rules behind them, are in the guide.

const Kbd = ({ children }) => (
  <kbd className="rounded-sm border bg-background px-1.5 py-0.5 font-mono text-[11px]">
    {children}
  </kbd>
);

// An action's chord as keycaps, in whatever the person has bound it to.
const Chord = ({ id }) =>
  keys.caps(id).map((cap, i) => (
    <Fragment key={i}>
      {i > 0 && '+'}
      <Kbd>{cap}</Kbd>
    </Fragment>
  ));

// A row's clauses, each a message of its own and a bullet of its own.
const Row = ({ label, clauses }) => (
  <div className="flex gap-3 py-1">
    <strong className="w-20 shrink-0 pt-0.5 text-[11px] uppercase tracking-wide text-muted-foreground">
      {label}
    </strong>
    <ul className="min-w-0 flex-1 list-disc space-y-0.5 ps-4 leading-6 marker:text-muted-foreground">
      {clauses.map((clause, i) => (
        <li key={i}>{clause}</li>
      ))}
    </ul>
  </div>
);

// The "?" at the end of the player row. The legend floats over the tab, so
// opening it moves nothing on the page.
export function MediaHelpPopover() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('Keyboard help')}
          title={t('Keyboard help')}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold text-muted-foreground',
            'hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            'data-[state=open]:border-primary data-[state=open]:bg-primary data-[state=open]:text-primary-foreground',
          )}
        >
          ?
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[75vh] w-[min(760px,calc(100vw-32px))] overflow-y-auto p-0"
      >
        <MediaHelp />
      </PopoverContent>
    </Popover>
  );
}

// Key names stay as the keyboard shows them.
const ESC = <Kbd>Esc</Kbd>; // i18n-ignore: a key name
const ENTER = <Kbd>Enter</Kbd>; // i18n-ignore: a key name
const TAB = <Kbd>Tab</Kbd>; // i18n-ignore: a key name
const CTRL = <Kbd>Ctrl</Kbd>; // i18n-ignore: a key name
const CMD = <Kbd>Cmd</Kbd>; // i18n-ignore: a key name
const UP = <Kbd>↑</Kbd>;
const DOWN = <Kbd>↓</Kbd>;
const LEFT = <Kbd>←</Kbd>;
const RIGHT = <Kbd>→</Kbd>;
const SHIFT = <Kbd>⇧</Kbd>;
const BACKSPACE = <Kbd>⌫</Kbd>;
const TIMES = <Kbd>×</Kbd>;

function MediaHelp() {
  const chord = (id) => <Chord id={id} />;
  return (
    <div
      className="rounded-md bg-muted/40 px-3 py-2 text-sm"
      role="region"
      aria-label={t('Keyboard help')}
    >
      <Row
        label={t('Playback')}
        clauses={[
          tx('{keys} play / pause, outside a text box', { keys: chord('media.playPause') }),
          tx('{keys} play / pause the segment or the selected stretch', {
            keys: chord('media.playSegment'),
          }),
          tx('{back} {forward} back / forward 1 s', {
            back: chord('media.seekBack'),
            forward: chord('media.seekForward'),
          }),
          tx('{faster} {slower} faster / slower, in the transcript', {
            faster: chord('media.faster'),
            slower: chord('media.slower'),
          }),
          t('click the speed for 1×'),
          tx('{esc} to clear the selected stretch', { esc: ESC }),
        ]}
      />
      <Row
        label={t('Transcript')}
        clauses={[
          tx('{enter} to save the row and move to the next', { enter: ENTER }),
          tx('{esc} to put the row back', { esc: ESC }),
          tx('{tab} between the speaker and the text', { tab: TAB }),
          tx('{up} {down} the row above or below, from the start or end of the text', {
            up: UP,
            down: DOWN,
          }),
          tx('{prev} {next} the same from anywhere in the row', {
            prev: chord('media.prevRow'),
            next: chord('media.nextRow'),
          }),
          tx('{enter} in the last row to start a new segment', { enter: ENTER }),
          tx('{keys} to split the segment at playback and its text at the caret', {
            keys: chord('media.split'),
          }),
          tx('{keys} to merge it with the next', { keys: chord('media.merge') }),
          tx('{keys} to delete it', { keys: chord('media.deleteRow') }),
          t('on a Mac laptop, Del is fn+⌫ and F2 may need fn'),
        ]}
      />
      <Row
        label={t('Times')}
        clauses={[
          tx('{keys} or a click on a time to edit it', { keys: chord('media.editTimes') }),
          tx('{tab} from the start to the end', { tab: TAB }),
          tx('{left} {right} to move between boxes', { left: LEFT, right: RIGHT }),
          tx('{up} {down} to step the box (milliseconds by 10, {shift}+ by 100)', {
            up: UP,
            down: DOWN,
            shift: SHIFT,
          }),
          tx('{backspace} to zero the box', { backspace: BACKSPACE }),
          tx('{enter} to save, {esc} to put it back', { enter: ENTER, esc: ESC }),
        ]}
      />
      <Row
        label={t('Timeline')}
        clauses={[
          t('drag to mark a stretch for a new segment'),
          t('drag an edge to trim'),
          tx('click to select, {enter} to type in the row', { enter: ENTER }),
          tx('{split} to split at playback, {next} {previous} to merge with the next / previous', {
            split: chord('media.splitSelected'),
            next: chord('media.mergeNext'),
            previous: chord('media.mergePrevious'),
          }),
          tx('{ctrl}/{cmd}+wheel to zoom, wheel to pan', { ctrl: CTRL, cmd: CMD }),
        ]}
      />
      <Row
        label={t('Detection')}
        clauses={[
          t('type into a proposal to make it a segment'),
          tx('{x} or {keys} to discard it', { x: TIMES, keys: chord('media.deleteRow') }),
        ]}
      />
    </div>
  );
}
