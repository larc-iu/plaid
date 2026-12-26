import { useContext, useEffect, useLayoutEffect, useState } from 'react';
import { PenLine, Play, X } from 'lucide-react';
import { Badge } from '@ui/components/ui/badge';
import { Button } from '@ui/components/ui/button';
import { Label } from '@ui/components/ui/label';
import { Textarea } from '@ui/components/ui/textarea';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { canStartJob } from '@ui/domain/permissions.js';
import { JOB_POLL_MS, isJobActive, jobStateText } from '@ui/domain/jobs.js';
import { humanizeError, statusOf } from '@ui/lib/errors.js';
import { notifyError } from '@/utils/feedback';
import { cn } from '@ui/lib/utils';
import { APP_ROUTES } from '../../../appRoutes.js';
import {
  activeJobOf,
  instructionsLength,
  jobPath,
  jobSetupOf,
  readWorker,
  setupTextText,
  startJob,
} from '../jobs/jobText.js';
import {
  AppLink,
  FillsNames,
  InstructionsCount,
  JobActiveLine,
  NoWorkerLine,
} from '../jobs/jobLines.jsx';
import { msg, t } from '@ui/lib/i18n.js';

// The job card: an unattended job the assistant drafted with the user
// (plaid-agent's propose_job), on the reply that drafted it. The page starts
// the job, as the signed-in user and under the card's id, with the call the
// Start job dialog makes, then tells the assistant how the card ended
// (`onSettle`), which records it in the conversation. Only the brief can be
// changed here: the documents, what the job fills and whether it may edit the
// text are what the conversation settled, and the job is held to the last two
// (its `setup`, with the conversation's id). The card reaches the page through
// the client, which camel-cases the record's keys: `edits_text` is
// `editsText` here.

// Document names the card lists before "and N more".
const JOB_CARD_NAMES = 5;

// Core's refusals that end a start for good: what was asked cannot start as
// it is. Anything else (no answer, a server error) leaves the card to try again.
const REFUSED = new Set([400, 403, 404, 409]);

// Each label a message: the badge calls t().
const BADGES = {
  started: ['secondary', msg('Started')],
  discarded: ['outline', msg('Discarded')],
  failed: ['outline', msg('Not started')],
  replaced: ['outline', msg('Replaced')],
};

const Documents = ({ card, projectId }) => {
  const [open, setOpen] = useState(false);
  if (card.all) return <>{t('All documents ({n, number})', { n: card.count })}</>;
  const docs = card.documents || [];
  const shown = open ? docs : docs.slice(0, JOB_CARD_NAMES);
  // A settled card keeps only the first names (plaid-agent conversation.py),
  // so the rest is counted from `count`. Names the card holds open in place,
  // and a started card's others are on its job's page (RPF3-E, RP2-3).
  const more = (card.count ?? docs.length) - shown.length;
  const moreText = t('and {n, number} more', { n: more });
  let rest = null;
  if (more > 0 && docs.length > shown.length) {
    rest = (
      <button type="button" className="underline" onClick={() => setOpen(true)}>
        {moreText}
      </button>
    );
  } else if (more > 0 && card.status === 'started' && card.jobId) {
    rest = (
      <AppLink className="underline" to={jobPath(projectId, card.jobId)}>
        {moreText}
      </AppLink>
    );
  } else if (more > 0) {
    rest = moreText;
  }
  return (
    <>
      {shown.map((d, i) => (
        <span key={d.id}>
          {i > 0 && ', '}
          <AppLink className="underline" to={APP_ROUTES.document(projectId, d.id)}>
            <bdi>{d.name || d.id}</bdi>
          </AppLink>
        </span>
      ))}
      {rest && <> {rest}</>}
    </>
  );
};

