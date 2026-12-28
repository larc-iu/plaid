import { useAuth } from '../../contexts/useAuth.js';
import { canEditProject } from '../../domain/permissions.js';
import { FilesTab } from '../files/FilesTab.jsx';
import { ProjectTabPage } from './ProjectTabPage.jsx';
import { SectionHeader } from './SectionHeader.jsx';
import { appRoutes } from '../../lib/uiConfig.js';
import { t } from '../../lib/i18n.js';

// The Files tab: what is uploaded to the project, its documents' recordings
// among it. Open to everyone who can open the project. Uploading, renaming and
// deleting are gated on canWrite inside the tab, and by the server. `tabs` is
// the app's project tab strip, and a document opens where the app says.
export const ProjectFilesPage = ({ tabs }) => {
  const { user } = useAuth();
  return (
    <ProjectTabPage title={t('Files')} tabs={tabs}>
      {({ project, projectId, client, reload }) => (
        <>
          <SectionHeader title={t('Files')} />
          <FilesTab
            key={projectId}
            client={client}
            projectId={projectId}
            project={project}
            canWrite={canEditProject(project, user)}
            documentHref={appRoutes().document}
            canSetLimit={!!user?.isAdmin}
            onLimitChanged={() => reload({ quiet: true })}
          />
        </>
      )}
    </ProjectTabPage>
  );
};
