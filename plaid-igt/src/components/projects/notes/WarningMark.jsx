import { forwardRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { cn } from '@ui/lib/utils';

/** A few words on a part of a note that needs a look, such as a search with
 * hits where none are expected. */
export const WarningMark = forwardRef(({ className, children, ...rest }, ref) => (
  <span
    ref={ref}
    className={cn('inline-flex items-center gap-1 text-warning-foreground', className)}
    {...rest}
  >
    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
    {children}
  </span>
));
WarningMark.displayName = 'WarningMark';
