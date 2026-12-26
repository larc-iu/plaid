// Shared chrome for the four project-import wizards (FLEx, CLDF, ELAN, the
// archive): the page's header, the place a file is dropped, the boxed notice
// every step uses, the grouped copyable warning list a long run produces, the
// project-name box, and what a run shows while it goes and when it stops.
//
// The wizards differ in what they read and what they ask; they do not differ in
// any of this, and when each screen wrote its own they drifted: one clamped the
// progress bar and three did not, and the same failure was reported in four
// wordings.

import { useEffect, useState } from 'react';
import { Square, Upload } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Progress } from '@ui/components/ui/progress';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { FileDropzone } from '@ui/components/shared/FileDropzone.jsx';
import { cn } from '@ui/lib/utils';
import { Breadcrumb } from '@ui/components/shared/Breadcrumb.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { formatElapsed } from '@ui/hooks/useRunProgress.js';
import { notifySuccess } from '@/utils/feedback';
import { TYPE } from '@ui/lib/typeScale.js';
import { documentNames } from './documentNames.js';
import { t, tm } from '@ui/lib/i18n.js';
import { UnfinishedImport } from './UnfinishedImport.jsx';

const newProjectCrumbs = () => [
  { label: t('Projects'), to: '/projects', fixed: true },
  { label: t('New project'), to: '/projects/new', fixed: true },
];

/**
 * The top of an import page: where it sits (`crumbs`, by default under New
 * project), its title, and what it does (`children`, one paragraph).
 */
export const ImportHeader = ({ crumbs = newProjectCrumbs(), title, children }) => (
  <>
    <Breadcrumb items={crumbs} />
    <div>
      <h1 className={TYPE.page}>{title}</h1>
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  </>
);

/**
 * The dashed box a file is dropped on (plaid-ui's FileDropzone, which every
 * app's import screens share). `onFiles` is given the files. With `onChoose`
 * the box holds a button that opens the page's own file input (which the page
 * keeps, to add files later), otherwise the whole box opens its own input
 * (`accept`, `multiple`), by click or from the keyboard.
 */
export const FileDropZone = ({
  onFiles,
  title,
  hint,
  accept,
  multiple = false,
  onChoose = null,
  chooseLabel,
}) => (
  <FileDropzone
    onFiles={onFiles}
    accept={accept}
    multiple={multiple}
    clickable={!onChoose}
    className={cn('gap-3 rounded-lg', onChoose ? 'p-10' : 'p-12')}
  >
    <Upload className="h-8 w-8 text-muted-foreground" />
    {!onChoose && <p className="font-medium">{title}</p>}
    <p className="text-sm text-muted-foreground">{hint}</p>
    {onChoose && (
      <Button type="button" onClick={onChoose}>
        {chooseLabel}
      </Button>
    )}
  </FileDropzone>
);

/** What a page shows while it reads the file it was given. */
export const ReadingPanel = ({ label }) => (
  <div className="rounded-lg border bg-card p-12 text-center">
    <Loading label={label} className="p-0" />
  </div>
);

/**
 * The boxed notice every wizard step uses: a title line and what goes under
 * it. `tone` is a shared Notice tone (`warning`, `error`, `success`, `info`),
 * or `muted` for a plain grey box that asks nothing of the reader. `icon`
 * replaces the tone's own.
 */
export const Panel = ({ tone = 'muted', icon, title, children }) => {
  const body = (
    <>
      {title && <p className="font-medium">{title}</p>}
      {children}
    </>
  );
  if (tone !== 'muted') {
    return (
      <Notice tone={tone} icon={icon} className="p-3">
        {body}
      </Notice>
    );
  }
  const Icon = icon;
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
      {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0 flex-1">{body}</div>
    </div>
  );
};

