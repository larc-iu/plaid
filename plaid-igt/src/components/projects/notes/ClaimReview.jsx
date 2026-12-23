import { Check } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { fullDate } from '@ui/lib/formatTime.js';
import { t } from '@ui/lib/i18n.js';
import { Explained } from './Explained.jsx';

const CHANGE = {
  claim: () => t('Claim edited'),
  added: ({ handle }) => t('{handle}: added', { handle }),
  deleted: ({ handle }) => t('{handle}: deleted', { handle }),
  pattern: ({ handle }) => t('{handle}: pattern edited', { handle }),
  expectNone: ({ handle }) => t('{handle}: “Expect no hits” edited', { handle }),
  machine: ({ handle }) => t('{handle}: machine-made label', { handle }),
  argument: () => t('Machine-made argument'),
  example: () => t('Machine-made example'),
  argumentRemoved: () => t('Argument removed by the assistant'),
  exampleRemoved: () => t('Example removed by the assistant'),
};

/** The Mark as checked button of a claim, or the date it was checked. */
export const ReviewState = ({ claim, review, onCheck }) =>
  review.state !== 'checked' ? (
    <Explained by={t('Records today’s date. Later edits to the claim or its searches are listed.')}>
      <Button
        variant="outline"
        size="sm"
        className="h-7"
        disabled={!claim.claim.trim()}
        onClick={onCheck}
      >
        {t('Mark as checked')}
      </Button>
    </Explained>
  ) : (
    <Explained by={t('Claim and searches not edited since')}>
      <span
        tabIndex={0}
        className="flex items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground"
        data-checked
      >
        <Check className="h-3.5 w-3.5" />
        {t('Checked {date}', { date: fullDate(claim.checked.at) })}
      </span>
    </Explained>
  );

/** What has changed since a claim was checked, one line each. */
export const ReviewChanges = ({ claim, review }) =>
  review.state === 'changed' && (
    <div className="rounded-md bg-muted px-3 py-2 text-sm" data-changed>
      <p className="font-medium">
        {t('Edited since checked {date}', { date: fullDate(claim.checked.at) })}
      </p>
      <ul className="text-muted-foreground">
        {review.changes.map((change) => (
          <li key={`${change.kind} ${change.handle ?? ''}`}>{CHANGE[change.kind](change)}</li>
        ))}
      </ul>
    </div>
  );
