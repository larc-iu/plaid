import { TASKS } from '@larc-iu/plaid-client';
import { parseNotice } from './parseNotice.js';
import { tokenizeNotice } from '../../../plaid-ui/src/domain/tokenizeNotice.js';

// The words for a service run's counts by its task, for a run that another page
// than the one that started it announces: the document rejoining it after a
// reload (DocumentEditorShell), and any page once the document was left
// (Layout). Its spots pass the same functions as `notice`.
export const RUN_NOTICES = { [TASKS.PARSE]: parseNotice, [TASKS.TOKENIZE]: tokenizeNotice };
