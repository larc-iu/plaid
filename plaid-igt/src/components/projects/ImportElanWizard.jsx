// "Add documents from ELAN", and from Praat or subtitles (`praat`): the
// ELAN import (elan/ElanImport.jsx), which reads .eaf files, TextGrids and
// subtitles alike, inside a project that already exists, which a new project
// from these files also opens once it has made the project
// (ImportElanNewProject).
//
// Adding documents may add fields, which is a maintainer's to do. The screen
// waits for the project, so a reader who came by address never sees the
// import, and a project whose import did not finish does not open here.

import { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Breadcrumb } from '@ui/components/shared/Breadcrumb.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { ProjectTartan } from '@ui/components/shared/ProjectTartan.jsx';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { FORM_PAGE_WIDTH, LIST_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { t } from '@ui/lib/i18n.js';
import { useAuth } from '../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { readImportState } from '@/domain/igtConfig';
import { Panel } from './ImportPanels.jsx';
import { useMaintainersOnly } from './useMaintainersOnly.js';
import { UnfinishedImportScreen } from './UnfinishedImport.jsx';
import { ElanImport } from './elan/ElanImport.jsx';

export const ImportElanWizard = ({ praat = false }) => {
  const title = praat ? t('Add documents from Praat or subtitles') : t('Add documents from ELAN');
  useDocumentTitle(title);
  const { client: session, user } = useAuth();
  // The run's own client, so a write made elsewhere in the tab meanwhile is
  // neither stamped with its document version nor filed under its operation.
  const client = useClientApart(session);
  const { projectId } = useParams();
  // Opened by New project from ELAN on the project it just made: read once,
  // as Next's change of the address drops the history's state.
  const location = useLocation();
  const [newProject] = useState(() => !!location.state?.newProject);
  const [project, setProject] = useState(null);
  const [loadError, setLoadError] = useState('');
  const allowed = useMaintainersOnly(projectId, project);

  useEffect(() => {
    let cancelled = false;
    client.projects
      .get(projectId)
      .then((p) => {
        if (!cancelled) setProject(p);
      })
      .catch((err) => {
        console.error('Could not load the project:', err);
        if (!cancelled) setLoadError(t('This project could not be loaded.'));
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId]);

  if (loadError) {
    return (
      <div className={FORM_PAGE_WIDTH}>
        <Panel tone="error" title={loadError} />
      </div>
    );
  }
  if (allowed !== true || !project) {
    return (
      <div className={FORM_PAGE_WIDTH}>
        <Loading />
      </div>
    );
  }
  if (readImportState(project.config)) {
    return <UnfinishedImportScreen client={client} project={project} />;
  }

  // As wide as a list page: the file drawn as ELAN shows it beside the preview.
  return (
    <div className={LIST_PAGE_WIDTH}>
      <div className="flex flex-col gap-4">
        <Breadcrumb
          items={[
            { label: t('Projects'), to: '/projects', fixed: true },
            {
              label: project.name ?? t('Project'),
              to: `/projects/${projectId}`,
              icon: <ProjectTartan project={project} size={14} />,
            },
          ]}
        />
        <h1 className={TYPE.page}>{title}</h1>
        <ElanImport
          client={client}
          userId={user?.id}
          project={project}
          onProject={setProject}
          newProject={newProject}
        />
      </div>
    </div>
  );
};
