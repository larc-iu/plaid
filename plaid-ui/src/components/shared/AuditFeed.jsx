import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from './data-table.jsx';
import { timeAgo, fullTimestamp } from '../../lib/formatTime.js';
import { notifyError } from '../../lib/notify.js';
import { humanizeError } from '../../lib/errors.js';
import { useLatestCall } from '../../hooks/useLatestCall.js';
import { readableDescription, operationKindLabel } from '../../lib/auditText.js';
import { IsolatedLabel } from './IsolatedLabel.jsx';
import { KindChip } from './HistoryDrawer.jsx';
import { compareNames, textIncludes } from '../../domain/collation.js';
import { t } from '../../lib/i18n.js';

// A paged audit feed. `fetchPage({cursor, limit})` returns the server's
// `{entries, nextCursor}` newest-first, and this holds what has been loaded so
// far: the table sorts and filters it, and Next page past the last loaded
// page asks the server for the next chunk.
//
// A window's worth of history is unbounded, so it is never all pulled at once.
// Sorting and searching act on what is LOADED, the same scope for both, which
// is why the default order matches the server's.

const CHUNK = 200;

// Documents named on one row of the Where column before the rest are counted.
const WHERE_DOCS = 3;

// A unit's label, best available: the operation group's own message ("Confirm
// word analysis"), else the first operation's description, else its type.
const entryLabel = (entry) => {
  if (entry.message) return entry.message;
  const head = entry.ops?.[0];
  return readableDescription(head?.description) || head?.type || t('Change');
};

// How many writes an entry has. A feed reads each entry with only its first
// operation (`opsLimit: 1`), and `opCount` says how many it has.
const writes = (entry) => entry.opCount ?? entry.ops?.length ?? 0;

const placeOf = (entry) => entry.documents?.[0] || entry.projects?.[0] || null;

// `projectHref` and `documentHref` build the "Where" column's links. The apps
// route differently: plaid-igt opens a document at `/projects/:p/documents/:d`,
// plaid-ud at `.../annotate`, and a feed that hardcoded either would send half
// its readers to a 404. Both are REQUIRED, with no default: a feed whose Where
// column silently stopped linking is the kind of loss nobody reports, so a
// caller that forgets one is loud in development, the way the package's other
// app-supplied facts are. Return null FROM a builder to render that one name as
// plain text. A builder answers a route in the app (a string) or `{ href }`, a
// page in another app, which is a full page load and so a plain anchor.
const assertHrefBuilders = ({ projectHref, documentHref }) => {
  const missing = [
    typeof projectHref === 'function' ? null : 'projectHref',
    typeof documentHref === 'function' ? null : 'documentHref',
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`AuditFeed needs href builders from the app: ${missing.join(', ')}.`);
  }
};

const PlaceLink = ({ href, children }) =>
  typeof href === 'string' ? (
    <Link to={href} className="hover:underline">
      {children}
    </Link>
  ) : (
    <a href={href.href} className="hover:underline">
      {children}
    </a>
  );

