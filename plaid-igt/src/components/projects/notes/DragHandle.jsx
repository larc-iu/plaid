import { GripVertical } from 'lucide-react';
import { t } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';

/** What a claim or a text block is dragged by. The keyboard has Move up and Move
 * down in the menu of each, so this is no stop for it. */
export const DragHandle = ({ onGrab, className }) => (
  <span
    aria-hidden
    title={t('Drag to move')}
    data-drag
    onPointerDown={onGrab}
    // The mouse press after it selects no text either.
    onMouseDown={(e) => e.preventDefault()}
    className={cn(
      'absolute inset-y-0 start-0 z-10 flex w-4 cursor-grab touch-none select-none justify-center text-muted-foreground opacity-40 hover:opacity-100 active:cursor-grabbing [@media(hover:none)]:opacity-70',
      className,
    )}
  >
    <GripVertical className="h-4 w-4 shrink-0" />
  </span>
);

/** Where the piece being dragged goes when it is let go. */
export const DropLine = () => (
  <div className="relative -my-4 h-4" data-drop-line>
    <div className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-primary" />
  </div>
);
