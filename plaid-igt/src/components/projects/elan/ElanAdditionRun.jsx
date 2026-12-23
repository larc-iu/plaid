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
 * changed folded, one line for each kind (ElanChanges). `changes` are those
 * the screen said before the run, where it gives them, `said` the build's
 * lines they came from: the log's other lines, such as segments the project
 * could not keep, are the run's own and are said after them.
 */
const RunLog = ({ log, changes: given = null, said = [] }) => {
  const failed = log.filter((e) => e.failed);
  const before = new Set(said.map((text) => JSON.stringify(text)));
  const own = changesOf(
    log
      .filter((e) => !e.failed && !(given && before.has(JSON.stringify(e.text))))
      .map((e) => ({
        text: e.text,
        documents: e.documents ?? (e.document ? [e.document] : null),
      })),
  );
  const changes = given ? [...given, ...own] : own;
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
    {run.runError?.stopped && (
      // A stop the person pressed: nothing broke.
      <Panel title={t('Import stopped')}>
        <p className="mt-1 text-xs">
          {run.runError.written?.length
            ? t(
                '{n, plural, one {# document imported before the stop: {names}.} other {# documents imported before the stop: {names}.}}',
                { n: run.runError.written.length, names: listOf(run.runError.written) },
              )
            : t('No document imported.')}
        </p>
      </Panel>
    )}
    {run.runError && !run.runError.stopped && (
      <Panel tone="error" title={t('Import failed')}>
        <p className="mt-1 text-xs">{run.runError.message}</p>
        {/* Every document the run wrote before it failed, by name: the
            others are not in the project. Nothing where that is not
            known, the connection lost. */}
        {run.runError.written && (
          <p className="mt-1 text-xs">
            {run.runError.written.length
              ? t(
                  '{n, plural, one {# document imported before the error: {names}.} other {# documents imported before the error: {names}.}}',
                  { n: run.runError.written.length, names: listOf(run.runError.written) },
                )
              : t('No document imported.')}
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
 * screen said them before the import (changes.js importChanges), where it did,
 * and `said` the build's lines they came from.
 */
export const AdditionDone = ({
  run,
  projectHref,
  children = null,
  quiet = false,
  changes = null,
  said = [],
}) => (
  <div className="flex flex-col gap-4">
    <Panel tone="success" title={t('Import complete')}>
      <p className="mt-1 text-xs">{elanTally(run.results)}</p>
      {run.stale && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('Reload the page to see the project’s new fields.')}
        </p>
      )}
    </Panel>
    {run.log.length > 0 ? (
      <RunLog log={run.log} changes={changes} said={said} />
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
