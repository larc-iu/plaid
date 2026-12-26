// "New project from ELAN", and from Praat or subtitles (`praat`): the
// project is made first, with a name and nothing else (import/elan/plan.js
// planEmptyElanProject), and the import then opens inside it
// (ImportElanWizard), the same import that adds documents to any project and
// reads all these files. What the files need, fields and orthographies and
// document metadata, the import adds.

import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Breadcrumb } from '@ui/components/shared/Breadcrumb.jsx';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { t } from '@ui/lib/i18n.js';
import { useAuth } from '../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { notifyError, humanizeError } from '@/utils/feedback';
import { ELAN_OPERATION, planEmptyElanProject } from '../../import/elan/plan';
import { ELAN_IMPORT_KIND, ELAN_PROJECT_NAME } from '@/import/elan/session';
import { defaultLinkLabels } from '../../domain/sentenceLinks';
import { runPlannedImport } from '@/import/runProjectImport';
import { ProjectNameField } from './ImportPanels.jsx';

// The project this visit made, kept in this screen's own history entry, so
// Back from the wizard finds it. A new visit starts with none.
async function emptyMade(client, made) {
  if (!made?.id) return null;
  try {
    const docs = await client.projects.listDocuments(made.id);
    return docs.length ? null : made;
  } catch {
    return null;
  }
}

export const ImportElanNewProject = ({ praat = false }) => {
  const title = praat ? t('Import from Praat or subtitles') : t('New project from ELAN');
  useDocumentTitle(title);
  const { client: session } = useAuth();
  const client = useClientApart(session);
  const navigate = useNavigate();
  const location = useLocation();
  const madeHere = location.state?.made ?? null;
  const [name, setName] = useState(madeHere?.name ?? ELAN_PROJECT_NAME);
  const [busy, setBusy] = useState(false);

  // This entry remembers the project, and the wizard opens on top of it.
  const open = (made) => {
    navigate(location.pathname, { replace: true, state: { made } });
    navigate(`/projects/${made.id}/${praat ? 'import-praat-subtitles' : 'import-elan'}`, {
      state: { newProject: true },
    });
  };

  const create = async (e) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const projectName = name.trim();
    try {
      const made = await emptyMade(client, madeHere);
      if (made) {
        if (made.name !== projectName) await client.projects.update(made.id, projectName);
        open({ id: made.id, name: projectName });
        return;
      }
      const structure = planEmptyElanProject(projectName, {
        sentenceLinks: { labels: defaultLinkLabels() },
      });
      const { projectId } = await runPlannedImport({
        client,
        kind: ELAN_IMPORT_KIND,
        structure,
        operation: ELAN_OPERATION,
      });
      open({ id: projectId, name: projectName });
    } catch (err) {
      console.error('Could not create the project:', err);
      notifyError(humanizeError(err), t('Failed to create the project'));
      setBusy(false);
    }
  };

  return (
    <div className={FORM_PAGE_WIDTH}>
      <form className="flex flex-col gap-6" onSubmit={create}>
        <Breadcrumb
          items={[
            { label: t('Projects'), to: '/projects', fixed: true },
            { label: t('New project'), to: '/projects/new', fixed: true },
          ]}
        />
        <h1 className={TYPE.page}>{title}</h1>
        <ProjectNameField id="project-name" value={name} onChange={setName} disabled={busy} />
        <div>
          <Button type="submit" disabled={!name.trim() || busy}>
            {busy ? t('Creating…') : t('Create')}
          </Button>
        </div>
      </form>
    </div>
  );
};