// The one row that lets a job rewrite the text: a caution, in the tone and
// with the icon a plan card gives a change that rewrites the text (never red,
// which means broken), and what it allows (RP-6).
const TextRow = ({ edits }) =>
  edits ? (
    <>
      <span
        className="inline-flex items-center gap-1.5 font-medium text-warning-foreground"
        data-testid="job-card-text-edits"
      >
        <PenLine className="h-3.5 w-3.5 shrink-0" />
        {setupTextText(true)}
      </span>
      <p className="text-xs text-warning-foreground">
        {t('This job may retype, split, merge or delete words and sentences.')}
      </p>
    </>
  ) : (
    setupTextText(false)
  );

export const JobCard = ({
  card,
  projectId,
  client,
  conversationId = null,
  readOnly = false,
  busy = false,
  onSettle,
  onGrow = null,
}) => {
  const user = useContext(AuthContext)?.user ?? null;
  const undecided = card.status == null;
  const [project, setProject] = useState(null);
  const [worker, setWorker] = useState(null);
  const [brief, setBrief] = useState(card.brief || '');
  const [starting, setStarting] = useState(false);
  // The started job's state in the job page's words where "Started" would not
  // be true: "Waiting" while it waits in the queue (REV-RPF-P-7), and its end
  // ("Stopped") when it ended before it ever started (REV-RPF2-7). Null once
  // it started.
  const [notStarted, setNotStarted] = useState(null);
  const jobId = card.status === 'started' ? card.jobId : null;

  useEffect(() => {
    if (!undecided || readOnly) return undefined;
    let live = true;
    let read = false;
    // Without the project the card cannot offer Start: one that could not be
    // read is read again when the window comes back into focus.
    const readProject = () => {
      if (read) return;
      client.projects
        .get(projectId)
        .then((p) => {
          read = true;
          if (live) setProject(p);
        })
        .catch(() => {});
    };
    readProject();
    readWorker(client)
      .then((w) => live && setWorker(w))
      .catch(() => {});
    window.addEventListener('focus', readProject);
    return () => {
      live = false;
      window.removeEventListener('focus', readProject);
    };
  }, [client, projectId, undecided, readOnly]);

  useEffect(() => {
    if (!jobId || readOnly) return undefined;
    let live = true;
    let timer = null;
    // One read is ever waiting, also after a look on focus.
    const lookAgain = () => {
      clearTimeout(timer);
      timer = setTimeout(look, JOB_POLL_MS);
    };
    const look = () =>
      client.jobs
        .get(jobId)
        .then((j) => {
          if (!live) return;
          // Its state as the job page says it, in every state, and
          // "Undone" once undone (RPF3-D3, RP2-1 finding 9).
          setNotStarted(j ? (j.undone ? t('Undone') : (jobStateText(j.state) ?? null)) : null);
          if (isJobActive(j)) lookAgain();
        })
        .catch((err) => {
          if (!live) return;
          // Gone, or no longer this person's to read. Any other failure keeps
          // the state shown and is read again.
          if ([403, 404].includes(statusOf(err))) setNotStarted(null);
          else lookAgain();
        });
    look();
    // Read again when the window comes back into focus: a job undone on its
    // own page then reads "Undone" here (REV-RPF3 note on D3).
    const onFocus = () => look();
    window.addEventListener('focus', onFocus);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [client, jobId, readOnly]);

  const briefMax = worker?.instructionsMaxChars ?? null;
  const briefOver = briefMax !== null && instructionsLength(brief) > briefMax;
  const mayStart = canStartJob(project, user);
  const badge = notStarted
    ? ['secondary', notStarted]
    : BADGES[card.status] && [BADGES[card.status][0], t(BADGES[card.status][1])];
  const setup = jobSetupOf(card, conversationId);

  // The box for the instructions, Start job and the line on the worker are
  // drawn once these are read.
  useLayoutEffect(() => {
    if (project || worker) onGrow?.();
  }, [project, worker, onGrow]);

  // Every press makes the job under the card's own id. A press after a reload,
  // or after a start whose answer or record was lost, is refused for that very
  // job (`id-taken`, or `job-active` naming it while it runs): it started.
  const start = async () => {
    setStarting(true);
    const started = () => onSettle({ outcome: 'started', brief: brief.trim() });
    try {
      await startJob(
        client,
        projectId,
        { current: card.id },
        {
          documents: card.all ? null : (card.documents || []).map((d) => d.id),
          instructions: brief,
          setup,
        },
      );
      await started();
    } catch (err) {
      const active = activeJobOf(err);
      if (active === card.id) {
        await started();
      } else if (active || REFUSED.has(statusOf(err))) {
        await onSettle({
          outcome: 'failed',
          reason: active
            ? 'This project already has a job.' // i18n-ignore: told to the assistant service and its model, and shown as it comes back
            : err.responseData?.error || humanizeError(err),
          activeJob: active,
        });
      } else {
        notifyError(err, t('Failed to start the job'));
      }
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      data-testid="job-card"
      className={cn(
        'flex flex-col gap-2 rounded-lg border px-3 py-2 text-sm',
        undecided && 'border-primary/40 bg-primary/5',
        card.status === 'started' && 'border-success/40 bg-success/5',
        (card.status === 'discarded' || card.status === 'replaced') && 'opacity-60',
      )}
    >
      <div className="flex items-start gap-2">
        {/* A proposal until its job started (RP-1). */}
        <span className="font-medium" data-testid="job-card-heading">
          {card.status === 'started' ? t('Job') : t('Proposed job')}
        </span>
        {badge && (
          <Badge variant={badge[0]} className="ml-auto shrink-0" data-testid="job-card-state">
            {badge[1]}
          </Badge>
        )}
        {undecided && readOnly && (
          <Badge variant="outline" className="ml-auto shrink-0">
            {t('Waiting to start')}
          </Badge>
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">{t('Documents')}</dt>
        <dd className="min-w-0">
          <Documents card={card} projectId={projectId} />
        </dd>
        {setup && (
          <>
            <dt className="text-muted-foreground">{t('Fills')}</dt>
            <dd className="min-w-0">
              <FillsNames fills={setup.fills} none={t('Nothing')} />
              {setup.onlynew === true && <p>{t('Fills only the words this job adds.')}</p>}
            </dd>
            <dt className="text-muted-foreground">{t('Text')}</dt>
            <dd>
              <TextRow edits={setup.text} />
            </dd>
          </>
        )}
      </dl>
      {undecided && !readOnly && mayStart ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`job-brief-${card.id}`}>{t('Instructions')}</Label>
          <Textarea
            id={`job-brief-${card.id}`}
            compose
            rows={4}
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            aria-invalid={briefOver ? true : undefined}
          />
          <InstructionsCount text={brief} max={briefMax} />
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t('Instructions')}</span>
          <p dir="auto" className="whitespace-pre-wrap" data-testid="job-card-brief">
            {card.status === 'started' ? card.sentBrief : card.brief}
          </p>
        </div>
      )}
      {card.status === 'started' && card.jobId && (
        <AppLink className="underline" to={jobPath(projectId, card.jobId)}>
          {t('Open job')}
        </AppLink>
      )}
      {card.status === 'failed' &&
        (card.activeJob ? (
          <JobActiveLine projectId={projectId} jobId={card.activeJob} client={client} />
        ) : (
          <p role="alert" className="text-destructive">
            {card.reason || t('The job did not start.')}
          </p>
        ))}
      {undecided && !readOnly && (
        <>
          {mayStart && <NoWorkerLine worker={worker} />}
          <div className="flex flex-wrap items-center gap-2">
            {mayStart ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={start}
                disabled={busy || starting || briefOver || !brief.trim()}
              >
                <Play className="h-4 w-4" /> {starting ? t('Starting…') : t('Start job')}
              </Button>
            ) : (
              project && (
                <span className="text-muted-foreground">
                  {t('Starting a job needs write access.')}
                </span>
              )
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onSettle({ outcome: 'discarded' })}
              disabled={busy || starting}
            >
              <X className="h-4 w-4" /> {t('Discard')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
};
