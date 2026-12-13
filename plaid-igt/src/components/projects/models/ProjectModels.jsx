import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { Switch } from '@ui/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@ui/components/ui/tabs';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { dateTime } from '@ui/lib/formatTime.js';
import { notifyError, notifyInfo, notifySuccess } from '@ui/lib/notify.js';
import { humanizeError } from '@ui/lib/errors.js';
import { t } from '@ui/lib/i18n.js';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import {
  TRAINED_MODELS_KEY,
  anyTraining,
  controlServiceId,
  findTraining,
  modelTasks,
  readTrainedModelsStatus,
  taskModels,
  trainingEnabled,
  trainingSwitchValue,
} from '@/domain/trainedModels';
import { TASK_INTROS, TASK_LABELS, notRunningLine } from './labels.js';
import { useModelServer } from './useModelServer.js';
import { UnitBlock } from './UnitBlock.jsx';
import { TrainingPage } from './TrainingPage.jsx';
import { ModelDocuments } from './ModelDocuments.jsx';

// The project is read again this often while something trains, or for a
// while after Train now (a pass reads the documents before any unit shows
// training). The project page has no live channel for config, so this is how
// the status's changes reach the page.
export const POLL_MS = 10000;
const WATCH_MS = 10 * 60 * 1000;

// An entry of the page's side list: the shared tab trigger, drawn as a row
// with a filled ground when chosen instead of an underline, so the list does
// not read as a second copy of the project's tab bar above it.
const SIDE_ENTRY =
  'justify-start whitespace-normal rounded-md border-b-0 py-1.5 text-start data-[state=active]:bg-muted';

/**
 * The project's Models tab, for every member: the switch for training (a
 * maintainer's to flip, the rest read it), then one tab per task the trainer
 * reports on and a Documents tab. A task's tab shows one block per unit. A
 * training's page opens from its row (`?training=`), in place of the tabs.
 *
 * Everything but the reports and the per-document facts comes from project
 * config, already loaded with the project. Train now, Go back, the reports and
 * the documents' facts come from the project's control service.
 */
