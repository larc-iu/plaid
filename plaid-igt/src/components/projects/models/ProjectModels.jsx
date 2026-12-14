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
import { listOf, t } from '@ui/lib/i18n.js';
import {
  controlServiceId,
  fieldLanguage,
  findTraining,
  modelTasks,
  readTrainedModelsStatus,
  taskModels,
  untrainedMorphemeFields,
} from '@/domain/trainedModels';
import { TASK_INTROS, TASK_LABELS, afterName, notRunningLine, trainingTime } from './labels.js';
import { FAILED, useModelServer } from './useModelServer.js';
import { UnitBlock } from './UnitBlock.jsx';
import { TrainingPage } from './TrainingPage.jsx';
import { ModelDocuments } from './ModelDocuments.jsx';
import { useFieldSwitches } from './useFieldSwitches.js';
import { useTrainings } from './useTrainings.js';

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
  isAdmin = false,
  onProjectUpdate,
}) => {
  const confirm = useConfirm();
  // Morpheme fields with no model, said on Word analysis, which shows even
  // when no field has one.
  const untrained = useMemo(() => untrainedMorphemeFields(project), [project]);
  const tasks = useMemo(() => {
    const found = modelTasks(project);
    return untrained.length && !found.some((g) => g.task === 'gloss')
      ? [...found, { task: 'gloss', units: [] }]
      : found;
  }, [project, untrained]);
  const status = readTrainedModelsStatus(project?.config);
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

  const server = useModelServer(client, projectId, controlServiceId(status));
  const trainings = useTrainings(server, onProjectUpdate);
  const [busy, setBusy] = useState(false);

  // A training's page the project as read does not know, nor the trainings
  // waiting or under way, as a notice's link opens after a pass this page did
  // not see: the project is read once more before the page says what it can.
  const update = useRef(onProjectUpdate);
  update.current = onProjectUpdate;
  const [lookedFor, setLookedFor] = useState(null);
  const unknownRun =
    !!runId &&
    server.live === true &&
    trainings.loaded &&
    !findTraining(tasks, runId) &&
    !trainings.list.some((e) => e.runId === runId);
  useEffect(() => {
    if (!unknownRun || lookedFor === runId) return;
    Promise.resolve(update.current?.())
      .catch(() => {})
      .finally(() => setLookedFor(runId));
  }, [unknownRun, runId, lookedFor]);

  // A field switched on asks for its training at once: it starts when nothing
  // else trains, else waits its turn. A refusal (too few checked sentences)
  // says nothing: the card gives the count after the next pass.
  const switchedOn = async (layerId) => {
    try {
      await server.request({ action: 'train', unitId: layerId });
    } catch {
      // As above.
    }
    trainings.refresh();
  };
  const switches = useFieldSwitches({ project, projectId, client, onProjectUpdate, switchedOn });

  // A refusal is the service's own sentence, shown as it stands. A server
  // found gone needs no toast: the page says so in place of everything.
  const refused = (err) => {
    if (!err?.notLive) notifyInfo(err?.message || t('Failed to reach the model server.'));
  };

  // Train now on one field's card trains that field alone.
  const train = async (unitId) => {
    setBusy(true);
    try {
      const answer = await server.request({ action: 'train', unitId });
      // A field that started training since the last look is not asked for again.
      if (answer?.training) notifyInfo(t('This field is training.'));
      else if (answer?.waiting) notifyInfo(t('Training will start after the training under way.'));
      else notifySuccess(t('Training started'));
      trainings.refresh();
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
            hint={
              isAdmin
                ? t('Start it as the manual says.')
                : canManage
                  ? t('Ask an administrator to start it.')
                  : t('Ask an administrator or a maintainer of this project.')
            }
          />
        )}
      </div>
    );
  }

  if (runId) {
    const found = findTraining(tasks, runId);
    // A run the status does not list may be waiting or under way: asked
    // first, then the project read once more.
    if (!found && (!trainings.loaded || (unknownRun && lookedFor !== runId)))
      return (
        <div className={FORM_PAGE_WIDTH}>
          {header}
          <Loading />
        </div>
      );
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
          live={found ? null : (trainings.list.find((e) => e.runId === runId) ?? null)}
          liveAfter={afterName(
            trainings.list.find((e) => e.runId === runId),
            trainings,
            tasks.flatMap((g) => g.units),
          )}
          liveUnit={
            found
              ? null
              : (tasks
                  .flatMap((g) => g.units)
                  .find(
                    (u) => u.unitId === trainings.list.find((e) => e.runId === runId)?.unitId,
                  ) ?? null)
          }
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
                  live={trainings.byUnit.get(unit.unitId) ?? null}
                  liveAfter={afterName(
                    trainings.byUnit.get(unit.unitId),
                    trainings,
                    tasks.flatMap((g) => g.units),
                  )}
                  otherProject={trainings.otherProject}
                  onFlip={(on) => switches.flip(unit.layerId, on)}
                  fieldLanguage={fieldLanguage(project, unit.layerId)}
                  settingsHref={`/projects/${projectId}/annotation?language=${encodeURIComponent(unit.name ?? '')}`}
                  canManage={canManage}
                  busy={busy}
                  onTrain={() => train(unit.unitId)}
                  trainingHref={trainingHref}
                />
              ))}
              {view === 'gloss' && untrained.length > 0 && (
                <p className="text-sm text-muted-foreground" data-testid="untrained-fields">
                  {t(
                    'No model is trained for {fields}. A model is trained only for a morpheme field whose Lexicon field holds glosses, under Settings → Annotation.',
                    { fields: listOf(untrained) },
                  )}
                </p>
              )}
              {!canManage && (
                <p className="text-sm text-muted-foreground" data-testid="maintainers-note">
                  {t('Project maintainers manage training.')}
                </p>
              )}
              {canManage && (
                <p className="text-sm text-muted-foreground" data-testid="switch-note">
                  {view === 'speech-to-text'
                    ? t('Switching it on starts its training, after any training under way.')
                    : t('Switching a field on starts its training, after any training under way.')}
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
