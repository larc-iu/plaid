import { TASKS } from '@larc-iu/plaid-client';
import { transcribeNotice } from './media/transcribeNotice.js';
import { tokenizeNotice } from '@ui/domain/tokenizeNotice.js';
import { analyzeNotice, tagNotice, translateNotice } from './analyze/analyzeNotice.js';

// The words for a service run's counts by its task, for a run that another page
// than the one that started it announces: the document rejoining it after a
// reload (DocumentDetail), and any page once the document was left
// (AppLayout). Auto-analyze records each step's task
// (analyze, translate, tag).
export const RUN_NOTICES = {
  [TASKS.TRANSCRIBE]: transcribeNotice,
  [TASKS.TOKENIZE]: tokenizeNotice,
  [TASKS.ANALYZE]: analyzeNotice,
  [TASKS.TRANSLATE]: translateNotice,
  [TASKS.TAG]: tagNotice,
};
