import { useContext, useEffect, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { jobStateText, workerSeen } from '@ui/domain/jobs.js';
import { t, tx } from '@ui/lib/i18n.js';
import { instructionsLength, jobPath } from './jobText.js';

// The lines Start job says wherever a job is started: the Start job dialog and
// the assistant's job card.

// A link into the app, also where no router is (a conversation's HTML export
// draws the job card outside the app), as the hash route it is.
export const AppLink = ({ to, ...rest }) =>
  useInRouterContext() ? <Link to={to} {...rest} /> : <a href={`#${to}`} {...rest} />;

// `jobs.worker()`'s answer with whether a worker asked for work lately
// (`seen`), judged as it is read: the answer ages while the dialog or card
// stays open, and the worker goes on asking.
export const readWorker = async (client) => {
  const worker = await client.jobs.worker();
  return worker && { ...worker, seen: workerSeen(worker) };
};

// Said when no worker asked for work lately (`worker` is `readWorker`'s
// answer, null while it is read).
export const NoWorkerLine = ({ worker }) =>
  worker && !worker.seen ? (
    <p className="text-sm text-muted-foreground">
      {t('No job worker is running. The job waits until one starts.')}
    </p>
  ) : null;

// Said when core refused a start for the project's job already under way:
// whose it is and its state, read from the job where a `client` is given
// (RP2-3: a person could not tell whose job was in the way).
export const JobActiveLine = ({ projectId, jobId, onOpen, client = null }) => {
  const user = useContext(AuthContext)?.user ?? null;
  const [job, setJob] = useState(null);
  useEffect(() => {
    if (!client || !jobId) return undefined;
    let live = true;
    Promise.resolve()
      .then(() => client.jobs.get(jobId))
      .then((j) => live && setJob(j))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [client, jobId]);
  const who = job && (user?.id && job.startedBy === user.id ? t('you') : job.startedByName);
  // The state in the job page's own words, in brackets, so its ellipsis
  // ("Stopping…") is never followed by the sentence's full stop.
  const state = job && jobStateText(job.state);
  const a = (c) => (
    <AppLink className="underline" to={jobPath(projectId, jobId)} onClick={onOpen}>
      {c}
    </AppLink>
  );
  return (
    <p role="alert" className="text-sm text-destructive">
      {state && who
        ? tx('This project already has a job ({state}), initiated by {who}. <a>Open it</a>', {
            state,
            who,
            a,
          })
        : state
          ? tx('This project already has a job ({state}). <a>Open it</a>', { state, a })
          : who
            ? tx('This project already has a job, initiated by {who}. <a>Open it</a>', { who, a })
            : tx('This project already has a job. <a>Open it</a>', { a })}
    </p>
  );
};

// The targets a setup names, each by the name the card showed and isolated
// from its neighbours' direction, or `none` when it names none. Each whose id
// is among `gone` (the job's plan found it gone) is marked so.
export const FillsNames = ({ fills, none, gone = [] }) =>
  fills?.length
    ? fills.map((f, i) => (
        <span key={`${f.id}:${i}`}>
          {i > 0 && ', '}
          {gone.includes(f.id) ? (
            tx('<bdi>{name}</bdi> (deleted)', {
              name: f.name || f.id,
              bdi: (c) => <bdi>{c}</bdi>,
            })
          ) : (
            <bdi>{f.name || f.id}</bdi>
          )}
        </span>
      ))
    : none;

// The instructions' count against core's cap, once the cap is read.
export const InstructionsCount = ({ text, max }) =>
  max === null || max === undefined ? null : (
    <p
      data-testid="job-instructions-count"
      className={`text-right text-xs ${instructionsLength(text) > max ? 'text-destructive' : 'text-muted-foreground'}`}
    >
      {instructionsLength(text).toLocaleString()} / {max.toLocaleString()}
    </p>
  );
