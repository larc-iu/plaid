import { Fragment, useContext, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { t, tx } from '@ui/lib/i18n.js';
import { entryIdsIn } from '@/search/index.js';
import { EntryName } from './EntryName.jsx';
import { readEntryNames } from './entryNames.js';

// The names being read, so that several patterns on one screen read them once.
const reading = new WeakMap();
const namesOf = (client, project, projectId) => {
  if (!reading.has(client)) reading.set(client, new Map());
  const held = reading.get(client);
  const id = project?.id ?? projectId;
  if (!held.has(id)) {
    const read = async () =>
      readEntryNames(client, project ?? (await client.projects.get(projectId)));
    held.set(
      id,
      read().finally(() => held.delete(id)),
    );
  }
  return held.get(id);
};

/**
 * The entries a pattern names by id, as they go by now, on a line under it.
 * Nothing for a pattern that names none. The project is `project`, or the one
 * with `projectId`, and `client` the signed-in person's unless given. They are
 * read again with every new `since` (the result a search answered with) and
 * when the person comes back to the window, since the lexicon is another screen.
 */
export const PatternEntries = ({
  pattern,
  project = null,
  projectId = null,
  client = null,
  since = null,
}) => {
  const auth = useContext(AuthContext);
  const reader = client ?? auth?.client ?? null;
  const ids = useMemo(() => entryIdsIn(pattern), [pattern]);
  const wanted = ids.join(' ');
  const [names, setNames] = useState(null);
  useEffect(() => {
    if (!wanted || !reader) return undefined;
    let live = true;
    const read = () =>
      namesOf(reader, project, projectId).then(
        (found) => live && setNames(found),
        (err) => console.error('Failed to read the entries of a pattern:', err),
      );
    const back = () => document.visibilityState === 'visible' && read();
    read();
    document.addEventListener('visibilitychange', back);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', back);
    };
  }, [wanted, reader, project, projectId, since]);

  if (!ids.length || !names) return null;
  const entries = ids.map((id, i) => {
    const entry = names.get(id);
    return (
      <Fragment key={id}>
        {i > 0 && ' · '}
        {entry ? <EntryName entry={entry} /> : t('Unknown entry')}
      </Fragment>
    );
  });
  return (
    <p className="text-xs text-muted-foreground" data-pattern-entries>
      {ids.length > 1 ? tx('Entries: {entries}', { entries }) : tx('Entry: {entries}', { entries })}
    </p>
  );
};
