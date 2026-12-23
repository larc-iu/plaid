import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyError } from '../../lib/notify.js';
import { humanizeError } from '../../lib/errors.js';
import { t } from '../../lib/i18n.js';
import { deleteConversation, jobFor, readMetas, renameConversation, upsert } from './jobs.js';

// The saved conversations behind whichever surface is showing one: the rows,
// how wide the read reaches, the names of the other projects a row may belong
// to, and deleting one.
//
// It also builds the `store` the record layer takes, since everything here is
// a read or a write through it and the chat needs the same one.
export const useConversationList = ({ client, userId, app, projectId, onRemoved }) => {
  // Everything the record layer needs, in one object: which app's keys to
  // write under, whose store, and which project.
  const store = useMemo(
    () => ({ client, userId, app, projectId }),
    [client, userId, app, projectId],
  );
  const [rows, setRows] = useState([]); // sidebar metas, newest first
  const [loading, setLoading] = useState(true);
  // Whether a read has actually SUCCEEDED. A failed one leaves the rows empty,
  // which is indistinguishable from a user with no conversations, and one
  // caller (the sweep for files left behind by a failed send) would read that
  // as "nothing here is live" and delete what it found.
  const [loaded, setLoaded] = useState(false);
  // Whether the list reaches past this project. Off by default, so nothing
  // changes for a reader who never asks: the common case is looking for a
  // thread about what is in front of them. On, for the reader who knows they
  // discussed something and not which project it was in.
  const [allProjects, setAllProjects] = useState(false);
  const [projectNames, setProjectNames] = useState(new Map());

  // Answers the rows, or null when they could not be read or another read (of
  // the next project, or a wider one) was asked for meanwhile: only the latest
  // one is the list.
  const readSeq = useRef(0);
  const reload = useCallback(async () => {
    if (!store.userId) return [];
    const seq = ++readSeq.current;
    setLoading(true);
    try {
      const metas = await readMetas(store, { allProjects });
      if (seq !== readSeq.current) return null;
      setRows(metas);
      setLoaded(true);
      return metas;
    } catch (e) {
      if (seq !== readSeq.current) return null;
      console.error('[Assistant] could not load conversations', e);
      notifyError(humanizeError(e, t('Failed to load past conversations.')));
      return null;
    } finally {
      if (seq === readSeq.current) setLoading(false);
    }
  }, [store, allProjects]);

  // The names of the OTHER projects a listed conversation belongs to. Asked for
  // only once the reader widens the list, because it is a call this screen has
  // no other reason to make.
  useEffect(() => {
    if (!allProjects || !client) return undefined;
    let alive = true;
    client.projects
      .list()
      .then((all) => {
        if (alive) setProjectNames(new Map((all || []).map((pr) => [pr.id, pr.name])));
      })
      .catch(() => {
        // Without the names a row still lists and still links. It just cannot
        // say which project it is in, which is better than not listing it.
        if (alive) setProjectNames(new Map());
      });
    return () => {
      alive = false;
    };
  }, [allProjects, client]);

  // An entry after a write, back in its place in the list.
  const applyMeta = useCallback((meta) => setRows(upsert(meta)), []);
  // A row whose conversation is gone (deleted elsewhere), taken out.
  const forget = useCallback((id) => setRows((prev) => prev.filter((m) => m.id !== id)), []);

  const removedRef = useRef(onRemoved);
  removedRef.current = onRemoved;

  // `m` is the WHOLE row, because a row from another project is deleted under
  // that project's keys and only the row knows which. The row goes at once,
  // and comes back if the delete is turned down.
  const remove = useCallback(
    async (m, { tab = null } = {}) => {
      const j = jobFor(m.id);
      if (j && j.kind === 'apply') {
        notifyError(t('That conversation is still applying changes. Delete it once they finish.'));
        return;
      }
      setRows((prev) => prev.filter((row) => row.id !== m.id));
      try {
        await deleteConversation(store, m, { tab });
        removedRef.current?.(m.id);
      } catch (e) {
        setRows(upsert(m));
        notifyError(
          e?.refused ? e.message : humanizeError(e, t('Failed to delete the conversation.')),
        );
      }
    },
    [store],
  );

  // A conversation's name, shown at once and asked of an assistant on the
  // row's own project.
  const rename = useCallback(
    async (m, title, { tab = null } = {}) => {
      const name = (title || '').replace(/\s+/g, ' ').trim();
      if (!name || name === m.title) return;
      setRows(upsert({ ...m, title: name }));
      try {
        const result = await renameConversation(store, m, name, { tab });
        const { meta } = result;
        if (result?.kind === 'refused') {
          if (result.why === 'gone') setRows((prev) => prev.filter((row) => row.id !== m.id));
          else setRows(upsert(m));
          notifyError(result.message);
        } else if (meta) {
          setRows(upsert(meta));
        }
      } catch (e) {
        setRows(upsert(m));
        notifyError(humanizeError(e, t('Failed to rename the conversation.')));
      }
    },
    [store],
  );

  return {
    store,
    rows,
    loading,
    loaded,
    allProjects,
    setAllProjects,
    projectNames,
    reload,
    applyMeta,
    forget,
    remove,
    rename,
  };
};
