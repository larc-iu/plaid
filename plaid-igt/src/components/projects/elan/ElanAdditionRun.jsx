// What a run of documents added to a project shows (useElanAdditionRun):
// while it goes, when it fails, and when it is done.

import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Panel, WarningLog } from '../ImportPanels.jsx';
import { elanTally } from '../../../import/elan/tally';
import { t, tm } from '@ui/lib/i18n.js';

/** The failure of the last run, the warnings so far, and the progress bar. */
export const AdditionStatus = ({ run }) => (
  <>
    {run.runError && (
      <Panel tone="error" title={t('Failed to import')}>
        <p className="mt-1 text-xs">{run.runError.message}</p>
        {run.runError.landed > 0 && (
          <p className="mt-1 text-xs">
            {t(
              '{n, plural, one {# document was imported before this.} other {# documents were imported before this.}}',
              { n: run.runError.landed },
            )}
          </p>
        )}
      </Panel>
    )}

    {run.log.length > 0 && <WarningLog log={run.log} />}

    {run.running && run.progress && (
      <div className="flex flex-col gap-2">
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-primary transition-all"
            style={{ width: `${Math.min(100, Math.round(run.progress.pct))}%` }}
          />
        </div>
        <p className="text-xs text-muted-foreground">{run.progress.label}</p>
      </div>
    )}
  </>
);

/**
 * What a whole run made, and the way to the project. `children` go under the
 * result, and with `quiet` the way to the project is not the page's first
 * action (one among them is).
 */
export const AdditionDone = ({ run, projectHref, children = null, quiet = false }) => (
  <div className="flex flex-col gap-4">
    <Panel tone="success" title={t('Import complete')}>
      <p className="mt-1 text-xs">{elanTally(run.results)}</p>
    </Panel>
    {run.log.length > 0 ? (
      <WarningLog log={run.log} />
    ) : (
      run.results.warnings.length > 0 && (
        <Panel
          tone="warning"
          title={t('{n, plural, one {# warning} other {# warnings}}', {
            n: run.results.warnings.length,
          })}
        >
          <ul className="mt-1 list-inside list-disc text-xs">
            {run.results.warnings.map((w, i) => (
              <li key={i}>{tm(w)}</li>
            ))}
          </ul>
        </Panel>
      )
    )}
    {children}
    <div>
      <Button asChild variant={quiet ? 'outline' : 'default'}>
        <Link to={projectHref}>{t('Open project')}</Link>
      </Button>
    </div>
  </div>
);
