import { useAuth } from '../../contexts/useAuth.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useProject } from '../../hooks/useProject.js';
import { projectNotFound } from '../../lib/errors.js';
import { useFillsWindow } from './fillsWindow.js';
import { LoadError } from './LoadError.jsx';
import { Loading } from './Loading.jsx';
import { t } from '../../lib/i18n.js';

/**
 * One project-level screen: the project read once, the app's tab strip above
 * it, and the screen's own body below.
 *
 * The strip is `tabs`, the app's own component, because which tabs a project
 * has is the app's (it hands `onApplied` on to ProjectTabStrip). What is here is everything around it, and in particular
 * WHERE it sits: the row used to be wrapped in a different container on every
 * tab (`w-full`, `px-6 pt-4`, `max-w-6xl px-4 py-6`, `max-w-5xl px-4 py-6`), so
 * it jumped as the reader moved along it. There is one container now, the same
 * one the Documents tab always used, and a screen that wants a narrower body
 * constrains its own `children`.
 *
 * `children` is called with `{ project, projectId, client, documents, reload }`
 * once the project is loaded, and the body is not rendered at all until then.
 * `withDocuments` reads the project's document listing beside it, as
 * `documents`. `reload({ quiet })` reads both again (useProject), for a screen
 * that changed the project. One page serves every project id and every tab
 * whose address keeps the same route (plaid-igt's `?tab=`), so the project is
 * read once for all of them, and a project the reader left never stands under
 * the next one's tabs. A read refused as signed out signs the reader out.
 */
export const ProjectTabPage = ({ title, tabs: Tabs, withDocuments = false, children }) => {
  const { getClient } = useAuth();
  const client = getClient();
  const { projectId, project, documents, loading, error, reload } = useProject({
    withDocuments,
    logoutOnAuthError: true,
  });

  useDocumentTitle(title, project?.name);
  const fill = useFillsWindow();

  let body = null;
  if (loading) body = <Loading />;
  else if (project) body = children({ project, projectId, client, documents, reload });
  else if (projectNotFound(error)) body = <LoadError>{t('Project not found.')}</LoadError>;
  else if (error) {
    body = <LoadError onRetry={() => reload()}>{t('Failed to load the project')}</LoadError>;
  }

  // On a screen that fills the window (the Assistant tab) this joins the
  // shell's column, and the body takes the height under the strip.
  return (
    <div className={fill ? 'flex min-h-0 w-full flex-1 flex-col' : 'w-full'}>
      <Tabs projectId={projectId} project={project} onApplied={() => reload({ quiet: true })} />
      {body}
    </div>
  );
};