export const AuditFeed = ({
  fetchPage,
  showUser = false,
  title,
  empty = t('Nothing yet.'),
  resetKey,
  id,
  scope,
  projectHref,
  documentHref,
}) => {
  if (import.meta.env.DEV) assertHrefBuilders({ projectHref, documentHref });
  const [entries, setEntries] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const begin = useLatestCall();

  const load = useCallback(async () => {
    // Re-scoping starts a second read without ending the first, and the feed
    // for the scope just left can answer last.
    const isCurrent = begin();
    setLoading(true);
    // The rows and the cursor on screen are the PREVIOUS scope's. Clearing them
    // here is what stops Next page fetching that scope's next page into this
    // one while the first page of this one is still out.
    setEntries([]);
    setCursor(null);
    // Both reads share one counter, so a re-scope while an older page is out
    // makes that page stale and its `finally` skips the flag it set. Nothing
    // else ever clears it, and Next page then stays disabled for the life of
    // the mount.
    setLoadingMore(false);
    try {
      const page = await fetchPage({ limit: CHUNK });
      if (!isCurrent()) return;
      setEntries(page.entries || []);
      setCursor(page.nextCursor || null);
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Error loading the audit feed:', err);
      notifyError(humanizeError(err), t('Failed to load the recent changes'));
      setEntries([]);
      setCursor(null);
    } finally {
      if (isCurrent()) setLoading(false);
    }
    // `resetKey` is what re-scopes the feed (the window, the project). The
    // fetcher is a fresh closure on every render, so it cannot be the dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, begin]);

  useEffect(() => {
    load();
  }, [load]);

  // Resolves true once the next chunk is in, so the pager turns onto it.
  const loadOlder = async () => {
    if (!cursor) return false;
    // A re-scope while this is out drops the page rather than appending it.
    const isCurrent = begin();
    setLoadingMore(true);
    try {
      const page = await fetchPage({ limit: CHUNK, cursor });
      if (!isCurrent()) return false;
      setEntries((prev) => [...prev, ...(page.entries || [])]);
      setCursor(page.nextCursor || null);
      return true;
    } catch (err) {
      if (!isCurrent()) return false;
      notifyError(humanizeError(err), t('Failed to load the older changes'));
      return false;
    } finally {
      if (isCurrent()) setLoadingMore(false);
    }
  };

  const columns = [
    {
      key: 'time',
      label: t('Time'),
      sort: (e) => (e.time ? new Date(e.time).getTime() : null),
      className: 'whitespace-nowrap text-muted-foreground',
      render: (e) => <span title={fullTimestamp(e.time)}>{timeAgo(e.time)}</span>,
    },
    ...(showUser
      ? [
          {
            key: 'user',
            label: t('Person'),
            // A name reads as one unit: the Change and Where columns wrap first.
            className: 'whitespace-nowrap',
            sort: (e) => (e.user?.displayName || e.user?.id || '').toLowerCase(),
            render: (e) => e.user?.displayName || e.user?.id || '—',
          },
        ]
      : []),
    {
      key: 'change',
      label: t('Change'),
      sort: (e) => entryLabel(e).toLowerCase(),
      render: (e) => (
        <>
          <KindChip kind={e.kind} />
          <IsolatedLabel label={entryLabel(e)} />
        </>
      ),
    },
    {
      key: 'where',
      label: t('Place'),
      // A document's or a project's name, in number order (compareNames).
      sort: (e) => placeOf(e)?.name || '',
      compare: compareNames,
      className: 'text-muted-foreground',
      render: (e) => {
        const project = e.projects?.[0];
        // EVERY document, not the first. One corpus-wide respell touched three
        // and the feed named one, so a maintainer asking what changed in the
        // other two was told nothing had. Three at most on the row, the rest
        // counted, all of them in the title.
        const documents = e.documents || [];
        if (documents.length && project) {
          const shown = documents.slice(0, WHERE_DOCS);
          const rest = documents.length - shown.length;
          return (
            <span title={rest > 0 ? documents.map((d) => d.name).join(', ') : undefined}>
              {shown.map((document, i) => {
                const href = documentHref(document, project);
                return (
                  <Fragment key={document.id}>
                    {i > 0 && ', '}
                    {href ? <PlaceLink href={href}>{document.name}</PlaceLink> : document.name}
                  </Fragment>
                );
              })}
              {rest > 0 && ` ${t('+{n, number} more', { n: rest })}`}
            </span>
          );
        }
        if (project) {
          const href = projectHref(project);
          return href ? <PlaceLink href={href}>{project.name}</PlaceLink> : project.name;
        }
        return '';
      },
    },
    {
      key: 'detail',
      label: '',
      align: 'right',
      className: 'text-xs text-muted-foreground tabular-nums',
      render: (e) => (
        <>
          {e.apiToken ? e.apiToken.name : ''}
          {writes(e) > 1
            ? ` ${t('{n, plural, one {# write} other {# writes}}', { n: writes(e) })}`
            : ''}
        </>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-2">
      <DataTable
        title={title}
        rows={entries}
        columns={columns}
        rowKey={(e) => e.id}
        id={id}
        scope={scope}
        defaultSort={{ key: 'time', dir: 'desc' }}
        search={{
          placeholder: t('Search changes…'),
          match: (e, q) =>
            [
              entryLabel(e),
              operationKindLabel(e.kind),
              e.user?.displayName,
              e.user?.id,
              ...(e.documents || []).map((d) => d.name),
              ...(e.projects || []).map((p) => p.name),
            ].some((v) => v && textIncludes(v, q)),
        }}
        countLabel={(v) => t('{total} {n, plural, one {change} other {changes}}', v)}
        noMatch={t('No changes match.')}
        empty={empty}
        loading={loading}
        more={cursor && !loading ? { load: loadOlder, loading: loadingMore } : undefined}
      />
    </div>
  );
};
