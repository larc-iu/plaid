import { projectRole } from '@larc-iu/plaid-client';
import { MAINTAINER_HINT, NO_ACCESS_HINT } from './permissions.js';
import { msg, t } from '../lib/i18n.js';

// The project ACL as the Access screens work with it. It reports to its
// callers and never toasts: the screens say what happened.

// Most access first, so a Project role column groups the way someone scanning
// it expects rather than alphabetically.
export const ROLE_RANK = { maintainer: 0, writer: 1, reader: 2, none: 3 };

// The three a link or a search result can be granted, in the order a picker
// offers them: no way to take access away, because there is nothing to take.
export const GRANT_ROLES = ['reader', 'writer', 'maintainer'];

/** The three as messages: the screen that shows one calls t() on it. */
export const ROLE_LABELS = {
  reader: msg('Reader'),
  writer: msg('Writer'),
  maintainer: msg('Maintainer'),
};

/**
 * What each role grants, in the words of the app asking, for every screen that
 * offers the choice: the members table, the invitation links, the search
 * results, and plaid-igt's batch of links.
 *
 * Written once because a reader of one of those screens and a reader of another
 * are being told about the same four grants, and because naming the levels and
 * nothing else left "a Reader cannot comment" to be learned by granting someone
 * Reader and hearing about it. Two of the four lines name what the app holds
 * (texts and a lexicon, a treebank, meaning representations), so the app hands
 * those two over and the other two read the same everywhere.
 *
 * Apps build these at module level, so every label and hint is a message
 * (msg(), the app's two hints included), and the screen that shows one calls
 * t() on it.
 */
export const projectRoleOptions = ({ readerHint, writerHint }) => [
  { value: 'none', label: msg('No access'), hint: NO_ACCESS_HINT },
  { value: 'reader', label: ROLE_LABELS.reader, hint: readerHint },
  { value: 'writer', label: ROLE_LABELS.writer, hint: writerHint },
  { value: 'maintainer', label: ROLE_LABELS.maintainer, hint: MAINTAINER_HINT },
];

/** The same hints by role, for the pickers that cannot offer 'none'. */
export const grantRoleHints = (roleOptions) =>
  Object.fromEntries(roleOptions.filter((o) => o.value !== 'none').map((o) => [o.value, o.hint]));

/**
 * The role someone was explicitly granted, as these screens spell it: the
 * client says `null` for a non-member and a Select needs a value.
 */
export const roleOf = (project, userId) => projectRole(project, userId) ?? 'none';

/**
 * Everyone explicitly granted a role, from the project's own ACL. Admins with
 * only implicit access are not in these arrays and so are not members.
 */
export const aclMemberIds = (project) => [
  ...new Set([
    ...(project?.maintainers || []),
    ...(project?.writers || []),
    ...(project?.readers || []),
  ]),
];

/**
 * Move a user to `newRole` on a project, or off it with 'none'.
 *
 * A grant takes the place of the role held, so a move is the add alone. A
 * remove is someone leaving the project, and the server then deletes their
 * notifications about it, so it is sent for 'none' only. Refuses to change the caller's own role: the Select is disabled on that row,
 * but the search-to-add menu is another way in and a guard belongs where every
 * path reaches it.
 *
 * The role removed is the one the server holds now, read just before. The
 * page's own read can be stale (another maintainer changed the role since, or
 * a refetch failed), and removing a role the user no longer holds is a no-op
 * on the server, which left them their real role under a page that said "No
 * access".
 *
 * Answers `{ changed }`, with `refused` saying why when it would not try.
 */
export const setProjectRole = async ({
  client,
  projectId,
  userId,
  newRole,
  currentUserId,
  onDataUpdate,
}) => {
  if (userId === currentUserId) {
    return { changed: false, refused: t('You cannot change your own role.') };
  }
  const current = roleOf(await client.projects.get(projectId), userId);
  if (current === newRole) {
    await onDataUpdate();
    return { changed: false };
  }

  // An audit label, sent to the server: English.
  const label =
    newRole === 'none' ? `Remove ${userId} from the project` : `Make ${userId} a ${newRole}`; // i18n-ignore: an audit label
  await client.withOperation(label, async () => {
    if (newRole === 'none') {
      if (current === 'maintainer') await client.projects.removeMaintainer(projectId, userId);
      else if (current === 'writer') await client.projects.removeWriter(projectId, userId);
      else await client.projects.removeReader(projectId, userId);
    } else if (newRole === 'maintainer') await client.projects.addMaintainer(projectId, userId);
    else if (newRole === 'writer') await client.projects.addWriter(projectId, userId);
    else await client.projects.addReader(projectId, userId);
  });

  await onDataUpdate(); // re-resolves the members
  return { changed: true };
};
