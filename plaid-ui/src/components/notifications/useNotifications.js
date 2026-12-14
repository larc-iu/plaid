import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// The signed-in person's own notifications, as the shell's bell reads them.
//
// Read once when the shell mounts for a signed-in user, again on `refresh`
// (the bell calls it when its panel opens), and again whenever the tab
// becomes visible. Nothing polls on a timer and nothing pushes. Core keeps each person's 100 newest, so
// one page of that size is all of them.
//
// Marking read is optimistic. The ids are read on this page at once, and the
// server is told after. A later read that still says unread (the mark has not
// landed yet) does not bring one back, since the page's own marks win. A mark
// the server refused is taken back, so the row is drawn unread again at once.

const PAGE = 100;

// A mark resolves to null once the server took it and to the error where it
// did not, and never rejects. One row's mark is quiet: one deleted since, say,
// is nothing the reader can act on. The bell says once when Mark all read
// failed.
const quietly = (err) => {
  console.error('Error marking a notification read:', err); // i18n-ignore: for developers
  return err;
};
const done = () => null;

export function useNotifications(client) {
  const [rows, setRows] = useState([]);
  const [failed, setFailed] = useState(false);
  const [readHere, setReadHere] = useState(() => new Set());
  // The read still wanted: an older one that answers last is dropped.
  const wanted = useRef(0);

  const refresh = useCallback(async () => {
    if (!client?.notifications) return;
    const ticket = ++wanted.current;
    try {
      const page = await client.notifications.listPage({ limit: PAGE });
      if (ticket !== wanted.current) return;
      setRows(page?.entries || []);
      setFailed(false);
    } catch (err) {
      if (ticket !== wanted.current) return;
      console.error('Error loading notifications:', err); // i18n-ignore: for developers
      setFailed(true);
    }
  }, [client]);

  // A new login is a new reader: nothing read on the page before carries over.
  useEffect(() => {
    setRows((prev) => (prev.length ? [] : prev));
    setReadHere((prev) => (prev.size ? new Set() : prev));
    refresh();
  }, [refresh]);

  // A tab left in the background for hours learns what came meanwhile.
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [refresh]);

  // Marks `ids` read on this page, and takes them back if `send` is refused.
  // Resolves once the server has answered, so a link to another app can wait
  // for it before the page goes.
  const mark = useCallback((ids, send) => {
    setReadHere((prev) => new Set([...prev, ...ids]));
    return send().then(done, (err) => {
      setReadHere((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      return quietly(err);
    });
  }, []);

  const markRead = useCallback(
    (id) => mark([id], () => client.notifications.markRead(id)),
    [client, mark],
  );

  // Only the rows still unread here, so a refusal takes back none read before.
  const markAllRead = useCallback(() => {
    const ids = rows.filter((n) => !n.read && !readHere.has(n.id)).map((n) => n.id);
    return mark(ids, () => client.notifications.markAllRead());
  }, [client, rows, readHere, mark]);

  // Newest first, as the server sends them.
  const items = useMemo(
    () => rows.map((n) => (!n.read && readHere.has(n.id) ? { ...n, read: true } : n)),
    [rows, readHere],
  );

  return { items, failed, refresh, markRead, markAllRead };
}
