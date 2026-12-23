import { useCallback, useEffect, useMemo, useState } from 'react';
import { DataTable } from './data-table.jsx';
import { UserAvatar } from './UserAvatar.jsx';
import { formatNumber } from '../../lib/formatNumber.js';
import { timeAgo, fullTimestamp } from '../../lib/formatTime.js';
import { notifyError } from '../../lib/notify.js';
import { humanizeError } from '../../lib/errors.js';
import { useLatestCall } from '../../hooks/useLatestCall.js';
import { AuditFeed } from './AuditFeed.jsx';
import { textIncludes } from '../../domain/collation.js';
import { SegmentedControl } from './SegmentedControl.jsx';
import { t, msg } from '../../lib/i18n.js';

// Who has been working, and on what. Two reads: a tally of people, and the
// feed of what happened. `projectId` scopes both to one project, which is what
// the project's own Activity tab passes; without it this is the whole server.
//
// The tally only knows about people who did something, so `roster` (the
// project's members, or the account directory) supplies the other half: who
// was expected and has not appeared.

const WINDOWS = [
  { value: '7', label: msg('Last 7 days') },
  { value: '30', label: msg('Last 30 days') },
  { value: '90', label: msg('Last 90 days') },
  { value: 'all', label: msg('All time') },
];

const peopleCount = (v) => t('{total} {n, plural, one {person} other {people}}', v);

const startFor = (range) =>
  range === 'all' ? undefined : new Date(Date.now() - Number(range) * 86400000).toISOString();

// The last fortnight of daily counts as bars, so steady work reads differently
// from one burst. Scaled to the busiest day shown. `byDay` is a list of
// {date, changes}, not a map: a date used as a key does not survive the
// client's key casing.
const Sparkline = ({ byDay, days = 14 }) => {
  const counts = new Map((byDay || []).map((d) => [d.date, d.changes]));
  const today = new Date();
  const cells = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10);
    cells.push([date, counts.get(date) || 0]);
  }
  const peak = Math.max(1, ...cells.map(([, n]) => n));
  return (
    // One width whatever the window, so the column does not grow to 90 bars'
    // worth and the times beside it line up down the table.
    <div
      className={`flex h-6 w-40 shrink-0 items-end ${days > 30 ? '' : 'gap-px'}`}
      aria-hidden="true"
    >
      {cells.map(([date, n]) => (
        <div
          key={date}
          title={`${date}: ${n}`}
          className="min-w-0 flex-1 bg-primary/70"
          style={{ height: `${n === 0 ? 4 : Math.max(12, (n / peak) * 100)}%` }}
        />
      ))}
    </div>
  );
};

// When each person last made a request of any kind, as a cell. Blank for
// never.
const LastSeenCell = ({ at }) => (
  <span className="whitespace-nowrap" title={fullTimestamp(at)}>
    {timeAgo(at)}
  </span>
);