export const ProjectModels = ({
  project,
  projectId,
  client,
  documents,
  canManage,
  onProjectUpdate,
}) => {
  const confirm = useConfirm();
  const tasks = useMemo(() => modelTasks(project), [project]);
  const status = readTrainedModelsStatus(project?.config);
  const [params] = useSearchParams();
  const runId = params.get('training');
  const views = useMemo(() => ['general', 'documents', ...tasks.map((g) => g.task)], [tasks]);
  const [view, setView, viewHref] = useTabParam(views, views[0], {
    param: 'models',
    clears: ['training'],
  });
  const at = `/projects/${projectId}`;
  const withParams = (edit) => {
    const next = new URLSearchParams(params);
    edit(next);
    const q = next.toString();
    return q ? `${at}?${q}` : at;
  };
  const trainingHref = (id) => withParams((p) => p.set('training', id));

  // Polling: while a unit trains, and for a while after Train now until one
  // has trained and stopped.
  const training = anyTraining(tasks);
  const [watch, setWatch] = useState(null);
  const sawTraining = useRef(false);
  useEffect(() => {
    if (!watch) return;
    if (training) sawTraining.current = true;
    else if (sawTraining.current) setWatch(null);
  }, [watch, training]);
  const [tick, setTick] = useState(0);
  const update = useRef(onProjectUpdate);
  update.current = onProjectUpdate;
  const polling = training || !!watch;
  useEffect(() => {
    if (!polling) return undefined;
    const timer = setInterval(() => {
      // Nobody is looking: a training can run for hours.
      if (document.hidden) return;
      update.current?.();
      setTick((n) => n + 1);
      setWatch((w) => (w && Date.now() - w.at > WATCH_MS ? null : w));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [polling]);

  const server = useModelServer(client, projectId, controlServiceId(status), tick);
  const [busy, setBusy] = useState(false);

  // A refusal is the service's own sentence, shown as it stands.
  const refused = (err) =>
    notifyInfo(
      err?.notLive ? notRunningLine() : err?.message || t('Failed to reach the model server.'),
    );

  const train = async () => {
    setBusy(true);
    try {
      await server.request({ action: 'train' });
      notifySuccess(t('Training started'));
      sawTraining.current = false;
      setWatch({ at: Date.now() });
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  const use = async (unit, entry) => {
    const date = dateTime(entry.finishedAt ?? entry.startedAt);
    const ok = await confirm({
      title: t('Use this model?'),
      description: date
        ? t('The model trained on {date} goes into use.', { date })
        : t('This model goes into use.'),
      confirmLabel: t('Use this model'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await server.request({ action: 'use', unitId: unit.unitId, runId: entry.runId });
      notifySuccess(t('Model in use'));
      await onProjectUpdate?.();
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  const header = <SectionHeader title={t('Models')} />;

  if (runId) {
    const found = findTraining(tasks, runId);
    const backTask = found?.unit.task ?? views[0];
    return (
      <div className={FORM_PAGE_WIDTH}>
        {header}
        <TrainingPage
          runId={runId}
          found={found}
          server={server}
          projectId={projectId}
          documents={documents}
          backHref={withParams((p) => {
            p.delete('training');
            if (backTask === views[0]) p.delete('models');
            else p.set('models', backTask);
          })}
          backLabel={TASK_LABELS[backTask] ? t(TASK_LABELS[backTask]) : t('Documents')}
        />
      </div>
    );
  }

  return (
    <div className={FORM_PAGE_WIDTH}>
      {header}
      <Tabs
        value={view}
        onValueChange={setView}
        orientation="vertical"
        className="flex flex-col items-start gap-6 sm:flex-row"
      >
        <TabsList
          className="w-48 flex-col items-stretch gap-0.5 overflow-visible border-b-0"
          aria-label={t('Models')}
        >
          <TabsTrigger value="general" to={viewHref(at, 'general')} className={SIDE_ENTRY}>
            {t('General')}
          </TabsTrigger>
          <TabsTrigger value="documents" to={viewHref(at, 'documents')} className={SIDE_ENTRY}>
            {t('Documents')}
          </TabsTrigger>
          {tasks.length > 0 && (
            <div role="presentation" className="px-3 pb-1 pt-4 text-xs text-muted-foreground">
              {t('Models')}
            </div>
          )}
          {tasks.map((g) => (
            <TabsTrigger
              key={g.task}
              value={g.task}
              to={viewHref(at, g.task)}
              className={SIDE_ENTRY}
            >
              {t(TASK_LABELS[g.task])}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={view} className="mt-0 min-w-0 flex-1 self-stretch" data-view={view}>
          {view === 'general' ? (
            <TrainingSwitch
              project={project}
              projectId={projectId}
              client={client}
              canManage={canManage}
              onProjectUpdate={onProjectUpdate}
            />
          ) : view === 'documents' ? (
            <ModelDocuments
              project={project}
              projectId={projectId}
              client={client}
              documents={documents}
              status={status}
              units={tasks.flatMap((g) => g.units)}
              canManage={canManage}
              server={server}
              onProjectUpdate={onProjectUpdate}
            />
          ) : (
            <div className="flex flex-col gap-3">
              {TASK_INTROS[view] && (
                <p className="text-sm text-muted-foreground" data-testid="task-intro">
                  {t(TASK_INTROS[view])}
                </p>
              )}
              {taskModels(tasks.find((g) => g.task === view)?.units || []).map((m) => (
                <ModelAbout key={m.name} model={m} />
              ))}
              {(tasks.find((g) => g.task === view)?.units || []).map((unit) => (
                <UnitBlock
                  key={unit.unitId}
                  unit={unit}
                  scope={`${projectId}:${unit.unitId}`}
                  enabled={trainingEnabled(project?.config)}
                  canManage={canManage}
                  server={server}
                  busy={busy}
                  onTrain={train}
                  onUse={use}
                  trainingHref={trainingHref}
                />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
};

// What the service says of the model a task's fields are trained with: its
// name, what it does, and the work to cite. The words are the service's.
const ModelAbout = ({ model }) => (
  <section className="rounded-md border bg-card px-4 py-3 text-sm" data-testid="model-about">
    <div className="text-xs text-muted-foreground">{t('Model')}</div>
    <h3 className={TYPE.card} dir="auto">
      {model.name}
    </h3>
    {model.description && (
      <p className="mt-1" dir="auto">
        {model.description}
      </p>
    )}
    {model.citation && (
      <p className="mt-1 text-muted-foreground" dir="auto">
        {model.citation}{' '}
        {model.url && (
          <a href={model.url} target="_blank" rel="noreferrer" className="underline">
            {t('Paper')}
          </a>
        )}
      </p>
    )}
    {!model.citation && model.url && (
      <p className="mt-1">
        <a href={model.url} target="_blank" rel="noreferrer" className="underline">
          {model.url}
        </a>
      </p>
    )}
  </section>
);

const TrainingSwitch = ({ project, projectId, client, canManage, onProjectUpdate }) => {
  const stored = trainingEnabled(project?.config);
  // The position last flipped to, until the project is read again with it.
  const [shown, setShown] = useState(null);
  const clicks = useRef(0);
  const tail = useRef(Promise.resolve());
  const on = shown ?? stored;

  if (!canManage) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="training-state">
        {on ? t('Models are trained on this project.') : t('Model training is off.')}
      </p>
    );
  }

  // Flips go out one at a time, and only the last of a quick run is sent.
  const flip = (next) => {
    setShown(next);
    const mark = ++clicks.current;
    tail.current = tail.current.then(async () => {
      if (clicks.current !== mark) return;
      try {
        await client.projects.setConfig(
          projectId,
          IGT_NAMESPACE,
          TRAINED_MODELS_KEY,
          trainingSwitchValue(next),
        );
        await onProjectUpdate?.();
      } catch (err) {
        console.error('Failed to switch model training:', err);
        notifyError(humanizeError(err, t('Failed to switch model training.')));
      }
      if (clicks.current === mark) setShown(null);
    });
  };

  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 rounded-md border bg-card px-4 py-3 text-sm">
      <span className="min-w-0">
        <span className="font-medium">{t('Train models on this project')}</span>
        <span className="block text-xs text-muted-foreground">
          {t('Takes effect at the next training.')}
        </span>
      </span>
      <Switch checked={on} onCheckedChange={flip} />
    </label>
  );
};
