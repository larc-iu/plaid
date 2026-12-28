// Copy project, on the project's General settings directly above Delete, for
// its maintainers: a new project with this one's texts, analyses,
// vocabularies and media, made as an export of the whole project as a Plaid
// IGT archive and an import of that archive would make it
// (import/native/copyProject.js), with the archive import's run, record and
// progress (useProjectImportRun). A copy that stops leaves a project that is
// only deleted, as an archive import that stops does.
//
// The dialog cannot be closed while the copy runs. It goes to the new project
// once the copy is whole, and stays to show the warnings when there are any,
// or Try again when the copy could not be marked done. A copy left by Back
// runs on and ends without a word: no toast and no move, only the project in
// the list, or the unfinished import there when it did not finish.

import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@ui/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@ui/components/ui/dialog';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { canManageProject } from '@ui/domain/permissions.js';
import { freeDocumentName } from '@ui/lib/documentNames.js';
import { isEnter } from '@ui/lib/chords.js';
import { useUnsavedGuard } from '@ui/hooks/useUnsavedDraft.js';
import { t, tm } from '@ui/lib/i18n.js';
import { useAuth } from '../../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { useProjectImportRun } from '@/hooks/useProjectImportRun';
import { notifySuccess, humanizeError } from '@/utils/feedback';
import { NATIVE_IMPORT_KIND } from '@/domain/importFinish';
import { ExportCancelled } from '../../../export/runExport';
import { readProjectArchive } from '../../../import/native/copyProject';
import { NATIVE_OPERATION } from '../../../import/native/plan';
import { planArchiveImport } from '../../../import/native/run';
import { ingestLimitsFor } from '../../../import/ingest';
import { plannedImportProgress } from '../../../import/progress';
import { FinishPending, ImportFailures, ImportRunPanel } from '../ImportPanels';

// How much of the bar reading the project takes. The rest is the import.
const READ_SHARE = 30;

/**
 * The card and its dialog. `project` is the page's project read. Draws
 * nothing for someone who cannot manage it.
 */
