import React from 'react';
import { stableKey } from '@ui/domain/pendingIds.js';
import { formatTime } from '@/domain/media/formatTime.js';
import { cn } from '@ui/lib/utils';
import { DragTimes, Grip } from '../Grip.jsx';

// Under this width a block shows no text: its tooltip and the line below the
// rows carry it.
const LABEL_MIN_PX = 12;
// Under this one its text is cut off without the dots, which would take the
// room of a letter or two.
const DOTS_MIN_PX = 56;
// A word with no room is drawn this wide, over the edge its neighbours share.
const CRAMPED_PX = 6;

// What each state looks like (alignRow.js). A guess is the gray italic of
// every guess in the app, with the dashed edge of a proposed segment. A time
// that is not to be trusted is pale and upright, so it is not taken for one.
const LOOKS = {
  firm: 'border-foreground/45 bg-card text-foreground',
  guess: 'border-dashed border-muted-foreground/60 italic text-muted-foreground',
  outOfDate: 'border-muted-foreground/30 bg-muted/40 text-muted-foreground',
  broken: 'border-muted-foreground/30 bg-muted/40 text-muted-foreground',
};

const Block = React.memo(function Block({
  id,
  rowId,
  text,
  state,
  mark,
  note,
  left,
  width,
  cramped,
  chosen,
  playing,
  times,
  touchLeft,
  touchRight,
  onPress,
  onEdge,
}) {
  const wide = cramped ? CRAMPED_PX : Math.max(1, width);
  // Whether the last press was on a grip, which has its own release: the click
  // the browser makes of it is none on the word.
  const gripped = React.useRef(false);
  const grip = (side, touching) =>
    onEdge &&
    !cramped && (
      <Grip
        side={side}
        color="hsl(var(--foreground) / 0.6)"
        shown={!!times}
        touching={touching}
        blockPx={wide}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          gripped.current = true;
          onEdge(e, id, side === 'left' ? 'begin' : 'end');
        }}
      />
    );
  return (
    <div
      role="option"
      id={`${rowId}-${id}`}
      aria-selected={chosen}
      aria-label={text}
      data-align-word={id}
      data-state={state}
      data-cramped={cramped ? '' : undefined}
      title={[text, mark?.title, note].filter(Boolean).join('\n')}
      className={cn(
        'group absolute inset-y-0 cursor-pointer select-none rounded-sm border',
        LOOKS[state],
        cramped && 'z-[2] bg-card',
        playing && 'bg-primary/15',
        chosen && 'z-[3] ring-2 ring-ring',
        times && 'z-[4]',
      )}
      style={{ left: `${cramped ? left - CRAMPED_PX / 2 : left}px`, width: `${wide}px` }}
      onMouseDown={(e) => {
        gripped.current = false;
        if (e.button === 0) e.preventDefault();
      }}
      onClick={() => {
        if (!gripped.current) onPress(id);
        gripped.current = false;
      }}
    >
      {wide >= LABEL_MIN_PX && (
        <div className="flex h-full items-center justify-center overflow-hidden px-0.5">
          <span
            dir="auto"
            className={cn(
              'min-w-0 overflow-hidden whitespace-nowrap pb-0.5 font-text text-base',
              wide >= DOTS_MIN_PX && 'text-ellipsis',
              mark?.className,
            )}
          >
            {text}
          </span>
        </div>
      )}
      {times && <DragTimes start={times.begin} end={times.end} />}
      {grip('left', touchLeft)}
      {grip('right', touchRight)}
    </div>
  );
});

/**
 * One row of blocks on the time axis of the Align view: the words, and in time
 * whatever else is timed under them. `blocks` is
 * `[{ id, text, begin, end, state, cramped, mark, notes }]` in time,
 * `x(seconds)` where a time stands in pixels, `chosen` the id of the one
 * chosen, `moving` the ids of those being moved, whose times are shown, and
 * `isPlaying(block)` whether it is the one heard. `onPress(id)` is a click,
 * and `onEdge(event, id, 'begin' | 'end')` a press on an edge, null where
 * nothing can be moved.
 *
 * It follows time, so it runs from left to right in every writing direction.
 */
export function AlignRow({
  id: rowId,
  label,
  height,
  blocks,
  x,
  chosen,
  moving,
  isPlaying,
  onPress,
  onEdge,
}) {
  const meet = (a, b) => !!a && !!b && Math.abs(a.end - b.begin) < 0.0005;
  return (
    <div
      role="listbox"
      tabIndex={0}
      dir="ltr"
      aria-label={label}
      aria-orientation="horizontal"
      aria-activedescendant={chosen ? `${rowId}-${chosen}` : undefined}
      data-align-row={rowId}
      className="relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      style={{ height: `${height}px` }}
    >
      {blocks.map((block, i) => (
        <Block
          key={stableKey(block.id)}
          id={block.id}
          rowId={rowId}
          text={block.text}
          state={block.state}
          mark={block.mark}
          note={
            block.notes?.length
              ? block.notes.join('\n')
              : `${formatTime(block.begin)} – ${formatTime(block.end)}`
          }
          left={x(block.begin)}
          width={x(block.end) - x(block.begin)}
          cramped={block.cramped}
          chosen={block.id === chosen}
          playing={isPlaying(block)}
          times={moving?.has(block.id) ? block : null}
          touchLeft={meet(blocks[i - 1], block)}
          touchRight={meet(block, blocks[i + 1])}
          onPress={onPress}
          onEdge={onEdge}
        />
      ))}
    </div>
  );
}
