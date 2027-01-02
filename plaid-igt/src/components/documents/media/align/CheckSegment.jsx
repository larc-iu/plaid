import React from 'react';
import { Check } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui/components/ui/tooltip';
import { t } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';

/**
 * A button that is off while `off`, with the reason on screen in the element
 * `reasonId`. It stays reachable by the keyboard, so its reason is too:
 * aria-disabled, and a press does nothing.
 */
export const ReasonButton = React.forwardRef(function ReasonButton(
  { off, reasonId, onClick, className, ...props },
  ref,
) {
  return (
    <Button
      ref={ref}
      variant="outline"
      size="sm"
      {...props}
      className={cn(
        'h-8 shrink-0',
        off && 'cursor-not-allowed opacity-50 hover:bg-background hover:text-foreground',
        className,
      )}
      {...(off ? { 'aria-disabled': true, 'aria-describedby': reasonId } : {})}
      onClick={() => !off && onClick()}
    />
  );
});

const STOPS = {
  noTime: (n) => t('{n, plural, one {# word has} other {# words have}} no time', { n }),
  outOfDate: (n) => t('{n, plural, one {# time is} other {# times are}} out of date', { n }),
  overlap: (n) =>
    t('{n, plural, one {# time overlaps} other {# times overlap}} another word', { n }),
  outside: (n) => t('{n, plural, one {# time is} other {# times are}} outside the segment', { n }),
  reversed: (n) =>
    t('{n, plural, one {# time ends before it begins} other {# times end before they begin}}', {
      n,
    }),
};

const workText = ({ checked, stop, unchecked }) => {
  if (checked) return t('Checked');
  if (stop) return STOPS[stop.reason](stop.count);
  return t('{n, plural, one {# time} other {# times}} to check', { n: unchecked });
};

/**
 * What is left to do on the segment shown, and Mark as checked, which is off
 * for the reason beside it while a word has no time that stands. `work` is
 * `segmentWork`'s.
 */
export function CheckSegment({ work, readOnly, onCheck }) {
  const reasonId = React.useId();
  const off = !!work.stop || !work.mine;
  return (
    <>
      <span
        id={reasonId}
        role="status"
        data-align-status={work.checked ? 'checked' : 'open'}
        className="ml-auto shrink-0 text-muted-foreground"
      >
        {workText(work)}
      </span>
      {!readOnly && (
        // Without hoverable content the hint closes as the pointer leaves the
        // button. Otherwise one opened while the button was off, and so had no
        // content to leave, stayed open and showed once the button came alive.
        <Tooltip disableHoverableContent>
          <TooltipTrigger asChild>
            <ReasonButton
              data-align-check=""
              className="gap-1"
              off={off}
              reasonId={reasonId}
              onClick={onCheck}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {t('Mark as checked')}
            </ReasonButton>
          </TooltipTrigger>
          {!off && (
            <TooltipContent>{t('Enter to mark as checked and go to the next')}</TooltipContent>
          )}
        </Tooltip>
      )}
    </>
  );
}
