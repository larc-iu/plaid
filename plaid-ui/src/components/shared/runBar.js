import { cn } from '../../lib/utils.js';
import { buttonVariants } from '../ui/button.jsx';

// The classes of the row over every annotation surface (igt's Analyze grid,
// ud's tree and grid, umr's canvas): the sentence count or pager first, the
// button that runs a machine over the document at the end beside the
// surface's help toggle (owner, 2026-12-13), and the help's panel under the
// row. RunBar
// draws it in React. plaid-igt's lit-html island takes the same strings, so
// the three rows cannot drift apart.

export const RUN_BAR = 'flex min-h-9 flex-wrap items-center gap-3';

// The group at the row's end: the run, then the help toggle. It takes the
// free space before it, so it sits at the end with or without a run.
export const RUN_BAR_END = 'ms-auto flex items-center gap-3';

// The run button is the History button's twin: outline, small, its icon at
// 16px. ServiceRunButton takes `size="sm"` for it.
export const RUN_BUTTON = cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'gap-1.5');

export const HELP_TOGGLE =
  'group ms-auto inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export const HELP_MARK =
  'inline-flex h-4 w-4 items-center justify-center rounded-full border border-border font-medium group-aria-expanded:border-primary group-aria-expanded:bg-primary group-aria-expanded:text-primary-foreground';

// The panel holds legend.js's rows, as the Media tab's popover does, and
// scrolls past three quarters of the window as that popover does.
export const HELP_PANEL =
  'mt-2 max-h-[75vh] max-w-3xl overflow-y-auto rounded-md border border-border bg-muted/30 px-3 py-2 text-sm';

// The document's sentence count, and its pager once the sentences run past one
// page, sit at the start of the row. The same pager closes the list at the
// bottom, centred. RunBarPager draws both in React, plaid-igt's island takes
// these strings.
export const RUN_COUNT = 'whitespace-nowrap text-xs tabular-nums text-muted-foreground';

export const PAGER = 'inline-flex items-center gap-0.5 text-xs text-muted-foreground';

export const PAGER_BUTTON = cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'h-7 w-7');

export const PAGER_LABEL = 'whitespace-nowrap px-1 tabular-nums';

// The bottom pager's own row, under the last sentence.
export const PAGER_FOOT = 'flex justify-center pb-6 pt-2';
