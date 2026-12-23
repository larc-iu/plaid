import { Badge } from '../ui/badge';
import { SearchInput, ListHint } from './list-search';
import { UserAvatar } from './UserAvatar';
import { Loading } from './Loading.jsx';
import { USER_SEARCH_LIMIT } from '../../hooks/useUserSearch.js';
import { t } from '../../lib/i18n.js';

// The search box and its results wherever someone is picked out of the user
// directory to be added. `search` is a useUserSearch, and `renderAction(u)`
// is the control that adds the person on that row.
export const UserSearch = ({ client, search, renderAction }) => {
  const { query, setQuery, debounced, active, activate, results, loading, denied, failed, capped } =
    search;
  return (
    <div className="flex flex-col gap-2">
      <SearchInput
        ref={search.inputRef}
        placeholder={t('Search users by name…')}
        value={query}
        onChange={setQuery}
        onFocus={activate}
      />

      {denied ? (
        <p className="py-1 text-sm text-muted-foreground">
          {t(
            'You cannot browse the user directory. Only an administrator or a project maintainer can add users here.',
          )}
        </p>
      ) : (
        active &&
        // Typed and not yet searched: no answer for the box as it reads is
        // in, so "No matching users." for the text before it is not said.
        (loading || (results.length === 0 && query !== debounced) ? (
          <Loading className="px-0 py-1" />
        ) : failed ? (
          <p role="alert" className="py-1 text-sm text-destructive">
            {t('Failed to search the user directory.')}
          </p>
        ) : results.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">
            {debounced ? t('No matching users.') : t('No other users to add.')}
          </p>
        ) : (
          <div className="flex flex-col">
            {results.map((u, i) => (
              <div
                key={u.id}
                className={`flex items-center justify-between gap-2 py-2 ${i ? 'border-t' : ''}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <UserAvatar
                    client={client}
                    userId={u.id}
                    displayName={u.displayName}
                    avatarHash={u.avatarHash}
                    className="h-7 w-7"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{u.displayName}</span>
                      {u.isAdmin && <Badge variant="secondary">{t('Admin')}</Badge>}
                    </div>
                    <span className="block truncate text-xs text-muted-foreground">{u.id}</span>
                  </div>
                </div>
                {renderAction(u)}
              </div>
            ))}
          </div>
        ))
      )}

      {/* Outside the branch above: a capped search whose whole page was
          filtered out as people already on the list shows the empty message,
          and that is the case most in need of saying the list was cut. */}
      {!denied && active && !loading && capped && (
        <ListHint className="pt-2">
          {t('Showing the first {n} matches. Keep typing to narrow the list.', {
            n: USER_SEARCH_LIMIT,
          })}
        </ListHint>
      )}
    </div>
  );
};
