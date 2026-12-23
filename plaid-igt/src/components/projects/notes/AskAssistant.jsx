import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { assistantDraftState } from '@ui/components/assistant/conversationParam.js';
import { assistantOffered } from '@ui/components/assistant/assistantGate.js';
import { useStartConversation } from '@ui/components/assistant/subject.js';
import { useAssistantAvailable } from '@ui/components/assistant/useAssistantAvailable.js';
import { useWideEnoughToDock } from '@ui/components/assistant/useDock.js';
import { IGT_ASSISTANT, assistantTabPath } from '@/components/projects/assistant/adapter.js';
import { t } from '@ui/lib/i18n.js';

/** Opens the assistant on a new conversation with a request for this note in its
 * box, for the person to finish and send: in the panel, or in the Assistant tab
 * where the window has no room for it. Nothing where no assistant is online.
 * `title` is the note's, '' for a note with none, which the assistant cannot
 * read yet. */
export const AskAssistant = ({ client, projectId, title = '' }) => {
  const available = useAssistantAvailable(client, projectId, IGT_ASSISTANT.app);
  const wide = useWideEnoughToDock();
  const start = useStartConversation();
  if (!assistantOffered(projectId, available)) return null;
  const draft = title.trim()
    ? t('Add claims with searches and examples to my grammar note “{title}”.', {
        title: title.trim(),
      })
    : `${t('Write a grammar note about')} `;
  const inside = (
    <>
      <AssistantMark className="h-4 w-4" />
      {t('Ask assistant')}
    </>
  );
  return wide ? (
    <Button type="button" variant="outline" size="sm" onClick={() => start(draft)}>
      {inside}
    </Button>
  ) : (
    <Button variant="outline" size="sm" asChild>
      <Link to={assistantTabPath(projectId)} state={assistantDraftState(draft)}>
        {inside}
      </Link>
    </Button>
  );
};
