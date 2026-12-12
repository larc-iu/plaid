import { Fragment } from 'react';
import { cn } from '@ui/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { keys } from '@/lib/keymap.js';
import { t, tx } from '@ui/lib/i18n.js';

// The Media tab's "?" legend, the counterpart of the Analyze grid's: every
// gesture the tab answers to, in one place, so nobody has to open the guide to
// learn that Enter saves a row or that Shift+Space pauses and resumes a segment.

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
          tx(
            '{keys} pause, or play on the segment you are in or the selected stretch (from its start when playback is elsewhere)',
            { keys: chord('media.playSegment') },
          ),
          tx('{back} {forward} back / forward 1 s', {
            back: chord('media.seekBack'),
            forward: chord('media.seekForward'),
          }),
          tx('{faster} {slower} faster / slower, in the transcript', {
            faster: chord('media.faster'),
            slower: chord('media.slower'),
          }),
          t('Home and End on the seek bar go to the start and the end'),
          t('speed 0.25× to 5×, click the value for 1×'),
          t('loop repeats the segment until you pause'),
          t(
            'the rows follow playback while the caret is in none of them, and stop after you scroll them by hand, until the next seek or play',
          ),
          t('a document opens where its playback was left'),
          tx('{esc} to clear the selected stretch', { esc: ESC }),
        ]}
      />
      <Row
        label={t('Transcript')}
        clauses={[
          t('one row per segment, in time order'),
          t('moving into a row while nothing plays brings its segment into view on the timeline'),
          t(
            'Play segment on entry, above the rows, plays a segment as you move into its row or click it',
          ),
          tx('{enter} to save the row and move to the next', { enter: ENTER }),
          tx('{up} {down} the row above or below, from the start or end of the text', {
            up: UP,
            down: DOWN,
          }),
          tx('{prev} {next} the same from anywhere in the row', {
            prev: chord('media.prevRow'),
            next: chord('media.nextRow'),
          }),
          tx('{esc} to put the row back', { esc: ESC }),
          tx('{tab} between the speaker and the text', { tab: TAB }),
          tx(
            'the New segment row, after a drag on the timeline or {down} past the last row, adds a segment at {enter}, over the stretch marked, or else from the end of the previous one to playback',
            { down: DOWN, enter: ENTER },
          ),
          tx('{esc} there empties it, lets the stretch go and goes back to the last row', {
            esc: ESC,
          }),
          t('Existing text, at its end, makes the segment from words already in the baseline'),
          t(
            "a new segment's text is a sentence of its own, unless it lands inside one, and Existing text leaves the sentences as they are",
          ),
          tx('{keys} to split the segment at playback, its text between the words at the caret', {
            keys: chord('media.split'),
          }),
          tx('{keys} to merge it with the next', { keys: chord('media.merge') }),
          t('a segment whose text is exactly one sentence splits and merges that sentence with it'),
          t(
            'a segment of one word, or with the caret at an end of its text, splits in time, and the half with no words becomes a proposal',
          ),
          t('the bin deletes a segment and its text, asking first when the text has annotations'),
          tx('{keys} to do the same from the row', { keys: chord('media.deleteRow') }),
          t('on a Mac laptop, Del is fn+⌫ and F2 may need fn'),
        ]}
      />
      <Row
        label={t('Times')}
        clauses={[
          t('click a start or end to edit it as boxes of digits'),
          tx("{keys} to edit the row's times", { keys: chord('media.editTimes') }),
          tx('{tab} from the start to the end', { tab: TAB }),
          t('type into the box under the caret'),
          tx('{left} {right} to move between boxes', { left: LEFT, right: RIGHT }),
          tx('{up} {down} to step the box (milliseconds by 10, {shift}+ by 100)', {
            up: UP,
            down: DOWN,
            shift: SHIFT,
          }),
          tx('{backspace} to zero the box', { backspace: BACKSPACE }),
          tx('{keys} to play the segment', { keys: chord('media.playSegment') }),
          tx('{enter} or leave the time to save', { enter: ENTER }),
          tx('{esc} to put it back', { esc: ESC }),
          t('a segment cannot run into one with the same speaker'),
        ]}
      />
      <Row
        label={t('Timeline')}
        clauses={[
          tx(
            'drag to mark a stretch for the new-segment row, which takes the caret ({shift}+arrows select words in Existing text)',
            { shift: SHIFT },
          ),
          t('drag an edge of a segment or a proposal to trim it, its times showing as it goes'),
          t('click a segment or a proposal to select it and mark its row'),
          tx('{enter}, or a click on the row, to type in it', { enter: ENTER }),
          tx(
            '{tab} and {shift}+{tab} on the timeline to select the next and the previous one, leaving it past either end or after {esc}',
            { tab: TAB, shift: SHIFT, esc: ESC },
          ),
          tx(
            '{split} to split the selected one at playback, {next} to merge it with the next, {previous} with the previous',
            {
              split: chord('media.splitSelected'),
              next: chord('media.mergeNext'),
              previous: chord('media.mergePrevious'),
            },
          ),
          t('click the ruler to move playback'),
          t(
            "a ribbon above the ruler, tied to what is selected, plays it, and for a segment or a proposal has Split at playback, Merge with the next and the row's delete",
          ),
          tx('{ctrl}/{cmd}+wheel to zoom, wheel to pan', { ctrl: CTRL, cmd: CMD }),
          t(
            'the zoom buttons halve and double it, and Fit shows the whole recording, or as much as the furthest zoom out holds',
          ),
        ]}
      />
      <Row
        label={t('Detection')}
        clauses={[
          t('Detect speech, in the player, proposes where the utterances are, in the browser'),
          t(
            'Detect closes the dialog once the run has started, and the banner at the top shows it, with Stop',
          ),
          t('leaving the Media tab stops a run'),
          t(
            'a proposal is dashed on the timeline and dashed in the transcript, and holds no text yet',
          ),
          tx('typing into one makes it a segment, saved by {enter} or by moving on', {
            enter: ENTER,
          }),
          tx('{x} or {keys} to discard it', { x: TIMES, keys: chord('media.deleteRow') }),
          t('split and merge a proposal by the same keys and buttons as a segment'),
          t("the dialog's settings re-propose without running the model again"),
          t(
            'proposals are kept with the document until Discard, or Delete segments with Proposed segments or All segments',
          ),
        ]}
      />
      <Row
        label={t('Speakers')}
        clauses={[
          t('a label per segment'),
          t('the timeline colors each speaker alike'),
          t('a new segment keeps the last speaker'),
          t('two segments may overlap in time only when their speakers differ (cross-talk)'),
          t(
            'a segment without a speaker made to overlap another is given one: Speaker 1, Speaker 2…',
          ),
        ]}
      />
      <Row
        label={t('Machine')}
        clauses={[
          tx('a row marked <machine>machine</machine> was made by a service', {
            machine: (c) => <span className="text-[color:var(--plaid-machine)]">{c}</span>,
          }),
          t('rewriting its text makes it yours, unmarked'),
          t('trimming it or changing its speaker confirms it'),
        ]}
      />
    </div>
  );
}
