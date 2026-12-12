// The look of every "?" legend, a quick reference of a surface's keys,
// gestures and marks: one row per topic, its label in small capitals on the
// left, its clauses as a bulleted list, keys as caps. LegendRow, Kbd and
// KeyChord draw it in React, plaid-igt's lit-html grid takes these strings,
// so the legends cannot drift apart. The panel the rows sit in is the
// RunBar's (runBar.js) or, on the Media tab, a popover.

export const LEGEND_ROW = 'flex gap-3 py-1';

export const LEGEND_TITLE =
  'w-24 shrink-0 pt-1 text-[11px] font-semibold uppercase leading-4 tracking-wide text-muted-foreground';

// A row of clauses, one bullet each.
export const LEGEND_CLAUSES =
  'min-w-0 flex-1 list-disc space-y-0.5 ps-4 leading-6 marker:text-muted-foreground';

// A row of samples, such as the marks, on one line.
export const LEGEND_LINE = 'min-w-0 flex-1 leading-6';

export const LEGEND_KEY = 'rounded-sm border bg-background px-1.5 py-0.5 font-mono text-[11px]';

// The round "?" that opens a legend on its own, with no words beside it.
export const HELP_BUTTON =
  'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:border-primary data-[state=open]:bg-primary data-[state=open]:text-primary-foreground aria-expanded:border-primary aria-expanded:bg-primary aria-expanded:text-primary-foreground';
