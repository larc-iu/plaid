import { formatTime } from '@/domain/media/formatTime.js';

// The grip on an edge of a segment, a proposal or a word of the Align view, by one fixed rule. On an
// edge no other block touches it is 10 px centred on the line, so a press on
// the line or a few pixels either side takes the edge. Where two blocks touch
// (`touching`) the 10 px are split at the line, 5 px inside each block, so a
// press left of the line moves the earlier block's end and one right of it the
// later block's start (REV M6, R2-M1). On a block narrower than 20 px
// (`blockPx`) a grip is at most half its width, so both edges stay reachable
// and a still press on either is a click on the block. Drawn only under the
// pointer or mid-drag (`shown`): on every block they were a heavy bar between
// every pair, and the pointer's resize cursor finds them anyway.
const GRIP = 10;
export const Grip = ({ side, color, shown, touching, blockPx, onMouseDown }) => {
  const width = Math.min(touching ? GRIP / 2 : GRIP, Math.max(1, blockPx / 2));
  // The line is drawn 2 px wide on the block's side of the edge.
  const inside = side === 'left' ? 'to right' : 'to left';
  const lineAt = touching ? 0 : width / 2;
  return (
    <div
      data-grip={side}
      onMouseDown={onMouseDown}
      className={shown ? '' : 'opacity-0 transition-opacity group-hover:opacity-100'}
      style={{
        position: 'absolute',
        [side]: touching ? 0 : -width / 2,
        top: 0,
        bottom: 0,
        width: `${width}px`,
        background: `linear-gradient(${inside}, transparent ${lineAt}px, ${color} ${lineAt}px, ${color} ${lineAt + 2}px, transparent ${lineAt + 2}px)`,
        cursor: 'ew-resize',
        zIndex: 5,
      }}
    />
  );
};

// The times of an edge being dragged, over the block, as it goes.
export const DragTimes = ({ start, end }) => (
  <div
    data-drag-times=""
    className="pointer-events-none absolute left-0 top-0 z-[6] whitespace-nowrap rounded-sm bg-card px-1 font-mono text-[11px] tabular-nums text-foreground shadow"
  >
    {formatTime(start)} – {formatTime(end)}
  </div>
);
