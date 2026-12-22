import { Check } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { fullDate } from '@ui/lib/formatTime.js';
import { t } from '@ui/lib/i18n.js';

const CHANGE = {
  claim: () => t('Claim edited'),
  added: ({ handle }) => t('{handle}: added', { handle }),
  deleted: ({ handle }) => t('{handle}: deleted', { handle }),
  pattern: ({ handle }) => t('{handle}: pattern edited', { handle }),
  // null is a pattern that could not be read.
  count: ({ handle, was, now }) => {
    if (now === null) {
      return t('{handle}: was {was}, now an error', { handle, was: was.toLocaleString() });
    }
    if (was === null) {
      return t('{handle}: was an error, now {now}', { handle, now: now.toLocaleString() });
    }
    return t('{handle}: was {was}, now {now}', {
      handle,
      was: was.toLocaleString(),
      now: now.toLocaleString(),
    });
  },
};

/** The Mark as checked button of a claim, or the date it was checked. `onCheck` is null
 * while a count is not known. */
export const ReviewState = ({ claim, review, onCheck }) =>
  review.state === 'unchecked' || review.state === 'changed' ? (
    <Button
      variant="outline"
      size="sm"
      className="h-7"
      disabled={!onCheck || !claim.claim.trim()}
      onClick={onCheck}
    >
      {t('Mark as checked')}
    </Button>
  ) : (
    <span className="flex items-center gap-1 px-1 text-xs text-muted-foreground" data-checked>
      <Check className="h-3.5 w-3.5" />
      {t('Checked {date}', { date: fullDate(claim.checked.at) })}
    </span>
  );

/** What has changed since a claim was checked, one line each. */
export const ReviewChanges = ({ claim, review }) =>
  review.state === 'changed' && (
    <div className="rounded-md bg-muted px-3 py-2 text-sm" data-changed>
      <p className="font-medium">
        {t('Changed since checked {date}', { date: fullDate(claim.checked.at) })}
      </p>
      <ul className="text-muted-foreground">
        {review.changes.map((change) => (
          <li key={`${change.kind} ${change.handle ?? ''}`}>{CHANGE[change.kind](change)}</li>
        ))}
      </ul>
    </div>
  );
