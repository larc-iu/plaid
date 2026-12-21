// The quiet mark of a tier the assistant set, apart from the assistant's
// screens (ElanAssistant.jsx) so the screen that shows it needs nothing of
// the assistant's machinery: the converter's page shows the screen with no
// assistant.

import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { t } from '@ui/lib/i18n.js';

/** The quiet mark of a row the assistant set, there until a person changes it. */
export const SetByAssistant = () => (
  <span
    role="img"
    aria-label={t('Assigned by assistant')}
    title={t('Assigned by assistant')}
    className="inline-flex shrink-0 self-center opacity-60"
  >
    <AssistantMark className="h-3.5 w-3.5" />
  </span>
);
