import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// What the server's admins posted to every user, as the shell's bell and the
// important dialog read it.
//
// Read once when the shell mounts for a signed-in user and again on `refresh`
// (the bell calls it when its panel opens). Nothing polls and nothing pushes:
// a new announcement is seen on the next of those reads.
//
// Marking read is optimistic. The ids are read on this page at once, and the
// server is told after. A later read that still says unread (the mark has not
// landed yet) does not bring one back, since the page's own marks win.

/** Whether an announcement is still current at `now` (ms): no expiry, or one still ahead. */
export const isCurrent = (a, now) => !a.expiresAt || Date.parse(a.expiresAt) > now;

export function useAnnouncements(client) {
  // The list as last read, and when: an announcement's expiry is judged
  // against the time of the read.
  const [read, setRead] = useState({ rows: [], at: 0 });
  const [failed, setFailed] = useState(false);
  const [readHere, setReadHere] = useState(() => new Set());
  // The read still wanted: an older one that answers last is dropped.
  const wanted = useRef(0);

  const refresh = useCallback(async () => {
    if (!client?.announcements) return;
    const ticket = ++wanted.current;
    try {
      const list = await client.announcements.list();
      if (ticket !== wanted.current) return;
      setRead({ rows: list || [], at: Date.now() });
      setFailed(false);
    } catch (err) {
      if (ticket !== wanted.current) return;
      console.error('Error loading announcements:', err); // i18n-ignore: for developers
      setFailed(true);
    }
  }, [client]);

  // A new login is a new reader: nothing read on the page before carries over.
  useEffect(() => {
    setRead((prev) => (prev.rows.length ? { rows: [], at: 0 } : prev));
    setReadHere((prev) => (prev.size ? new Set() : prev));
    refresh();
  }, [refresh]);

  const markRead = useCallback(
    (ids) => {
      if (!ids.length) return;
      setReadHere((prev) => new Set([...prev, ...ids]));
      for (const id of ids) {
        // Quiet: a mark refused (one deleted since, say) is nothing the
        // reader can act on. It is unread again on the next load.
        client.announcements.markRead(id).catch((err) => {
          console.error('Error marking an announcement read:', err); // i18n-ignore: for developers
        });
      }
    },
    [client],
  );

  // Newest first, as the server sends them, and only the current ones: one
  // that expired while the page was open goes with the next read.
  const items = useMemo(
    () =>
      read.rows
        .filter((a) => isCurrent(a, read.at))
        .map((a) => (!a.read && readHere.has(a.id) ? { ...a, read: true } : a)),
    [read, readHere],
  );

  return { items, failed, refresh, markRead };
}
