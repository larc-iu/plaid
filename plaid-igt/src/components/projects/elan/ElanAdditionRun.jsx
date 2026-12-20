// What a run of documents added to a project shows (useElanAdditionRun):
// while it goes, when it fails, and when it is done.

import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Panel, WarningLog } from '../ImportPanels.jsx';
import { elanTally } from '../../../import/elan/tally';
import { listOf, t } from '@ui/lib/i18n.js';
import { changesOf } from '@/import/elan/changes';
import { ChangesOnImport } from './ElanChanges.jsx';

/**
 * A run's log: its failures as the other imports show them, and what it
 * changed folded, one line for each kind (ElanChanges). `changes` are those,
 * where the screen gives them, else they are summed from the log.
 */
const RunLog = ({ log, changes: given = null }) => {
  const failed = log.filter((e) => e.failed);
  const changes =
    given ??
    changesOf(
      log
        .filter((e) => !e.failed)
        .map((e) => ({
          text: e.text,
          documents: e.documents ?? (e.document ? [e.document] : null),
        })),
    );
  return (
    <>
      {failed.length > 0 && <WarningLog log={failed} />}
      <ChangesOnImport changes={changes} />
    </>
  );
};

/**
 * The failure of the last run, the documents that failed so far, and the
 * progress bar. The changes on import are the Import card's, said once.
 */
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
        {/* Replace deletes each document only with its replacement: those
            not reached are as they were (RP36 H2). */}
        {run.runError.replaced?.length > 0 && (
          <p className="mt-1 text-xs">
            {t('{n, plural, one {Replaced: {names}.} other {Replaced: {names}.}}', {
              n: run.runError.replaced.length,
              names: listOf(run.runError.replaced),
            })}
          </p>
        )}
        {run.runError.notReplaced?.length > 0 && (
          <p className="mt-1 text-xs">
            {t(
              '{n, plural, one {Not replaced, kept as it was: {names}.} other {Not replaced, kept as they were: {names}.}}',
              { n: run.runError.notReplaced.length, names: listOf(run.runError.notReplaced) },
            )}
          </p>
        )}
      </Panel>
    )}

    {run.log.some((e) => e.failed) && <WarningLog log={run.log.filter((e) => e.failed)} />}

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
 * action (one among them is). `changes` are the changes on import as the
 * screen said them before the import (changes.js buildChanges), where it did.
 */
export const AdditionDone = ({
  run,
  projectHref,
  children = null,
  quiet = false,
  changes = null,
}) => (
  <div className="flex flex-col gap-4">
    <Panel tone="success" title={t('Import complete')}>
      <p className="mt-1 text-xs">{elanTally(run.results)}</p>
    </Panel>
    {run.log.length > 0 ? (
      <RunLog log={run.log} changes={changes} />
    ) : (
      <ChangesOnImport
        changes={changes ?? changesOf(run.results.warnings.map((text) => ({ text })))}
      />
    )}
    {children}
    <div>
      <Button asChild variant={quiet ? 'outline' : 'default'}>
        <Link to={projectHref} data-open-project>
          {t('Open project')}
        </Link>
      </Button>
    </div>
  </div>
);
