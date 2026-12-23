import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, PanelRightOpen, Plus } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { cn } from '../../lib/utils.js';
import { appRoutes } from '../../lib/uiConfig.js';
import { Badge } from '../ui/badge.jsx';
import { Button } from '../ui/button.jsx';
import { AssistantChat } from './AssistantChat.jsx';
import { AssistantMark } from './PlaidMarks.jsx';
import { assistantOffered } from './assistantGate.js';
import { useOpenAssistant } from './subject.js';
import { runByLine, useAssistantAvailable } from './useAssistantAvailable.js';
import { useWideEnoughToDock } from './useDock.js';
import { draftOf, useConversationParam } from './conversationParam.js';
import { t } from '../../lib/i18n.js';
import {
  AllProjectsSwitch,
  AssistantPicker,
  ConversationRows,
  ExportMenu,
} from './ConversationList.jsx';

// The Assistant tab: the whole screen, laid out like any chat app, with past
// conversations on the left and the active one on the right. On a phone the
// list sits above the conversation, folded to its heading while a
// conversation is open, so the conversation has the height.
//
// What it adds to the chat: the rail of conversations, the export menu, and
// the room to introduce itself. The conversation it is showing is in the URL
// (`?conversation=<id>`), so a thread can be shared and backed out of.
//
// It fills the height the shell leaves it under the project's tabs
// (fillsWindow.js), down to a floor for a short window, where the page scrolls.
//
// Where the window has room for the docked panel and the panel would be offered
// for this project (the header chip's rule), the header carries a way to move
// the conversation there: the panel opens and the reader goes to the project's
// first tab, since the tab and the panel showing one conversation is the same
// chat twice. Nothing has to name the conversation: the dock is not drawn on
// this tab, so the panel mounts afresh on the next screen and comes back to the
// one this chat was showing as it unmounted (`lastOpen`, useResumeConversation).
// A turn under way goes with it untouched: it lives in the job registry
// (jobs.js), not in this chat, and the panel picks it up there with `jobFor`.
// A button and not a link: what it does is open the panel, which a new browser
// tab would not do.
const OpenInPanel = ({ client, projectId, adapter }) => {
  const wide = useWideEnoughToDock();
  const available = useAssistantAvailable(client, projectId, adapter.app);
  const openAssistant = useOpenAssistant();
  const navigate = useNavigate();
  if (!wide || !assistantOffered(projectId, available)) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      title={t('Open in side panel')}
      onClick={() => {
        openAssistant();
        navigate(appRoutes().documents(projectId));
      }}
    >
      <PanelRightOpen className="h-4 w-4" />
    </Button>
  );
};

export const AssistantTab = ({
  projectId,
  projectName,
  client,
  userId,
  canWrite,
  contributor = false,
  adapter,
}) => {
  const [convId, setConvId] = useConversationParam();
  // A first message a link handed over (assistantDraftState): a new
  // conversation with it in the box, once.
  const { state } = useLocation();
  const [fresh, setFresh] = useState(() => {
    const draft = draftOf(state);
    return draft ? { seq: 1, draft } : null;
  });
  // Phone width only: whether the list is unfolded. Wider, it always shows.
  const [listShown, setListShown] = useState(false);
  const listOpen = listShown || !convId;
  // Picking a conversation folds the list again.
  useEffect(() => setListShown(false), [convId]);
  return (
    <div className="flex min-h-[24rem] flex-1 flex-col gap-4 sm:flex-row">
      <AssistantChat
        projectId={projectId}
        projectName={projectName}
        client={client}
        userId={userId}
        canWrite={canWrite}
        contributor={contributor}
        adapter={adapter}
        conversationId={convId}
        onConversationId={setConvId}
        fresh={fresh}
        onFreshTaken={() => setFresh(null)}
        renderSidebar={({ listProps, allProjects, setAllProjects, startNew }) => (
          <aside className="flex max-h-48 w-full shrink-0 flex-col rounded-lg border bg-card sm:max-h-none sm:w-64">
            <div className="flex items-center justify-between border-b px-3 py-2">
              <span className="text-sm font-medium max-sm:hidden">{t('Conversations')}</span>
              <button
                type="button"
                aria-expanded={listOpen}
                onClick={() => setListShown(!listOpen)}
                className="flex items-center gap-1 text-sm font-medium sm:hidden"
              >
                {listOpen ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
                {t('Conversations')}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={startNew}
                title={t('New conversation')}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <div className={cn('min-h-0 flex-1 flex-col', listOpen ? 'flex' : 'hidden sm:flex')}>
              <AllProjectsSwitch
                checked={allProjects}
                onCheckedChange={setAllProjects}
                className="border-b px-3 py-1.5"
              />
              <div className="flex-1 overflow-y-auto p-1.5">
                <ConversationRows {...listProps} />
              </div>
              <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
                {t('Conversations are private to you and saved to your account.')}
              </p>
            </div>
          </aside>
        )}
        renderIdentity={({ choice, service }) => (
          <>
            <span className="font-medium">{service.serviceName}</span>
            {choice.model && !service.serviceName?.includes(choice.model) && (
              <Badge variant="secondary">{choice.model}</Badge>
            )}
            {runByLine(service) && (
              <span className="text-xs text-muted-foreground">{runByLine(service)}</span>
            )}
            {!canWrite && (
              <span className="text-xs text-muted-foreground">
                {t('Read-only access: changes to the project cannot be applied.')}
              </span>
            )}
          </>
        )}
        renderActions={({ conversation, meta }) => (
          <>
            {conversation?.display.length > 0 && (
              <ExportMenu
                conv={conversation}
                meta={meta}
                projectId={projectId}
                projectName={projectName}
                adapter={adapter}
                client={client}
                owner={userId}
              />
            )}
            {/* A conversation not yet started has nothing to move, as the
                panel's way here is not offered for one. */}
            {conversation && !conversation.draft && (
              <OpenInPanel client={client} projectId={projectId} adapter={adapter} />
            )}
          </>
        )}
        renderEmpty={({ choice, canSend, busy, typing, send }) => (
          <div className="mt-10 flex flex-col items-center gap-4 text-center">
            {/* No disc around it: the mark is already a rounded square, so a
                grey circle behind it was a container around a container. */}
            <AssistantMark ring className="h-11 w-11" />
            <div className="max-w-md text-sm text-muted-foreground">
              {adapter.intro} {t('Changes come back as a plan to approve.')}
            </div>
            {/* Which assistant answers is settled here, at the start, and then
                stays put for the rest of the conversation. */}
            {choice.canChoose && (
              <AssistantPicker
                assistants={choice.assistants}
                value={choice.service?.serviceId}
                onChange={choice.choose}
                disabled={busy}
              />
            )}
            <div className="flex flex-wrap justify-center gap-2">
              {/* An example stands in for the person's own message, so it is
                  shown and sent in the interface's language. The adapters
                  mark them msg(). */}
              {adapter.examples.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  disabled={!canSend || typing}
                  onClick={() => send(t(ex))}
                  className="rounded-full border px-3 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  {t(ex)}
                </button>
              ))}
            </div>
          </div>
        )}
      />
    </div>
  );
};
