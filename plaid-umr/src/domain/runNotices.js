import { COMPARE_SPOT, DRAFT_SPOT } from '../utils/serviceDefaults.js';
import { compareNotice } from './compareNotice.js';
import { draftNotice } from './draftNotice.js';

// The words for a service run's counts by its task, for a run that another page
// than the one that started it announces: the document rejoining it after a
// reload (DocumentEditorShell), and any page once the document was left
// (Layout). Its spots pass the same functions as `notice`.
export const RUN_NOTICES = { [DRAFT_SPOT.key]: draftNotice, [COMPARE_SPOT.key]: compareNotice };
