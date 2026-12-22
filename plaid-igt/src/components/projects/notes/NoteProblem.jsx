import { Button } from '@ui/components/ui/button';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { t } from '@ui/lib/i18n.js';

/** What stands over a note that is not saved, in view however far down the
 * person is writing. `problem` is the book's (NoteBook.problemOf). */
export const NoteProblem = ({ problem, onRetry }) => (
  <div className="sticky top-16 z-20 rounded-md bg-background" role="alert" data-problem>
    <Notice tone="error">
      <div className="flex items-center justify-between gap-3">
        <p>
          <span className="font-medium">{t('Not saved')}</span> {problem.message}
        </p>
        <Button variant="outline" size="sm" className="h-7 shrink-0" onClick={onRetry}>
          {t('Try again')}
        </Button>
      </div>
    </Notice>
  </div>
);
