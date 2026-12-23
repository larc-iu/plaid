import { useState, useEffect, useRef } from 'react';
import {
  PLAID_NAMESPACE,
  REVIEW_KEY,
  isReviewed,
  projectRole,
  readReview,
  withReviewedUser,
} from '@larc-iu/plaid-client';
import { Badge } from '../ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { DataTable } from './data-table';
import { UserAvatar } from './UserAvatar';
import { notifyError } from '../../lib/notify.js';
import { ROLE_RANK, aclMemberIds, roleOf } from '../../domain/projectRoles.js';
import { setProjectRoleNotifying } from './reportRoleChange.js';
import { isConfigConflict, storedConfig } from '../../domain/configCells.js';
import { TYPE } from '../../lib/typeScale.js';
import { t } from '../../lib/i18n.js';

/**
 * Everyone explicitly granted a role on a project, what they may do, and whose
 * work is reviewed.
 *
 * Members come from the project's ACL rather than from the roster: the roster
 * is admin-gated and does not scale. An admin who was explicitly added shows
 * with a badge; an admin with only implicit access is not in the ACL and never
 * appears.
 *
 * `roleOptions` is the app's, because two of the four hints are written in the
 * app's own vocabulary. `headerAction` and `renderActions` are the app's
 * account administration, which differs between them. `accountsChanged` is a
 * count raised when that administration changed an account, whose name and
 * Admin state no project read carries.
 *
 * `onDataUpdate` reads the project again and answers it, or null when the read
 * failed (useProject's reload, through ProjectAccessSettings' `changed`, never
 * rejects: it keeps the project it had).
 */
