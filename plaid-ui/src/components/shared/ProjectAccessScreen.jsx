import { useState } from 'react';
import { UserPlus, Plus, MoreVertical } from 'lucide-react';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
} from '../ui/dropdown-menu';
import { ProjectInvites } from './ProjectInvites.jsx';
import { ProjectMembers } from './ProjectMembers.jsx';
import { UserAdminDialogs } from './UserAdminDialogs.jsx';
import { UserSearch } from './UserSearch.jsx';
import { useUserAdmin } from '../../hooks/useUserAdmin.js';
import { useUserSearch } from '../../hooks/useUserSearch.js';
import { canManageProject } from '../../domain/permissions.js';
import { GRANT_ROLES, aclMemberIds, grantRoleHints } from '../../domain/projectRoles.js';
import { setProjectRoleReporting } from './reportRoleChange.js';
import { TYPE } from '../../lib/typeScale.js';
import { msg, t } from '../../lib/i18n.js';

const ROLE_LABELS = { reader: msg('Reader'), writer: msg('Writer'), maintainer: msg('Maintainer') };

/**
 * Who is on a project, what they may do, and how somebody else gets on it: the
 * members table, the invitation links, a search over the user directory, and
 * the account administration an admin does from here.
 *
 * The one screen for every app. The full roster is never fetched (it does not
 * scale, and GET /users is admin-or-maintainer gated): members come from the
 * project's own ACL and new grants come from a server-side `?q=` search.
 *
 * `roleOptions` is the app's, because two of the four hints are written in its
 * own vocabulary (`domain/projectRoles.js` builds them from a noun).
 */
export const ProjectAccessScreen = ({
  project,
  projectId,
  client,
  user,
  onDataUpdate,
  roleOptions,
}) => {
  const isAdmin = !!user?.isAdmin;

  // Account administration (create, edit, deactivate, reset link) is shared
  // with plaid-igt's admin panel. An account created here joins the project.
  const [accountsChanged, setAccountsChanged] = useState(0);
  const userAdmin = useUserAdmin({
    client,
    currentUser: user,
    onChanged: () => {
      setAccountsChanged((n) => n + 1);
      return onDataUpdate();
    },
    projectId,
    roleHints: grantRoleHints(roleOptions),
  });
  const { startEdit, createResetLink, resetting } = userAdmin;

  // Whether this user can hand out project invites. Maintainers can, which is
  // the point: onboarding a class should not queue behind an admin.
  const canInvite = canManageProject(project, user);

  const search = useUserSearch({ client, excludeIds: aclMemberIds(project) });

  const grant = (userId, newRole) =>
    setProjectRoleReporting({
      client,
      projectId,
      userId,
      newRole,
      currentUserId: user?.id,
      onDataUpdate,
    });
  // Adding from the search: the row and its menu go once the person is on the
  // project, so the search takes focus, emptied for the next one.
  const add = async (userId, newRole) => {
    await grant(userId, newRole);
    search.added();
  };

  return (
    <div className="flex flex-col gap-6 pt-4 [&>*+*]:border-t [&>*+*]:pt-6">
      <ProjectMembers
        project={project}
        projectId={projectId}
        client={client}
        currentUser={user}
        onDataUpdate={onDataUpdate}
        roleOptions={roleOptions}
        accountsChanged={accountsChanged}
        headerAction={
          isAdmin && (
            <Button size="sm" onClick={userAdmin.openCreate}>
              <UserPlus className="h-4 w-4" /> {t('Create user')}
            </Button>
          )
        }
        renderActions={
          isAdmin
            ? (m) => (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      aria-label={t('User actions')}
                    >
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => startEdit(m)}>
                      {t('Edit user')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={resetting} onSelect={() => createResetLink(m)}>
                      {t('Create password reset link')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            : null
        }
      />

      <ProjectInvites
        projectId={projectId}
        projectName={project?.name}
        client={client}
        canManage={canInvite}
        roleHints={grantRoleHints(roleOptions)}
      />

      {/* Add a user (server-side search) */}
      <div>
        <div className="pb-3">
          <h2 className={TYPE.card}>{t('Add a user')}</h2>
        </div>
        <UserSearch
          client={client}
          search={search}
          renderAction={(u) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline">
                  <Plus className="h-4 w-4" /> {t('Add')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{t('Add as…')}</DropdownMenuLabel>
                {GRANT_ROLES.map((role) => (
                  <DropdownMenuItem key={role} onSelect={() => add(u.id, role)}>
                    {t(ROLE_LABELS[role])}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        />
      </div>

      <UserAdminDialogs controller={userAdmin} />
    </div>
  );
};
