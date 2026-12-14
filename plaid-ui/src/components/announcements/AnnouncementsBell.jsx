import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.jsx';
import { t } from '../../lib/i18n.js';
import { AnnouncementItem } from './AnnouncementItem.jsx';
import { AllAnnouncementsDialog } from './AllAnnouncementsDialog.jsx';
import { NotificationItem } from '../notifications/NotificationItem.jsx';

// The bell in the header band, and the panel it opens: the reader's own
// notifications first, then the server's announcements.
//
// `notifications` is the shell's `useNotifications` and `announcements` its
// `useAnnouncements`. The dot says the reader has a notification or a
// current announcement not yet read. Opening the panel reads both lists
// again. A notification stays unread until its row is followed or Mark all
// read is pressed. The announcements the panel shows are marked read as it
// opens, and what was unread when shown stays drawn as new until the panel
// closes, so the reader can see which they are.
export function AnnouncementsBell({ client, announcements, notifications }) {
  const { items, failed, refresh, markRead } = announcements;
  const [open, setOpen] = useState(false);
  const [allOpen, setAllOpen] = useState(false);
  const [shownUnread, setShownUnread] = useState(() => new Set());
  const notices = notifications.items;
  const noticesUnread = notices.some((n) => !n.read);
  const unread = noticesUnread || items.some((a) => !a.read);

  // While the panel is open, whatever unread it shows is read, including one
  // that the read on opening brought in.
  useEffect(() => {
    if (!open) return;
    const ids = items.filter((a) => !a.read).map((a) => a.id);
    if (!ids.length) return;
    setShownUnread((prev) => new Set([...prev, ...ids]));
    markRead(ids);
  }, [open, items, markRead]);

  const onOpenChange = (next) => {
    setOpen(next);
    if (next) {
      setShownUnread(new Set());
      refresh();
      notifications.refresh();
    }
  };

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="relative"
            aria-label={unread ? t('Notifications, unread') : t('Notifications')}
            title={t('Notifications')}
          >
            <Bell className="h-4 w-4" />
            {unread && (
              <span
                data-testid="bell-unread"
                aria-hidden
                className="absolute right-2 top-2 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
              />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="flex w-96 max-w-[calc(100vw-2rem)] flex-col p-0">
          <div className="max-h-[70vh] overflow-y-auto">
            <section aria-labelledby="bell-notifications">
              <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
                <h2 id="bell-notifications" className="py-1 text-sm font-semibold">
                  {t('Notifications')}
                </h2>
                {noticesUnread && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => notifications.markAllRead()}
                  >
                    {t('Mark all read')}
                  </Button>
                )}
              </div>
              <div className="p-1">
                {notices.length ? (
                  <ul className="flex flex-col gap-1">
                    {notices.map((n) => (
                      <NotificationItem
                        key={n.id}
                        notification={n}
                        onRead={notifications.markRead}
                        onFollow={() => setOpen(false)}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="px-3 py-3 text-sm text-muted-foreground">
                    {notifications.failed ? t('Not loaded.') : t('No notifications.')}
                  </p>
                )}
              </div>
            </section>
            <section aria-labelledby="bell-announcements">
              <h2 id="bell-announcements" className="border-y px-4 py-3 text-sm font-semibold">
                {t('Announcements')}
              </h2>
              <div className="p-1">
                {items.length ? (
                  <div className="flex flex-col gap-1">
                    {items.map((a) => (
                      <AnnouncementItem
                        key={a.id}
                        announcement={a}
                        unread={shownUnread.has(a.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="px-3 py-3 text-sm text-muted-foreground">
                    {failed ? t('Not loaded.') : t('No announcements.')}
                  </p>
                )}
              </div>
            </section>
          </div>
          <div className="border-t p-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => {
                setOpen(false);
                setAllOpen(true);
              }}
            >
              {t('All announcements')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <AllAnnouncementsDialog client={client} open={allOpen} onOpenChange={setAllOpen} />
    </>
  );
}
