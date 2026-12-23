import { useState } from 'react';
import { Info } from 'lucide-react';
import { useAuth } from '../../contexts/useAuth.js';
import { canEditProject, canManageProject } from '../../domain/permissions.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useProject } from '../../hooks/useProject.js';
import { humanizeError, projectNotFound } from '../../lib/errors.js';
import { notifyError, notifySuccess } from '../../lib/notify.js';
import { t, tc } from '../../lib/i18n.js';
import { Button } from '../ui/button';
import { ProjectDocumentsList } from './ProjectDocumentsList.jsx';
import { LoadError } from './LoadError.jsx';
import { Loading } from './Loading.jsx';
import { Notice } from './Notice.jsx';
import { SetupBlocked } from './SetupBlocked.jsx';

/**
 * A project's Documents tab in plaid-ud and plaid-umr: the list of documents,
 * or, on a project the app has no layers in yet, the door that sets it up.
 *
 * Setting a project up belongs HERE, at the door: a project is either set up
 * or it isn't, and finding that out is what clicking into it should tell you.
 * A maintainer is offered the setup right here rather than sent to a page for
 * it, because there is nothing on that page to decide. What the click is NOT
 * is automatic: the project list is every project the user can read, so
 * opening one to look inside must not write layers into somebody else's
 * project. Everyone else cannot create layers, so they get a notice rather
 * than a control that would fail for them.
 *
 * The app's parts, as data:
 * - `tabs`: the app's project tab strip component.
 * - `layerInfo(project)`: the app's reading of the project's layers, with
 *   `isConfigured`.
 * - `setup`: `{ app, note, adopt(client, project, info),
 *   blocked?(info, projectId, project) }`, the object the app's setup page
 *   (ProjectSetupPage) takes too. `app` is the short name the notice uses
 *   ("Not set up for UD"), `note` the line a maintainer reads above the
 *   button, `adopt` does the setting up. `blocked`, when it returns
 *   `{ title, body, action }`, is what a maintainer sees instead of the
 *   button (SetupBlocked): the project lacks something the app cannot make.
 *   `unfinished?(project)` says a set-up stopped after the layers landed: a
 *   maintainer is offered the button again above the list.
 * - `tableLayers(info)`: `{ wordLayerId, seedLayerId }` for `DocumentTable`.
 * - `rowHref(projectId, documentId, counts)`: where a row opens.
 * - `newDocument`: a component drawn beside the heading for a writer, given
 *   `{ projectId, documents }`.
 */
export const ProjectDocumentsPage = ({
  tabs: Tabs,
  layerInfo,
  setup,
  tableLayers,
  rowHref,
  newDocument: NewDocument,
}) => {
  // Documents are not embedded on the project. They come from their own
  // listing.
  const {
    projectId,
    project,
    documents,
    loading,
    error: loadError,
    reload,
  } = useProject({ withDocuments: true, logoutOnAuthError: true });
  const error = loadError && !projectNotFound(loadError) ? t('Failed to load the documents') : '';
  useDocumentTitle(project?.name);
  const [settingUp, setSettingUp] = useState(false);
  const { user, getClient } = useAuth();

  const info = layerInfo(project);
  const canManage = canManageProject(project, user);

  // An assistant plan approved beside the list may have made or renamed one.
  const applied = () => reload({ quiet: true });

  const handleSetUp = async () => {
    try {
      setSettingUp(true);
      const client = getClient();
      if (!client) throw new Error('Not authenticated');
      await setup.adopt(client, project, info);
      notifySuccess(tc('toast', 'Set up for {app}', { app: setup.app }));
      await reload();
    } catch (err) {
      console.error(`Failed to set the project up for ${setup.app}:`, err);
      notifyError(humanizeError(err, t('Failed to set up the project.')));
      // What landed before the failure is shown, not the copy the button was
      // pressed on.
      await reload();
    } finally {
      setSettingUp(false);
    }
  };

  if (loading)
    return (
      <div className="w-full">
        <Tabs projectId={projectId} project={null} />
        <Loading />
      </div>
    );

  if (!project) {
    return (
      <LoadError onRetry={error ? reload : undefined}>{error || t('Project not found.')}</LoadError>
    );
  }

  if (!info.isConfigured) {
    const blocked = canManage ? setup.blocked?.(info, projectId, project) : null;
    return (
      <>
        <Tabs projectId={projectId} project={project} onApplied={applied} />
        <div className="flex justify-center py-16">
          {blocked ? (
            <SetupBlocked blocked={blocked} className="max-w-lg gap-3 p-4" />
          ) : (
            <Notice tone="info" icon={Info} className="max-w-lg gap-3 p-4">
              <div className="flex flex-col items-start gap-3">
                <p className="font-medium">{t('Not set up for {app}', { app: setup.app })}</p>
                {canManage ? (
                  <>
                    <p className="text-muted-foreground">{setup.note}</p>
                    <Button size="sm" onClick={handleSetUp} disabled={settingUp}>
                      {settingUp ? t('Saving…') : t('Set up for {app}', { app: setup.app })}
                    </Button>
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    {t('A project maintainer can set it up.')}
                  </p>
                )}
              </div>
            </Notice>
          )}
        </div>
      </>
    );
  }

  // Writers (and up) create documents. Readers get a view-only list.
  const canEdit = canEditProject(project, user);
  const { wordLayerId, seedLayerId } = tableLayers(info);

  return (
    <>
      <Tabs projectId={projectId} project={project} onApplied={applied} />

      {canManage && setup.unfinished?.(project) && (
        <div className="flex justify-center pt-4">
          <Notice tone="warning" icon={Info} className="max-w-lg gap-3 p-4">
            <div className="flex flex-col items-start gap-3">
              <p className="font-medium">
                {t('The last set-up for {app} stopped before it finished.', { app: setup.app })}
              </p>
              <Button size="sm" onClick={handleSetUp} disabled={settingUp}>
                {settingUp ? t('Saving…') : t('Finish setting up for {app}', { app: setup.app })}
              </Button>
            </div>
          </Notice>
        </div>
      )}

      <ProjectDocumentsList
        projectId={projectId}
        project={project}
        documents={documents}
        client={getClient()}
        canEdit={canEdit}
        newDocument={NewDocument}
        wordLayerId={wordLayerId}
        seedLayerId={seedLayerId}
        href={(documentId, counts) => rowHref(projectId, documentId, counts)}
        error={error}
        onRetry={reload}
      />
    </>
  );
};
