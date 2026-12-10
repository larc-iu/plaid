// Moved to plaid-convert/src/ui/domain/permissions.js, whose words are
// messages as data: here they are shown in the interface's language.
import { tm } from '../lib/i18n.js';
import { readOnlyReason as reason } from '../../../plaid-convert/src/ui/domain/permissions.js';

export * from '../../../plaid-convert/src/ui/domain/permissions.js';

/** Why `user` cannot edit `project`, in the interface's language. */
export const readOnlyReason = (project, user) => tm(reason(project, user));
