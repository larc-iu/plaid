import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../ui/button.jsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog.jsx';
import { Loading } from '../shared/Loading.jsx';
import { TALL_LIST_PAGE_SIZE } from '../../hooks/usePagedList.js';
import { humanizeError } from '../../lib/errors.js';
import { notifyError } from '../../lib/notify.js';
import { t } from '../../lib/i18n.js';
import { AnnouncementItem } from './AnnouncementItem.jsx';
import { isCurrent } from './useAnnouncements.js';

// Every announcement the server holds, expired ones too, newest first, a page
// at a time. Read afresh each time it opens. It marks nothing read: the bell's
// panel is where the current ones are read.
export function AllAnnouncementsDialog({ client, open, onOpenChange }) {
  const [entries, setEntries] = useState([]);
  // When the list was read, which is what an expiry is judged against.
  const [readAt, setReadAt] = useState(0);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // The read still wanted: one started for an earlier opening is dropped.
  const wanted = useRef(0);

  const load = useCallback(
    async (from) => {
      const ticket = ++wanted.current;
      setLoading(true);
      try {
        const page = await client.announcements.listPage({
          includeExpired: true,
          limit: TALL_LIST_PAGE_SIZE,
          cursor: from ?? undefined,
        });
        if (ticket !== wanted.current) return;
        setEntries((prev) => (from ? [...prev, ...page.entries] : page.entries));
        setCursor(page.nextCursor ?? null);
        setReadAt(Date.now());
        setFailed(false);
      } catch (err) {
        if (ticket !== wanted.current) return;
        setFailed(true);
        notifyError(humanizeError(err), t('Failed to load the announcements'));
      } finally {
        if (ticket === wanted.current) setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    if (!open) return;
    setEntries([]);
    setCursor(null);
    load(null);
  }, [open, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('All announcements')}</DialogTitle>
        </DialogHeader>
        {entries.length > 0 ? (
          <div className="flex flex-col divide-y">
            {entries.map((a) => (
              <AnnouncementItem key={a.id} announcement={a} expired={!isCurrent(a, readAt)} />
            ))}
          </div>
        ) : loading ? (
          <Loading />
        ) : (
          <p className="text-sm text-muted-foreground">
            {failed ? t('Not loaded.') : t('No announcements.')}
          </p>
        )}
        {cursor && (
          <div className="flex justify-center">
            <Button variant="outline" size="sm" disabled={loading} onClick={() => load(cursor)}>
              {t('Show more')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