// The two href builders are AuditFeed's, passed straight through so a mounting
// app names its own routes once. `lastSeen`, a Map of user id to when that
// person last made a request, adds a "Last seen" column to both tables. Only
// the admin view has it: the server gives it to admins alone.
export const ActivityPanel = ({
  client,
  projectId,
  roster,
  lastSeen,
  projectHref,
  documentHref,
}) => {
  const [range, setRange] = useState('30');
  // "all" has no number, and a sparkline needs one: 30 days is as far back as
  // the widest fixed window goes, so it is what "all" draws.
  const sparkDays = range === 'all' ? 30 : Number(range);
  const [tally, setTally] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const begin = useLatestCall();

  const load = useCallback(async () => {
    // One panel serves every project and every window, so the tally for the
    // project just left can land after the one just opened.
    const isCurrent = begin();
    setLoading(true);
    setLoadFailed(false);
    // What is on screen is the last window's, and would stand under this one.
    setTally([]);
    try {
      const rows =
        (await client.audit.tally({ projectId, startTime: startFor(range), daily: true })) || [];
      if (!isCurrent()) return;
      setTally(rows);
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Error loading activity:', err);
      setLoadFailed(true);
      notifyError(humanizeError(err), t('Failed to load the activity'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [client, projectId, range, begin]);

  useEffect(() => {
    load();
  }, [load]);

  const byUser = useMemo(() => {
    const map = new Map();
    tally.forEach((row) => {
      if (row.user?.id) map.set(row.user.id, row);
    });
    return map;
  }, [tally]);

  const quiet = useMemo(() => (roster || []).filter((m) => !byUser.has(m.id)), [roster, byUser]);

  const nameOf = (row) => row.user?.displayName || row.user?.id || '';

  // The busiest person in the window, so the share bars are comparable down
  // the column rather than each filling its own cell.
  const peak = Math.max(1, ...tally.map((r) => r.changes));

  const tallyColumns = [
    {
      key: 'person',
      label: t('Person'),
      sort: (row) => nameOf(row).toLowerCase(),
      render: (row) =>
        row.user?.id ? (
          <div className="flex items-center gap-2">
            <UserAvatar
              client={client}
              userId={row.user.id}
              displayName={row.user.displayName}
              avatarHash={row.user.avatarHash}
              className="h-6 w-6"
            />
            <span className="whitespace-nowrap">{nameOf(row)}</span>
          </div>
        ) : (
          // A change with no user is one the server made itself: an upgrade
          // rewriting stored data, or the first account being set up.
          <span className="text-muted-foreground">{t('Plaid, during an upgrade or setup')}</span>
        ),
    },
    {
      key: 'changes',
      label: t('Changes'),
      sort: (row) => row.changes,
      align: 'right',
      className: 'tabular-nums',
      render: (row) => formatNumber(row.changes),
    },
    {
      key: 'share',
      label: '',
      headerClassName: 'w-40',
      render: (row) => (
        <div className="h-1.5 w-full bg-muted">
          <div className="h-1.5 bg-primary" style={{ width: `${(row.changes / peak) * 100}%` }} />
        </div>
      ),
    },
    // Of those changes, the ones a job or a service made for the person (the
    // tally's `delegatedChanges`). "Changes" stays the total.
    {
      key: 'delegated',
      label: t('By services and jobs'),
      headerClassName: 'whitespace-nowrap',
      sort: (row) => row.delegatedChanges,
      align: 'right',
      className: 'tabular-nums',
      render: (row) => (row.delegatedChanges ? formatNumber(row.delegatedChanges) : ''),
    },
    {
      key: 'documents',
      label: t('Documents'),
      sort: (row) => row.documents,
      align: 'right',
      className: 'tabular-nums',
      render: (row) => formatNumber(row.documents),
    },
    {
      key: 'lastChange',
      label: t('Last change'),
      sort: (row) => (row.lastTs ? new Date(row.lastTs).getTime() : null),
      className: 'text-muted-foreground',
      render: (row) => (
        <div className="flex items-center gap-2" title={fullTimestamp(row.lastTs)}>
          {/* As many days as the window actually covers. Fixed at 14, a
              "Last 7 days" view drew seven bars that were flat by
              construction, which reads as "this person stopped working". */}
          <Sparkline byDay={row.byDay} days={sparkDays} />
          <span className="whitespace-nowrap">{timeAgo(row.lastTs)}</span>
        </div>
      ),
    },
  ];

  const seenAt = (id) => (id && lastSeen?.get(id)) || null;
  const lastSeenColumn = (idOf) => ({
    key: 'lastSeen',
    label: t('Last seen'),
    sort: (r) => {
      const at = seenAt(idOf(r));
      return at ? new Date(at).getTime() : null;
    },
    className: 'text-muted-foreground',
    render: (r) => <LastSeenCell at={seenAt(idOf(r))} />,
  });
  if (lastSeen) tallyColumns.push(lastSeenColumn((row) => row.user?.id));

  const quietColumns = [
    {
      key: 'person',
      label: t('Person'),
      sort: (m) => (m.displayName || m.id).toLowerCase(),
      render: (m) => (
        <div className="flex items-center gap-2">
          <UserAvatar
            client={client}
            userId={m.id}
            displayName={m.displayName}
            avatarHash={m.avatarHash}
            className="h-6 w-6"
          />
          <span className="whitespace-nowrap">{m.displayName || m.id}</span>
        </div>
      ),
    },
    {
      key: 'email',
      label: t('Email'),
      sort: (m) => m.id.toLowerCase(),
      align: 'right',
      className: 'text-muted-foreground',
      render: (m) => m.id,
    },
  ];
  if (lastSeen) quietColumns.push(lastSeenColumn((m) => m.id));

  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl
        label={t('Time window')}
        value={range}
        onChange={setRange}
        options={WINDOWS.map((w) => ({ ...w, label: t(w.label) }))}
        className="self-start"
      />

      <DataTable
        title={t('Recent work')}
        rows={tally}
        columns={tallyColumns}
        rowKey={(row) => row.user?.id || 'system'}
        id="activity-tally"
        scope={projectId}
        defaultSort={{ key: 'changes', dir: 'desc' }}
        search={{
          placeholder: t('Search people…'),
          match: (row, q) => textIncludes(nameOf(row), q),
        }}
        countLabel={peopleCount}
        noMatch={t('No people match.')}
        empty={loadFailed ? t('Not loaded.') : t('Nothing in this window.')}
        loading={loading}
      />

      {/* Who is quiet is known only once the window has been read. */}
      {!loading && !loadFailed && quiet.length > 0 && (
        <DataTable
          title={t('No changes in this window')}
          rows={quiet}
          columns={quietColumns}
          rowKey={(m) => m.id}
          id="activity-quiet"
          scope={projectId}
          defaultSort={{ key: 'person', dir: 'asc' }}
          search={{
            placeholder: t('Search people…'),
            match: (m, q) => textIncludes(m.displayName || m.id, q),
          }}
          countLabel={peopleCount}
          noMatch={t('No people match.')}
        />
      )}

      <AuditFeed
        title={t('Recent changes')}
        id="activity-feed"
        scope={projectId}
        projectHref={projectHref}
        documentHref={documentHref}
        resetKey={`${projectId || 'all'}:${range}`}
        showUser
        empty={t('Nothing in this window.')}
        fetchPage={({ limit, cursor }) => {
          const opts = {
            limit,
            cursor,
            order: 'desc',
            startTime: startFor(range),
            opsLimit: 1,
          };
          return projectId
            ? client.projects.auditPage(projectId, opts)
            : client.audit.listPage(opts);
        }}
      />
    </div>
  );
};
