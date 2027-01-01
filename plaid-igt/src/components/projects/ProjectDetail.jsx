import { useEffect, useMemo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { NewDocument } from './NewDocument';
import { ProjectSearch } from './search/ProjectSearch.jsx';
import { ProjectSettingsPanel } from './ProjectSettingsPanel';
import { Suspended } from '@ui/components/shared/Suspended';
import { ProjectTabPage } from '@ui/components/shared/ProjectTabPage.jsx';
import { ProjectTabStrip } from '@ui/components/shared/ProjectTabStrip.jsx';
import { ProjectDocumentsList } from '@ui/components/shared/ProjectDocumentsList.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { lazyNamed } from '@ui/lib/lazyNamed';
import {
  readIgnoredTokens,
  readInitialized,
  readImportState,
  wordValueSpec,
} from '@/domain/igtConfig';
import { listedDocumentFields } from '@/domain/documentFields.js';
import { fieldProgress, listedFields } from '@/domain/fieldProgress.js';
import { scopedFieldLabel } from '@/domain/scopedFieldLabel.js';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import { isReviewed } from '@larc-iu/plaid-client';
import { canEditProject, canManageProject, canStartJob } from '@ui/domain/permissions.js';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { contentTabsFor, isMaintainerTab, TAB_ALIASES, TAB_PARAMS } from '@/domain/projectTabs';
import { heldOutDocumentIds, readTrainedModelsStatus } from '@/domain/trainedModels';
import { HeldOutMark } from './models/HeldOutMark.jsx';
import { useModelsTab } from './models/useModelServer.js';
import { notifyNotAMaintainer } from '@ui/hooks/useManagedProject.js';
import { useComposeProject } from '@/hooks/useCompose';
import { useAssistantAvailable } from '@ui/components/assistant/useAssistantAvailable.js';
import { IGT_ASSISTANT } from './assistant/adapter.js';
import { UnfinishedImport } from './UnfinishedImport.jsx';
import { StartWithoutAssistant } from './jobs/StartJobDialog.jsx';
import { AssistantButton } from './assistant/AssistantButton.jsx';
import { APP_ROUTES } from '@/appRoutes';
import { t, msg, tc } from '@ui/lib/i18n.js';

// The tabs a visit rarely opens ride in their own chunks: Bulk Edit,
// Validation, Activity, the Assistant (and its markdown), and Export (and the
// format writers). Documents, Search, and Settings load with the page.
const ProjectBulkEdit = lazyNamed(() => import('./bulk/ProjectBulkEdit.jsx'), 'ProjectBulkEdit');
const ProjectValidation = lazyNamed(
  () => import('./validate/ProjectValidation.jsx'),
  'ProjectValidation',
);
const ProjectAssistant = lazyNamed(
  () => import('./assistant/ProjectAssistant.jsx'),
  'ProjectAssistant',
);
const ProjectActivity = lazyNamed(() => import('./ProjectActivity.jsx'), 'ProjectActivity');
const GuidelinesTab = lazyNamed(
  () => import('@ui/components/guidelines/GuidelinesTab.jsx'),
  'GuidelinesTab',
);
const FilesTab = lazyNamed(() => import('@ui/components/files/FilesTab.jsx'), 'FilesTab');
const ProjectNotes = lazyNamed(() => import('./notes/ProjectNotes.jsx'), 'ProjectNotes');
const ProjectExport = lazyNamed(() => import('./ProjectExport.jsx'), 'ProjectExport');
const ProjectJobs = lazyNamed(() => import('./jobs/ProjectJobs.jsx'), 'ProjectJobs');
const JobPage = lazyNamed(() => import('./jobs/JobPage.jsx'), 'JobPage');
const ProjectModels = lazyNamed(() => import('./models/ProjectModels.jsx'), 'ProjectModels');

// Why a document's recording is not deleted on the Files tab.
const recordingReason = ({ name, document }) =>
  t("{name} is the recording of {document}. Delete it on the document's Media tab.", {
    name,
    document,
  });

// What the numbers of a field's column count, by the field's scope.
const PROGRESS_TITLES = {
  Word: msg(
    'Words with a value, out of all words. A value a machine made counts once it is confirmed.',
  ),
  Morpheme: msg(
    'Morphemes with a value, out of all morphemes. A value a machine made counts once it is confirmed.',
  ),
  Sentence: msg(
    'Sentences with a value, out of all sentences. A value a machine made counts once it is confirmed.',
  ),
};

// The settings sections live behind these path suffixes; keeping them in the
// URL means deep links and the back button still land on the right section.
// Title-bar labels for them, as ProjectSettingsPanel names them.
const SECTION_TITLES = {
  general: msg('General'),
  'text-and-vocab': msg('Text and vocab'),
  annotation: msg('Annotation'),
  access: msg('Access'),
  services: msg('Services'),
};

// The project screen: plaid-ui's project page (ProjectTabPage), which reads the
// project and its documents once for every tab here, under the shared tab
// strip. The content tabs (the document list, a Search tab, and for
// maintainers Bulk Edit, Validation and Activity) ride in `?tab=`. Export and
// Settings are path-backed: Settings renders project administration in the
// shared settings layout (ProjectSettingsPanel), one section per path suffix,
// and a preset's editor is a page of its own at /projects/:id/export/:presetId.
export const ProjectDetail = () => {
  const { projectId } = useParams();
  const { section, onExport, onJob } = usePlace(projectId);
  // "<Section> · <Project> · Plaid IGT" on a settings section, else
  // "<Project> · Plaid IGT".
  return (
    <ProjectTabPage
      title={
        onExport
          ? tc('noun', 'Export')
          : onJob
            ? t('Job')
            : section
              ? t(SECTION_TITLES[section])
              : null
      }
      tabs={ProjectTabs}
      withDocuments
    >
      {(page) => <ProjectBody {...page} />}
    </ProjectTabPage>
  );
};

// Where on the project screen the path is: a settings section, Export, a
// job's page (under the Jobs tab), or none of them (a content tab, in
// `?tab=`). A section may carry a sub-path, as /export/:presetId opens one
// preset's editor in place.
const usePlace = (projectId) => {
  const { pathname } = useLocation();
  const section =
    Object.keys(SECTION_TITLES).find((s) => pathname.startsWith(`/projects/${projectId}/${s}`)) ??
    null;
  return {
    section,
    onExport: pathname.startsWith(`/projects/${projectId}/export`),
    onJob: pathname.startsWith(`/projects/${projectId}/jobs/`),
  };
};

// The open tab, for the strip and the body alike.
const useProjectTab = (projectId, project) => {
  const { user, client } = useAuth();
  const { section, onExport, onJob } = usePlace(projectId);
  const canManage = canManageProject(project, user);
  // Models, where a model server wrote its status or runs on the project.
  // Null until discovery answers, and the tab counts as there meanwhile, so a
  // link to it is not corrected before the answer.
  const hasModels = useModelsTab(
    client,
    projectId,
    project ? readTrainedModelsStatus(project.config) !== null : null,
  );
  // `ready` while the project is still loading would correct a good link:
  // `canManage` answers false until it lands, so the list can still grow.
  const contentTabs = useMemo(
    () => contentTabsFor(canManage, hasModels !== false),
    [canManage, hasModels],
  );
  const [contentTab, , tabHref] = useTabParam(contentTabs, 'documents', {
    aliases: TAB_ALIASES,
    ready: !!project && hasModels !== null,
    clears: TAB_PARAMS,
  });
  const active = onExport
    ? 'export'
    : onJob
      ? 'jobs'
      : section && canManage
        ? 'settings'
        : contentTab;
  return { active, section, tabHref, canManage, hasModels };
};

// This app's project tabs, as data for the shared strip.
const ProjectTabs = ({ projectId, project, onApplied }) => {
  const { client } = useAuth();
  const { active, tabHref, canManage, hasModels } = useProjectTab(projectId, project);
  // A job's page tells the assistant panel about the job itself (JobPage), and
  // the grammar notes hear from it of a plan applied (ProjectNotes).
  const { onJob } = usePlace(projectId);
  const assistantAvailable = useAssistantAvailable(client, projectId, IGT_ASSISTANT.app);
  const at = `/projects/${projectId}`;
  const tabs = [
    { value: 'documents', label: t('Documents'), to: tabHref(at, 'documents') },
    { value: 'search', label: tc('noun', 'Search'), to: tabHref(at, 'search') },
    // Offered only when an assistant is online. The tab itself still renders
    // when it is the active one, so a link to a past conversation opens
    // whether or not one is running: this hides the invitation, not the
    // conversations.
    {
      value: 'assistant',
      label: t('Assistant'),
      to: tabHref(at, 'assistant'),
      show: assistantAvailable,
      alsoWhenActive: true,
    },
    // The occasional work waits under More, so the row keeps to what is
    // opened every day.
    { value: 'guidelines', label: t('Guidelines'), to: tabHref(at, 'guidelines'), more: true },
    { value: 'files', label: t('Files'), to: tabHref(at, 'files'), more: true },
    { value: 'notes', label: t('Grammar notes'), to: tabHref(at, 'notes'), more: true },
    { value: 'jobs', label: t('Jobs'), to: tabHref(at, 'jobs'), more: true },
    {
      value: 'bulk',
      label: t('Bulk Edit'),
      to: tabHref(at, 'bulk'),
      show: canManage,
      more: true,
    },
    {
      value: 'validate',
      label: t('Validation'),
      to: tabHref(at, 'validate'),
      show: canManage,
      more: true,
    },
    {
      value: 'activity',
      label: t('Activity'),
      to: tabHref(at, 'activity'),
      show: canManage,
      more: true,
    },
    { value: 'export', label: tc('noun', 'Export'), to: `${at}/export` },
    // Every member's, where a model server wrote its status or runs: from
    // the first time it runs, before any training too.
    {
      value: 'models',
      label: t('Models'),
      to: tabHref(at, 'models'),
      show: hasModels === true,
    },
    // Entered at its first section. The path drives the panel.
    { value: 'settings', label: t('Settings'), to: `${at}/general`, show: canManage },
  ];
  return (
    <ProjectTabStrip
      projectId={projectId}
      project={project}
      tabs={tabs}
      active={active}
      screenSubject={onJob || active === 'notes'}
      onApplied={onApplied}
    />
  );
};

const ProjectBody = ({ project, projectId, client, documents, reload }) => {
  const { presetId = null, jobId = null } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { active, section, canManage } = useProjectTab(projectId, project);
  // The documents some trained model is scored on, marked in the list.
  const heldOut = useMemo(() => heldOutDocumentIds(project), [project]);
  // The fields whose progress the list shows, and the read of their numbers.
  const shown = listedFields(project);
  const progress = {
    columns: shown.map(({ id, name, scope }) => ({
      id,
      label: scopedFieldLabel(scope, name),
      title: t(PROGRESS_TITLES[scope]),
    })),
    read: () => fieldProgress(client, project, shown),
  };
  // Creating/editing documents needs WRITE, which writers have but managing
  // (settings/access) does not. Gate document-create on this so a reader isn't
  // shown a button that 403s on submit.
  const canWrite = canEditProject(project, user);
  // The Jobs tab's actions, for whoever may start a job: the Assistant button,
  // and a "⋯" menu with the Start job form, the way to start one with no
  // assistant.
  // Whether an assistant can be asked here, which the Jobs tab's line says.
  const assistantAvailable = useAssistantAvailable(client, projectId, IGT_ASSISTANT.app);
  const jobsActions = canStartJob(project, user) && (
    <div className="flex items-center gap-2">
      <AssistantButton projectId={projectId} client={client} />
      <StartWithoutAssistant projectId={projectId} client={client} documents={documents} />
    </div>
  );
  // A code bound under Settings applies everywhere this project is open.
  useComposeProject(project);
  // A settings page reads the project again after each save and waits for that
  // read before it lets the next save go. Only the project, quietly: the
  // screen stays as it is meanwhile.
  // It never rejects: a read that fails answers null (useProject), so a save
  // that landed is never told as failed by the read after it.
  const refreshProject = () => reload({ quiet: true });

  // A non-maintainer who lands on a settings URL has nothing to manage; bounce
  // them back to the document view rather than show an empty Settings panel.
  // A maintainers-only `?tab=` falls back to Documents (useTabParam). Either
  // way the reader is told why, as the shared guard (useManagedProject) does.
  const tabParam = new URLSearchParams(location.search).get('tab');
  useEffect(() => {
    if (canManage) return;
    if (section) {
      notifyNotAMaintainer();
      navigate(`/projects/${projectId}`, { replace: true });
    } else if (isMaintainerTab(tabParam)) {
      notifyNotAMaintainer();
    }
  }, [section, tabParam, canManage, projectId, navigate]);

  // A project not yet set up for IGT: maintainers go to the setup/adopt wizard;
  // non-maintainers can't create layers, so they get an informational notice
  // (rendered below) rather than a dead-end redirect into a wizard they can't
  // complete.
  // An import that never reported finishing: the project is half filled and
  // does not open. It is only deleted.
  const unfinishedImport = !!readImportState(project.config);
  const initialized = readInitialized(project.config);
  useEffect(() => {
    if (!initialized && !unfinishedImport && canManage) {
      navigate(`/projects/${projectId}/setup`, { replace: true });
    }
  }, [initialized, unfinishedImport, projectId, navigate, canManage]);

  // The New document control beside the list's heading. One component for as
  // long as what it is given stays the same, so its dialog survives a render.
  const NewDocumentHere = useMemo(
    () =>
      function NewDocumentHere(props) {
        return <NewDocument {...props} client={client} canManage={canManage} />;
      },
    [client, canManage],
  );

  // A project with nothing to open yet says why, in place of every tab's body.
  const notice = (children) => (
    <Notice role="status" icon={null} className={FORM_PAGE_WIDTH}>
      {children}
    </Notice>
  );

  if (unfinishedImport) {
    return notice(
      <UnfinishedImport
        client={client}
        project={project}
        canManage={canManage}
        onDeleted={() => navigate('/projects', { replace: true })}
        onFinished={() => reload()}
      />,
    );
  }

  if (!initialized && !canManage) {
    return notice(
      <>{t('This project is not set up for IGT. A project maintainer can set it up.')}</>,
    );
  }

  // Only the active tab's body is mounted, as the tab widget's own panels did.
  let body = null;
  if (active === 'documents') {
    body = (
      <ProjectDocumentsList
        projectId={projectId}
        documents={documents}
        client={client}
        canEdit={canWrite}
        newDocument={NewDocumentHere}
        wordLayerId={getIgtLayerInfo(project).primaryTokenLayer?.id}
        wordValue={wordValueSpec(
          readIgnoredTokens(getIgtLayerInfo(project).primaryTokenLayer?.config),
        )}
        href={(documentId) => `/projects/${projectId}/documents/${documentId}`}
        nameMark={heldOut.size ? (d) => heldOut.has(d.id) && <HeldOutMark /> : undefined}
        // The document fields a maintainer chose under Settings.
        fields={listedDocumentFields(project.config)}
        progress={progress}
        // Beside New document: the Assistant button, the header chip's twin.
        actions={<AssistantButton projectId={projectId} client={client} />}
      />
    );
  } else if (active === 'jobs') {
    body = jobId ? (
      // Each job's page is its own: what one holds of its job never meets the next.
      <JobPage key={jobId} project={project} projectId={projectId} jobId={jobId} client={client} />
    ) : (
      <ProjectJobs
        projectId={projectId}
        client={client}
        actions={jobsActions || null}
        assistant={assistantAvailable}
      />
    );
  } else if (active === 'search') {
    body = (
      <>
        <SectionHeader title={tc('noun', 'Search')} />
        <ProjectSearch
          project={project}
          projectId={projectId}
          client={client}
          userId={user?.id}
          canManage={canManage}
        />
      </>
    );
  } else if (active === 'bulk' && canManage) {
    body = (
      <>
        <SectionHeader title={t('Bulk Edit')} />
        <ProjectBulkEdit project={project} projectId={projectId} client={client} />
      </>
    );
  } else if (active === 'validate' && canManage) {
    // The same width as plaid-ud's and plaid-umr's Validation.
    body = (
      <div className={FORM_PAGE_WIDTH}>
        <ProjectValidation
          project={project}
          projectId={projectId}
          client={client}
          onProjectUpdate={refreshProject}
        />
      </div>
    );
  } else if (active === 'activity' && canManage) {
    body = (
      <>
        <SectionHeader title={t('Activity')} />
        <ProjectActivity client={client} project={project} projectId={projectId} />
      </>
    );
  } else if (active === 'models') {
    body = (
      <ProjectModels
        project={project}
        projectId={projectId}
        client={client}
        documents={documents}
        canManage={canManage}
        isAdmin={!!user?.isAdmin}
        onProjectUpdate={refreshProject}
      />
    );
  } else if (active === 'assistant') {
    body = (
      <ProjectAssistant
        projectId={projectId}
        projectName={project.name}
        client={client}
        userId={user?.id}
        canWrite={canWrite}
        contributor={!!user && isReviewed(project, user.id, { isAdmin: !!user.isAdmin })}
      />
    );
  } else if (active === 'guidelines') {
    body = (
      <>
        <SectionHeader title={t('Guidelines')} />
        <GuidelinesTab
          client={client}
          projectId={projectId}
          project={project}
          canWrite={canWrite}
        />
      </>
    );
  } else if (active === 'files') {
    body = (
      <>
        <SectionHeader title={t('Files')} />
        <FilesTab
          key={projectId}
          client={client}
          projectId={projectId}
          project={project}
          canWrite={canWrite}
          documentHref={APP_ROUTES.media}
          recordingReason={recordingReason}
          canSetLimit={!!user?.isAdmin}
          onLimitChanged={refreshProject}
        />
      </>
    );
  } else if (active === 'notes') {
    body = (
      <ProjectNotes
        key={projectId}
        project={project}
        projectId={projectId}
        client={client}
        userId={user?.id}
        canWrite={canWrite}
        contributor={!!user && isReviewed(project, user.id, { isAdmin: !!user.isAdmin })}
      />
    );
  } else if (active === 'export') {
    // A form, so the narrower width, from the page's left edge.
    body = (
      <div className={FORM_PAGE_WIDTH}>
        <ProjectExport
          project={project}
          projectId={projectId}
          client={client}
          documents={documents}
          canManage={canManage}
          presetId={presetId}
          onProjectUpdate={refreshProject}
        />
      </div>
    );
  } else if (active === 'settings' && canManage) {
    body = (
      <>
        <SectionHeader title={t('Settings')} />
        <ProjectSettingsPanel
          project={project}
          projectId={projectId}
          client={client}
          section={section || 'general'}
          onProjectUpdate={refreshProject}
        />
      </>
    );
  }

  return <Suspended>{body}</Suspended>;
};
