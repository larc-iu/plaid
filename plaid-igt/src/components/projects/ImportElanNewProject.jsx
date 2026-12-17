// "New project from ELAN": the project is made first, with a name and
// nothing else (import/elan/plan.js planEmptyElanProject), and the ELAN
// wizard then opens inside it (ImportElanWizard), the same wizard that adds
// documents to any project. What the files need, fields and orthographies
// and document metadata, the wizard's import adds.

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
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

// The project this tab made last, `{id, name}`, or null.
const MADE_KEY = 'plaid-igt:elan-new-project';
const madeBefore = () => {
  try {
    return JSON.parse(sessionStorage.getItem(MADE_KEY));
  } catch {
    return null;
  }
};
const remember = (made) => sessionStorage.setItem(MADE_KEY, JSON.stringify(made));

// The project this tab made, while it is still there and holds no document.
async function emptyMade(client) {
  const made = madeBefore();
  if (!made?.id) return null;
  try {
    const docs = await client.projects.listDocuments(made.id);
    return docs.length ? null : made;
  } catch {
    return null;
  }
}

export const ImportElanNewProject = () => {
  useDocumentTitle(t('New project from ELAN'));
  const { client: session } = useAuth();
  const client = useClientApart(session);
  const navigate = useNavigate();
  const [name, setName] = useState(() => madeBefore()?.name ?? ELAN_PROJECT_NAME);
  const [busy, setBusy] = useState(false);

  const create = async (e) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const projectName = name.trim();
    try {
      const made = await emptyMade(client);
      if (made) {
        if (made.name !== projectName) await client.projects.update(made.id, projectName);
        remember({ id: made.id, name: projectName });
        navigate(`/projects/${made.id}/import-elan`);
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
      remember({ id: projectId, name: projectName });
      navigate(`/projects/${projectId}/import-elan`);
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
        <h1 className={TYPE.page}>{t('New project from ELAN')}</h1>
        <ProjectNameField id="project-name" value={name} onChange={setName} disabled={busy} />
        <div>
          <Button type="submit" disabled={!name.trim() || busy}>
            {t('Create')}
          </Button>
        </div>
      </form>
    </div>
  );
};
