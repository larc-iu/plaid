import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { EmptyState } from '@ui/components/shared/EmptyState.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@ui/components/ui/tabs';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { notifyInfo, notifySuccess } from '@ui/lib/notify.js';
import { t } from '@ui/lib/i18n.js';
import {
  anyTraining,
  controlServiceId,
  fieldLanguage,
  findTraining,
  modelTasks,
  readTrainedModelsStatus,
  taskModels,
} from '@/domain/trainedModels';
import { TASK_INTROS, TASK_LABELS, notRunningLine, trainingTime } from './labels.js';
import { FAILED, useModelServer } from './useModelServer.js';
import { UnitBlock } from './UnitBlock.jsx';
import { TrainingPage } from './TrainingPage.jsx';
import { ModelDocuments } from './ModelDocuments.jsx';
import { useFieldSwitches } from './useFieldSwitches.js';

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
 * The project's Models tab, for every member: Documents, then one section per
 * task, which shows one card per field a model may be trained for, with the
 * field's switch (a maintainer's to flip, the rest read whether it is on). A training's page opens from its row
 * (`?training=`), in place of the sections.
 *
 * Everything but the reports and the per-document facts comes from project
 * config, already loaded with the project. Train now, Go back, the reports and
 * the documents' facts come from the project's control service. A model
 * server runs that service on every IGT project it covers, so while it is not
 * running the tab shows that alone, in place of every view.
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
  const switches = useFieldSwitches({ project, projectId, client, onProjectUpdate });
  const [params] = useSearchParams();
  const runId = params.get('training');
  const views = useMemo(() => ['documents', ...tasks.map((g) => g.task)], [tasks]);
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
    // With the seconds where another training shares its minute, as its page.
    const date = trainingTime(entry, unit.history);
    const ok = await confirm({
      title: t('Make this the current model?'),
      description: date
        ? t(
            'The model trained on {date} becomes the current model, offered in place of the one in use.',
            { date },
          )
        : t('This model becomes the current model, offered in place of the one in use.'),
      confirmLabel: t('Make current'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await server.request({ action: 'use', unitId: unit.unitId, runId: entry.runId });
      notifySuccess(t('Current model changed'));
      await onProjectUpdate?.();
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  const header = <SectionHeader title={t('Models')} />;

  if (server.live !== true) {
    return (
      <div className={FORM_PAGE_WIDTH}>
        {header}
        {server.live === null ? (
          <Loading />
        ) : server.live === FAILED ? (
          <LoadError onRetry={server.retry}>{t('Failed to load the models')}</LoadError>
        ) : (
          <EmptyState
            project={project}
            title={notRunningLine()}
            hint={t('Ask an administrator or a maintainer of this project.')}
          />
        )}
      </div>
    );
  }

  if (runId) {
    const found = findTraining(tasks, runId);
    const backTask = found?.unit.task ?? views[0];
    return (
      <div className={FORM_PAGE_WIDTH}>
        {header}
        {/* One page per training: another training's page is a new one, with
            nothing of this one's open recipe or loaded report. */}
        <TrainingPage
          key={runId}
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
          canManage={canManage}
          enabled={found ? switches.isOn(found.unit.layerId) : false}
          busy={busy}
          onUse={found?.entry ? () => use(found.unit, found.entry) : undefined}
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
          {view === 'documents' ? (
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
                  enabled={switches.isOn(unit.layerId)}
                  onFlip={(on) => switches.flip(unit.layerId, on)}
                  fieldLanguage={fieldLanguage(project, unit.layerId)}
                  settingsHref={`/projects/${projectId}/annotation?language=${encodeURIComponent(unit.name ?? '')}`}
                  canManage={canManage}
                  busy={busy}
                  onTrain={train}
                  trainingHref={trainingHref}
                />
              ))}
              {!canManage && (
                <p className="text-sm text-muted-foreground" data-testid="maintainers-note">
                  {t('Project maintainers manage training.')}
                </p>
              )}
              {canManage && (
                <p className="text-sm text-muted-foreground" data-testid="switch-note">
                  {view === 'speech-to-text'
                    ? t('The switch takes effect at the next training.')
                    : t("A field's switch takes effect at the next training.")}
                </p>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
};

// What the service says of the model a task's fields are trained with: its
// name, what it does, its weights' licence, and the work to cite. The words
// are the service's.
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
    {model.licence && (
      <p className="mt-1 text-muted-foreground" data-testid="model-licence">
        {t('Licence: {licence}', { licence: model.licence })}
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
