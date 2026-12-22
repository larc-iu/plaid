import { Button } from '@ui/components/ui/button';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { t } from '@ui/lib/i18n.js';

/** What stands over a note that is not saved, in view however far down the
 * person is writing. `problem` is the book's (NoteBook.problemOf). */
export const NoteProblem = ({ problem, onRetry, onReload }) => (
  <div className="sticky top-16 z-20 rounded-md bg-background" role="alert" data-problem>
    <Notice tone="error">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-medium">{t('Not saved')}</p>
          <p>{problem.message}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 text-foreground"
          onClick={problem.stale ? onReload : onRetry}
        >
          {problem.stale ? t('Reload') : t('Try again')}
        </Button>
      </div>
    </Notice>
  </div>
);
