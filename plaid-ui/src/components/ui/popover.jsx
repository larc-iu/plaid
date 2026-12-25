import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '../../lib/utils.js';
import { useFocusReturn } from '../../lib/focusReturn.js';
import { scrollThroughLock } from '../../lib/scrollThroughLock.js';

const Popover = PopoverPrimitive.Root;
const PopoverTrigger = PopoverPrimitive.Trigger;
const PopoverAnchor = PopoverPrimitive.Anchor;

const PopoverContent = React.forwardRef(
  (
    {
      className,
      align = 'center',
      sideOffset = 4,
      onWheel,
      onTouchMove,
      onCloseAutoFocus,
      ...props
    },
    ref,
  ) => {
    const back = useFocusReturn(ref, onCloseAutoFocus, { ownOnly: true });
    return (
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={back.ref}
          onCloseAutoFocus={back.onClose}
          align={align}
          sideOffset={sideOffset}
          className={cn(
            'z-50 w-72 overscroll-contain rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
            className,
          )}
          {...props}
          // Scrolls inside a modal dialog too (lib/scrollThroughLock.js).
          {...scrollThroughLock({ onWheel, onTouchMove })}
        />
      </PopoverPrimitive.Portal>
    );
  },
);
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
