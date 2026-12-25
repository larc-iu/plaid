import { useId, useState } from 'react';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from 'lucide-react';
import { msg, t } from '../../lib/i18n.js';
import {
  RUN_BAR,
  RUN_BAR_END,
  HELP_TOGGLE,
  HELP_MARK,
  HELP_PANEL,
  RUN_COUNT,
  PAGER,
  PAGER_BUTTON,
  PAGER_LABEL,
  PAGER_FOOT,
} from './runBar.js';
import { formatNumber } from '../../lib/formatNumber.js';

/**
 * The row over an annotation surface, the same in every app: what the row
 * carries (the sentence count or pager) at the start, the button that runs a
 * machine over the document at the end beside the surface's help toggle, and
 * the help itself in a panel under the row while it is open. plaid-igt's
 * lit-html grid draws the same row from `runBar.js`.
 *
 * Props:
 * - `run`: the run's opener (a ServiceSpotDialog with `size="sm"`), or null.
 * - `children`: anything else the row carries, before the run.
 * - `helpLabel`, `help`: the toggle's words and the panel's content. No
 *   `help`, no toggle.
 * - `className`: merged over the wrapper's own. The gap above it is the
 *   document shell's, the same over every tab.
 *
 * Draws nothing when it has nothing to carry.
 */
export function RunBar({ run = null, children = null, helpLabel, help = null, className }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!run && !children && !help) return null;
  return (
    <div className={className}>
      <div className={RUN_BAR}>
        {children}
        {(run || help) && (
          <div className={RUN_BAR_END}>
            {run}
            {help && (
              <button
                type="button"
                className={HELP_TOGGLE}
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpen((was) => !was)}
              >
                <span aria-hidden="true" className={HELP_MARK}>
                  ?
                </span>
                {helpLabel}
              </button>
            )}
          </div>
        )}
      </div>
      {help && open && (
        <div id={panelId} className={HELP_PANEL}>
          {help}
        </div>
      )}
    </div>
  );
}

const PAGER_STEPS = [
  { icon: ChevronFirst, label: msg('First page'), to: () => 0, at: 'start' },
  { icon: ChevronLeft, label: msg('Previous page'), to: (p) => p - 1, at: 'start' },
  null,
  { icon: ChevronRight, label: msg('Next page'), to: (p) => p + 1, at: 'end' },
  { icon: ChevronLast, label: msg('Last page'), to: (p, n) => n - 1, at: 'end' },
];

const sentenceCount = (v) => t('{total} {n, plural, one {sentence} other {sentences}}', v);

/**
 * The sentences' place in the RunBar, at its start: the count while they fit
 * on one page, the pager once they do not. `position="bottom"` is the same
 * pager under the last sentence, centred, and nothing on a single page.
 *
 * Takes the shape `usePagedList` returns, so a call site spreads it:
 *   <RunBarPager {...paged} onPage={setPage} />
 * Nothing at all without sentences: the empty state says so.
 *
 * `countLabel({ n, total })` names the count as one message, `n` the number
 * for the plural and `total` the number as written, as ListCount takes it.
 * Left out, it counts sentences.
 */
export function RunBarPager({
  page,
  pageCount,
  rangeStart,
  rangeEnd,
  total,
  onPage,
  countLabel = sentenceCount,
  position = 'top',
}) {
  if (!total) return null;
  if (pageCount <= 1) {
    if (position === 'bottom') return null;
    return (
      <span className={RUN_COUNT}>{countLabel({ n: total, total: formatNumber(total) })}</span>
    );
  }
  const pager = (
    <div className={PAGER}>
      {PAGER_STEPS.map((step) => {
        if (!step) {
          return (
            <span key="label" className={PAGER_LABEL}>
              {t('{start}–{end} of {total}', {
                start: formatNumber(rangeStart),
                end: formatNumber(rangeEnd),
                total: formatNumber(total),
              })}
            </span>
          );
        }
        const Icon = step.icon;
        const disabled = step.at === 'start' ? page === 0 : page >= pageCount - 1;
        return (
          <button
            key={step.label}
            type="button"
            className={PAGER_BUTTON}
            aria-label={t(step.label)}
            title={t(step.label)}
            disabled={disabled}
            onClick={() => onPage(step.to(page, pageCount))}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        );
      })}
    </div>
  );
  return position === 'bottom' ? <div className={PAGER_FOOT}>{pager}</div> : pager;
}
