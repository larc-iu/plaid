import { useEffect, useState } from 'react';
import { PanelRightClose } from 'lucide-react';
import { humanizeError } from '../../lib/errors.js';
import { Button } from '../ui/button.jsx';
import { Loading } from '../shared/Loading.jsx';
import { AssistantMark } from './PlaidMarks.jsx';
import { ProjectTartan } from '../shared/ProjectTartan.jsx';
import { t } from '../../lib/i18n.js';

// What the dock shows before any project has been in scope: the reader has just
// signed in and is looking at a list of projects, so the panel has nothing to be
// about yet.
//
// It offers the choice rather than sitting empty or refusing to open. The
// assistant is per project all the way down (discovery, the conversation
// records, the agent's workspace), so a project is the one thing it cannot do
// without, and asking for it is a better answer than a chat with 2 of its 64
// tools.
//
// `onHide` is the same button the chat's header carries, in the same
// place. The panel is shut from its own header on every screen, and this is
// the header on the screen a reader lands on.
//
// `noAssistantFor` names a project picked here that has no assistant running.
// The picker stays, so another can be picked, and says so above the list.
export const ProjectPicker = ({ client, onPick, onHide, noAssistantFor = null }) => {
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!client) return undefined;
    let alive = true;
    client.projects
      .list()
      .then((all) => {
        if (alive) setProjects(all || []);
      })
      .catch((e) => {
        if (!alive) return;
        setError(humanizeError(e, t('Failed to load your projects.')));
        setProjects([]);
      });
    return () => {
      alive = false;
    };
  }, [client]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b px-3 py-2 text-sm">
        <AssistantMark className="h-4 w-4 shrink-0" />
        <span className="text-muted-foreground">{t('Choose a project for the assistant')}</span>
        {onHide && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={onHide}
            title={t('Hide the assistant')}
          >
            <PanelRightClose className="h-4 w-4" />
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {noAssistantFor && (
          <p role="status" className="px-1 pb-2 text-xs text-muted-foreground">
            {t('No assistant is running for “{name}”.', { name: noAssistantFor })}
          </p>
        )}
        {projects === null ? (
          <Loading className="px-1 py-2 text-xs" />
        ) : error ? (
          <p className="px-1 py-2 text-xs text-destructive">{error}</p>
        ) : projects.length === 0 ? (
          <p className="px-1 py-2 text-xs text-muted-foreground">{t('No projects yet.')}</p>
        ) : (
          projects.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPick(p)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
              title={p.name}
            >
              <ProjectTartan project={p} size={16} className="shrink-0" />
              <span className="min-w-0 truncate">{p.name}</span>
            </button>
          ))
        )}
      </div>
      <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
        {t('Opening a project chooses it.')}
      </p>
    </div>
  );
};
