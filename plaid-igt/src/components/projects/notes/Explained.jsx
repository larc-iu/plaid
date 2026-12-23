import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@ui/components/ui/tooltip';

/** `children`, one element, with a line under it that says what its words mean,
 * while the pointer or the keyboard is on it. An element the keyboard would pass
 * by takes a tabIndex from its caller. */
export const Explained = ({ by, children }) => (
  <TooltipProvider delayDuration={300}>
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-xs">
        {by}
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
);