// Every warning the import raises, in the order it raised them, grouped by the
// document it came from. On screen while the run is still going, because on a
// long corpus a problem is worth seeing before the end, and scrollable because
// a real corpus can raise hundreds.
// Past this many, the list is a wall rather than information, and rendering one
// node per warning starts to cost. A corpus that capitalises its word tier
// systematically raises one per utterance, so thousands is a real shape.
const LOG_RENDER_LIMIT = 200;

// What the import could not do (a recording not added) is a failure and drawn
// broken. Every other entry is a notice and drawn plain: the import went
// through, and warm tones mean broken. Each entry says which it is, `failed`.
export const WarningLog = ({ log }) => {
  const failed = log.filter((e) => e.failed);
  const notes = log.filter((e) => !e.failed);
  return (
    <>
      {failed.length > 0 && (
        <LogPanel
          log={failed}
          tone="error"
          title={t('{n, plural, one {# failure} other {# failures}}', { n: failed.length })}
          copied={t('Failures copied')}
        />
      )}
      {notes.length > 0 && (
        <LogPanel
          log={notes}
          title={t('{n, plural, one {# warning} other {# warnings}}', { n: notes.length })}
          copied={t('Warnings copied')}
        />
      )}
    </>
  );
};

const LogPanel = ({ log, tone, title, copied }) => {
  const groups = [];
  // An entry of several documents (one line for each kind) is headed by
  // their names.
  const headOf = (entry) =>
    entry.documents?.length > 1 ? documentNames(entry.documents) : (entry.document ?? null);
  for (const entry of log.slice(0, LOG_RENDER_LIMIT)) {
    const last = groups[groups.length - 1];
    const head = headOf(entry);
    if (last && last.document === head) last.items.push(tm(entry.text));
    else groups.push({ document: head, items: [tm(entry.text)] });
  }
  const hidden = log.length - Math.min(log.length, LOG_RENDER_LIMIT);
  // Copy takes the whole log, not just the part on screen: the cap is about
  // what is readable, not about what was recorded.
  const asText = () => log.map((e) => `${headOf(e) ?? t('Corpus')}\t${tm(e.text)}`).join('\n');
  return (
    <Panel tone={tone} title={title}>
      <div className="mt-2 max-h-64 overflow-y-auto rounded-md border bg-background/60 p-2">
        {groups.map((g, gi) => (
          <div key={gi} className={gi ? 'mt-2' : ''}>
            <p className="text-xs font-medium">{g.document ?? t('The corpus as a whole')}</p>
            <ul className="list-inside list-disc text-xs text-muted-foreground">
              {g.items.map((text, i) => (
                <li key={i}>{text}</li>
              ))}
            </ul>
          </div>
        ))}
        {hidden > 0 && (
          <p className="mt-2 text-xs font-medium">
            {t('and {n, number} more, which Copy includes.', { n: hidden })}
          </p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2"
        onClick={() => {
          navigator.clipboard?.writeText(asText());
          notifySuccess(copied);
        }}
      >
        {t('Copy')}
      </Button>
    </Panel>
  );
};

/**
 * What an import that went through could not do (`failures`, texts), drawn
 * broken, for a screen that lists its warnings itself. Nothing when none.
 */
export const ImportFailures = ({ failures }) =>
  failures?.length ? (
    <Panel
      tone="error"
      title={t('{n, plural, one {# failure} other {# failures}}', { n: failures.length })}
    >
      <ul className="mt-1 list-inside list-disc text-xs">
        {failures.map((f, i) => (
          <li key={i}>{tm(f)}</li>
        ))}
      </ul>
    </Panel>
  ) : null;

/** The project's name. */
export const ProjectNameField = ({ id, value, onChange, disabled }) => (
  <div className="rounded-lg border bg-card p-4">
    <Label className="mb-1 block text-sm font-medium" htmlFor={id}>
      {t('Project name')}
    </Label>
    <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} />
  </div>
);

/**
 * A whole run whose record could not be cleared: the project holds everything
 * and opens once **Try again** clears it (`onRetry`, answering whether it did).
 * `title` replaces the line for a run that is not an import (Copy project).
 */
export const FinishPending = ({ onRetry, title = null }) => {
  const [busy, setBusy] = useState(false);
  return (
    <Panel tone="error" title={title ?? t('The import finished but could not be marked done.')}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onRetry();
          } finally {
            setBusy(false);
          }
        }}
      >
        {t('Try again')}
      </Button>
    </Panel>
  );
};