export const ProjectMembers = ({
  project,
  projectId,
  client,
  currentUser,
  onDataUpdate,
  roleOptions,
  accountsChanged = 0,
  headerAction = null,
  renderActions = null,
}) => {
  const [members, setMembers] = useState([]);
  const [membersLoading, setMembersLoading] = useState(true);
  // Role and review changes show at once, before the server has them. Each map
  // holds what a row was changed to (user id -> role, or -> reviewed) until
  // the project, refetched, says the same (a role: until the project is read
  // again after the change, whatever it says). A refused change is taken out
  // again. `sendingRole` is the rows whose role change is on its way: a second
  // change to the same row waits for it, so the two land in the order picked.
  const [shownRole, setShownRole] = useState(() => new Map());
  const [shownReview, setShownReview] = useState(() => new Map());
  const [sendingRole, setSendingRole] = useState(() => new Set());
  // Review marks are one list in the project config. They are sent one at a
  // time, and each write is worked out when its turn comes, from the project
  // as it stands then and the marks not yet stored, so a refused one is not
  // carried by the next. `reviewMarks` counts each row's clicks, so a refusal
  // takes back only its own mark and not one made after it.
  // `pendingReview` is the marks not yet stored. A mark leaves it when a
  // write carrying it lands, and moves to `landedReview`, which only shows it
  // until the project is read again: from then on the stored list is the
  // truth, and another maintainer's unmark made since is not undone.
  const reviewTail = useRef(Promise.resolve());
  const pendingReview = useRef(new Map());
  const landedReview = useRef(new Map());
  const reviewMarks = useRef(new Map());
  const projectRef = useRef(project);
  projectRef.current = project;
  // The review list this page last wrote, and the project it was read from.
  const reviewWritten = useRef(null);

  // Resolve ACL member ids to user objects (project-sized, so per-id GETs are
  // fine). Keyed on WHO is on the ACL and on `accountsChanged`, not on the project object: a refetch
  // that changed only config (the review mark) or the name must neither
  // re-resolve nor blank the table. Roles are read off the project at render
  // (see `rows`), so a role change shows the moment the project refreshes.
  // The spinner shows only before the first resolve; a later one (someone
  // added or removed) swaps the rows in place.
  const aclKey = aclMemberIds(project).join('\n');
  const projectLoaded = !!project;
  const membersRef = useRef(members);
  membersRef.current = members;
  useEffect(() => {
    if (!projectLoaded) return;
    let cancelled = false;
    (async () => {
      if (membersRef.current.length === 0) setMembersLoading(true);
      const ids = aclKey ? aclKey.split('\n') : [];
      try {
        const resolved = await Promise.all(
          ids.map((id) =>
            // A person already in the table keeps their row when the read fails.
            client.users.get(id).catch(
              () =>
                membersRef.current.find((m) => m.id === id) ?? {
                  id,
                  displayName: id,
                  isAdmin: false,
                },
            ),
          ),
        );
        resolved.sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''));
        if (!cancelled) setMembers(resolved);
      } catch (err) {
        console.error('Error resolving members:', err);
        if (!cancelled) setMembers([]);
      } finally {
        if (!cancelled) setMembersLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [aclKey, accountsChanged, projectLoaded, client]);

  // Drop what the refetched project now agrees with. A review mark that
  // landed gives way to any new read.
  useEffect(() => {
    const settled = (map, stored) => {
      const next = new Map([...map].filter(([id, value]) => stored(id) !== value));
      return next.size === map.size ? map : next;
    };
    setShownRole((m) => settled(m, (id) => roleOf(project, id)));
    landedReview.current = new Map();
    setShownReview(new Map(pendingReview.current));
  }, [project]);

  const withEntry = (map, key, value) => {
    const next = new Map(map);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    return next;
  };

  const rows = members.map((m) => ({
    ...m,
    role: shownRole.has(m.id) ? shownRole.get(m.id) : roleOf(project, m.id),
  }));

  // The refetch after a change that landed. Its failure is not the change's:
  // the row already shows what the server holds.
  const refetch = async () => {
    try {
      await onDataUpdate();
    } catch (err) {
      console.error('Error refreshing the project:', err);
    }
  };

  const setRole = async (userId, newRole) => {
    if (userId === currentUser?.id || sendingRole.has(userId)) return;
    setShownRole((m) => withEntry(m, userId, newRole));
    setSendingRole((s) => new Set(s).add(userId));
    // Once the project is read again after the change, it is what the row
    // shows, even when it does not say `newRole` (someone else changed the
    // role meanwhile). Until then the row shows what was picked. A failed
    // reread answers null (or throws) and leaves the stale project, so it
    // does not count.
    let reread = false;
    try {
      await setProjectRoleNotifying({
        client,
        projectId,
        userId,
        newRole,
        currentUserId: currentUser?.id,
        onDataUpdate: async () => {
          try {
            reread = (await onDataUpdate()) !== null;
          } catch (err) {
            console.error('Error refreshing the project:', err);
          }
        },
      });
      if (reread) setShownRole((m) => withEntry(m, userId, undefined));
    } catch (err) {
      console.error('Error updating role:', err);
      setShownRole((m) => withEntry(m, userId, undefined));
      notifyError(err, t('Failed to update permissions'));
      // Someone else may have changed the role meanwhile.
      await refetch();
    } finally {
      setSendingRole((s) => {
        const next = new Set(s);
        next.delete(userId);
        return next;
      });
    }
  };

  // Whose work is reviewed (the cross-app `plaid.review` norm, provenance
  // convention): a marked member's annotations are recorded as contributed
  // until a verifier confirms them. Independent of the role: any member can be
  // marked. A project may also mark whole roles (another app's setting); such
  // members show as reviewed and cannot be unmarked one by one here.
  const reviewedByRole = (m) => {
    const { users, roles } = readReview(project?.config);
    return (
      !users.includes(m.id) && roles.includes(projectRole(project, m.id, { isAdmin: m.isAdmin }))
    );
  };

  const showReview = (userId, on) => {
    pendingReview.current = withEntry(pendingReview.current, userId, on);
    setShownReview(new Map([...landedReview.current, ...pendingReview.current]));
  };

  const setReviewed = (userId, on) => {
    showReview(userId, on);
    const mark = (reviewMarks.current.get(userId) || 0) + 1;
    reviewMarks.current.set(userId, mark);
    // The stored list as this page knows it: its own last write, until the
    // project is read again.
    const known = () => {
      const w = reviewWritten.current;
      return w && w.project === projectRef.current
        ? w.value
        : storedConfig(projectRef.current, PLAID_NAMESPACE, REVIEW_KEY);
    };
    // The stored list with every mark not yet stored over it, expecting the
    // list to be what it was built on. The marks it carried are stored once
    // it lands, unless their row was clicked again meanwhile.
    const write = async (stored) => {
      let next = stored;
      const carried = [...pendingReview.current].map(([id, on]) => [
        id,
        on,
        reviewMarks.current.get(id),
      ]);
      for (const [id, on] of carried) next = withReviewedUser(next, id, on);
      await client.projects.setConfig(
        projectId,
        PLAID_NAMESPACE,
        REVIEW_KEY,
        next,
        'Change whose work is reviewed',
        {
          expected: stored,
        },
      );
      reviewWritten.current = { project: projectRef.current, value: next };
      for (const [id, on, click] of carried) {
        if (reviewMarks.current.get(id) !== click) continue;
        pendingReview.current = withEntry(pendingReview.current, id, undefined);
        landedReview.current = withEntry(landedReview.current, id, on);
      }
    };
    const send = async () => {
      try {
        try {
          await write(known());
        } catch (err) {
          // Someone else saved the list since: the marks go over theirs.
          if (!isConfigConflict(err)) throw err;
          const fresh = await client.projects.get(projectId);
          await write(storedConfig(fresh, PLAID_NAMESPACE, REVIEW_KEY));
        }
      } catch (err) {
        console.error('Error updating review:', err);
        // A later click on this row is still shown and still to be sent.
        if (reviewMarks.current.get(userId) === mark) showReview(userId, undefined);
        notifyError(err, t('Failed to update review'));
        return;
      }
      await refetch();
    };
    reviewTail.current = reviewTail.current.then(send);
  };

  const reviewedShown = (m) =>
    shownReview.has(m.id)
      ? shownReview.get(m.id)
      : isReviewed(project, m.id, { isAdmin: m.isAdmin });

  const columns = [
    {
      key: 'user',
      label: t('User'),
      sort: (m) => (m.displayName || '').toLowerCase(),
      render: (m) => (
        <div className="flex items-center gap-2">
          <UserAvatar
            client={client}
            userId={m.id}
            displayName={m.displayName}
            avatarHash={m.avatarHash}
            className="h-7 w-7"
          />
          {/* A floor for the name: on a phone the table scrolls sideways in
              its own box rather than squeezing the name a letter a line. */}
          <div className="min-w-[10rem] [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium">{m.displayName}</span>
              {m.isAdmin && (
                <Badge variant="secondary" className="shrink-0 [overflow-wrap:normal]">
                  {t('Admin')}
                </Badge>
              )}
            </div>
            <span className="text-xs text-muted-foreground">{m.id}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'role',
      label: t('Project role'),
      sort: (m) => ROLE_RANK[m.role] ?? ROLE_RANK.none,
      render: (m) => (
        <>
          <Select
            value={m.role}
            onValueChange={(v) => setRole(m.id, v)}
            disabled={m.id === currentUser?.id || sendingRole.has(m.id)}
          >
            <SelectTrigger
              className="h-8 w-36"
              aria-label={t('{name} project role', { name: m.displayName })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {roleOptions.map((o) => (
                <SelectItem key={o.value} value={o.value} hint={o.hint && t(o.hint)}>
                  {t(o.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {m.id === currentUser?.id && (
            <p className="mt-0.5 text-xs text-muted-foreground">{t('Your own access')}</p>
          )}
        </>
      ),
    },
    {
      key: 'review',
      label: (
        <span
          title={t('Their annotations are marked as contributed until a verifier confirms them')}
        >
          {t('Review work')}
        </span>
      ),
      // The stored mark, not the box: a toggle in flight would otherwise move
      // the row out from under the click that made it.
      sort: (m) => (isReviewed(project, m.id, { isAdmin: m.isAdmin }) ? 0 : 1),
      render: (m) => (
        <input
          type="checkbox"
          className="h-4 w-4 cursor-pointer accent-primary disabled:cursor-not-allowed"
          aria-label={t("Review {name}'s work", { name: m.displayName })}
          checked={reviewedShown(m)}
          disabled={reviewedByRole(m)}
          title={
            reviewedByRole(m)
              ? t('Every {role} is reviewed in this project', {
                  role: projectRole(project, m.id, { isAdmin: m.isAdmin }),
                })
              : undefined
          }
          onChange={(e) => setReviewed(m.id, e.target.checked)}
        />
      ),
    },
    ...(renderActions
      ? [{ key: 'actions', label: '', headerClassName: 'w-12', render: renderActions }]
      : []),
  ];

  return (
    <div>
      <div className="flex items-center justify-between gap-2 pb-3">
        <h2 className={TYPE.card}>{t('Members')}</h2>
        {headerAction}
      </div>

      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(m) => m.id}
        id="project-members"
        scope={projectId}
        defaultSort={{ key: 'user', dir: 'asc' }}
        countLabel={(v) => t('{total} {n, plural, one {member} other {members}}', v)}
        noMatch={t('No members match.')}
        loading={membersLoading}
        empty={t('No one has been granted access yet. Use “Add a user” below.')}
      />
    </div>
  );
};