export const CopyProjectCard = ({ project }) => {
  const { client: session, user } = useAuth();
  // The run's own client, as the archive import has one.
  const client = useClientApart(session);
  const navigate = useNavigate();
  const guardLeaving = useUnsavedGuard();
  const run = useProjectImportRun({ client, kind: NATIVE_IMPORT_KIND, notify: false });

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  // Whether the dialog's name is still being read.
  const [readingNames, setReadingNames] = useState(false);
  // While the project is read: its progress, as RunProgress draws it.
  const [reading, setReading] = useState(null);
  const [readError, setReadError] = useState(null);
  const stopRef = useRef(false);
  // Whether Stop was pressed while the project is read.
  const [stopping, setStopping] = useState(false);
  // Whether the card is still on screen: a copy left by Back ends silently.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (!canManageProject(project, user)) return null;

  const running = !!reading || run.stage === 'running';
  const done = run.stage === 'done';
  const trimmed = name.trim();
  // A blank name is refused. A name another project has is not, as New
  // project does not refuse one.
  const canCopy = !!trimmed && !readingNames && !running && !run.unfinished;

  // The dialog opens with its name already in the field: the first free
  // "<name> (2)" among the projects listed, as a document copy does it.
  const openDialog = async () => {
    setReadingNames(true);
    let names = null;
    try {
      names = (await session.projects.list()).map((p) => p.name ?? '');
    } catch {
      // No names to steer clear of: the field opens blank for the reader to fill.
    }
    setName(names ? freeDocumentName(project.name ?? '', names) : '');
    setReadError(null);
    if (run.stage === 'done') run.setStage('pick');
    setReadingNames(false);
    setOpen(true);
  };

  const onOpenChange = (next) => {
    // Nothing closes the dialog while the copy runs.
    if (!next && running) return;
    setOpen(next);
  };

  const copy = async () => {
    if (!canCopy) return;
    const copyName = trimmed;
    stopRef.current = false;
    setStopping(false);
    setReadError(null);
    setReading({ label: t('Reading the project…'), pct: null });
    let read;
    try {
      const source = await client.projects.get(project.id);
      read = await readProjectArchive({
        client,
        project: source,
        shouldStop: () => stopRef.current,
        onProgress: ({ done: n, total, name: docName }) =>
          setReading({
            label: docName
              ? t('Reading “{name}” ({done, number}/{total, number})', {
                  name: docName,
                  done: n + 1,
                  total,
                })
              : t('Reading the project…'),
            pct: total && n ? (n / total) * READ_SHARE : null,
            busy: true,
          }),
      });
    } catch (e) {
      if (!mounted.current) return;
      setReading(null);
      if (!(e instanceof ExportCancelled)) {
        console.error('Reading the project to copy failed:', e);
        setReadError(humanizeError(e));
      }
      return;
    }
    const { archive, warnings: readWarnings } = read;
    // The server's request size, read when the copy starts: nothing is read
    // for a dialog that is only opened.
    const limits = await client.server?.limits?.().catch(() => null);
    // The run takes over the bar with no gap: Copy is never there to press again.
    setReading(null);
    const res = await run.start({
      source: project.name ?? null,
      // The read's warnings first, then the plan's.
      planned: async () => {
        const plan = await planArchiveImport(client, archive, copyName);
        return {
          ...plan,
          warnings: [...readWarnings.map((text) => ({ text, document: null })), ...plan.warnings],
        };
      },
      operation: NATIVE_OPERATION,
      limits: ingestLimitsFor(limits),
      onProgress: (p, setProgress) => plannedImportProgress(setProgress)(p),
    });
    if (!res || !mounted.current) return;
    if (res.warnings?.length || res.failures?.length || res.finishPending) return;
    notifySuccess(t('Copied to “{name}”', { name: copyName }));
    // Leaving is what is asked about: a name typed above goes with this page.
    if (!(await guardLeaving())) return;
    navigate(`/projects/${run.projectIdRef.current}`);
  };

  // Reading the project fills the bar to READ_SHARE, the import the rest.
  const progress = reading ?? {
    ...run.progress,
    pct: Number.isFinite(run.progress?.pct)
      ? READ_SHARE + (run.progress.pct * (100 - READ_SHARE)) / 100
      : null,
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Copy project')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {t(
            'A new project with this one’s texts, analyses, comments, vocabularies, media and files. History and members are not copied.',
          )}
        </p>
        <Button
          variant="outline"
          className="self-start"
          onClick={openDialog}
          disabled={readingNames}
        >
          <Copy className="h-4 w-4" /> {t('Copy project')}
        </Button>
      </CardContent>

      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* One column no wider than the dialog, and a long document name in
            the progress line broken where it must be: the line once pushed
            the name box and the bar past the dialog's edge. */}
        <DialogContent
          className="max-w-md grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere]"
          showClose={!running}
        >
          <DialogHeader>
            <DialogTitle>{t('Copy project')}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="copy-project-name">{t('Name for the copy')}</Label>
            <Input
              id="copy-project-name"
              value={name}
              placeholder={project.name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => isEnter(e) && copy()}
              disabled={running || done || !!run.unfinished}
              autoFocus
            />
          </div>

          {readError && (
            <Notice tone="error" className="p-3">
              <p className="font-medium">{t('Failed to copy')}</p>
              <p className="mt-1 text-xs">{readError}</p>
            </Notice>
          )}

          <ImportRunPanel
            stage={reading ? 'running' : run.stage}
            runError={run.runError}
            stopped={run.stopped}
            stoppedTitle={t('Copy stopped')}
            failedTitle={t('Failed to copy')}
            unfinishedText={t('This copy did not finish. Delete it and copy again.')}
            unfinished={run.unfinished}
            client={client}
            onDeleted={run.clearUnfinished}
            progress={progress}
            onStop={
              reading
                ? () => {
                    stopRef.current = true;
                    setStopping(true);
                  }
                : run.stop
            }
            stopping={reading ? stopping : run.stopping}
          />

          {done && run.finishPending && (
            <FinishPending
              onRetry={run.retryFinish}
              title={t('The copy finished but could not be marked done.')}
            />
          )}

          {done && run.results && <ImportFailures failures={run.results.failures} />}

          {done && run.results && run.results.warnings?.length > 0 && (
            <Notice tone="warning" className="p-3">
              <p className="font-medium">
                {t('Copied with {n, plural, one {# warning} other {# warnings}}', {
                  n: run.results.warnings?.length ?? 0,
                })}
              </p>
              <ul className="mt-2 max-h-48 list-disc overflow-y-auto pl-5 text-xs">
                {(run.results.warnings || []).map((w, i) => (
                  <li key={i}>{tm(w)}</li>
                ))}
              </ul>
            </Notice>
          )}

          <DialogFooter>
            {done
              ? !run.finishPending && (
                  <Button asChild>
                    <Link to={`/projects/${run.projectIdRef.current}`}>{t('Open project')}</Link>
                  </Button>
                )
              : !running && (
                  <>
                    <Button variant="outline" onClick={() => setOpen(false)}>
                      {t('Cancel')}
                    </Button>
                    <Button onClick={copy} disabled={!canCopy}>
                      {t('Copy')}
                    </Button>
                  </>
                )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
};