/**
 * A run while it goes: its bar, what it is doing, how much of that is done,
 * and a clock that ticks from the moment this is shown, whether or not the
 * run says anything, so no wait looks like a hang. `progress` is
 * `{label, detail, pct, busy}` (import/progress.js), null before the run has
 * said anything. With no `pct` the whole bar pulses, and with `busy` it
 * pulses where it stands. `children` go at the end of the line.
 */
export const RunProgress = ({ progress, children }) => {
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  const known = Number.isFinite(progress?.pct);
  return (
    <div className="flex flex-col gap-2" data-run-progress>
      <Progress
        value={known ? progress.pct : undefined}
        label={t('Progress')}
        className={cn(known && progress.busy && 'animate-pulse')}
      />
      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <p role="status">{progress?.label ?? t('Starting…')}</p>
        <span className="flex shrink-0 items-center gap-3 tabular-nums">
          {progress?.detail && <span data-run-detail>{progress.detail}</span>}
          <span>{formatElapsed(now - startedAt)}</span>
          {children}
        </span>
      </div>
    </div>
  );
};

/**
 * Stop, for a run. Once pressed (`stopping`) it says so until what it waits
 * for is over: a request on its way to the server lands first.
 */
export const StopButton = ({ stopping = false, onStop, ...rest }) => (
  <Button type="button" variant="outline" disabled={stopping} onClick={onStop} {...rest}>
    <Square className="h-3.5 w-3.5" /> {stopping ? t('Stopping…') : t('Stop')}
  </Button>
);

/**
 * What a run shows: its progress (RunProgress) while it goes, and why it stopped
 * once it has. `children` sit between the two, which is where ELAN puts its
 * warning log.
 *
 * `unfinished` is the project a run that stopped left (`{id, name}`), offered
 * for deletion (UnfinishedImport) with `client`, and `onDeleted` once it is
 * gone.
 *
 * `stopped` is the run hook's own answer to whether the Stop button ended
 * it. Reading that off the error's wording titled any failure whose message
 * happened to carry the word "cancel" as one the person had asked for, and
 * threw away the only explanation of it.
 *
 * `stoppedTitle`, `failedTitle` and `unfinishedText` name the run on a
 * screen that is not an import (Copy project).
 */
export const ImportRunPanel = ({
  stage,
  runError,
  stopped = false,
  stoppedTitle = null,
  failedTitle = null,
  unfinishedText = null,
  unfinished = null,
  client = null,
  onDeleted,
  progress,
  onStop,
  stopping = false,
  children,
}) => (
  <>
    {runError && stage !== 'running' && (
      <Panel
        tone="error"
        title={
          stopped ? (stoppedTitle ?? t('Import stopped')) : (failedTitle ?? t('Failed to import'))
        }
      >
        {!stopped && <p className="mt-1 text-xs">{runError}</p>}
        {unfinished && (
          <div className="mt-2 text-xs">
            <UnfinishedImport
              client={client}
              project={unfinished}
              canManage
              onDeleted={onDeleted}
              notFinished={unfinishedText}
            />
          </div>
        )}
      </Panel>
    )}
    {children}
    {stage === 'running' && (
      <div className="rounded-lg border bg-card p-4">
        <RunProgress progress={progress}>
          {onStop && <StopButton size="sm" stopping={stopping} onStop={onStop} />}
        </RunProgress>
      </div>
    )}
  </>
);
