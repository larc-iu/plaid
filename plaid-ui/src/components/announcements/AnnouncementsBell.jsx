import { useState } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.jsx';
import { t } from '../../lib/i18n.js';
import { notifyError } from '../../lib/notify.js';
import { NotificationItem } from '../notifications/NotificationItem.jsx';
import { noticeText } from '../notifications/notificationKinds.js';

// The bell in the header band, and the panel it opens: one list, newest
// first, of the reader's own notifications and the server's current
// announcements together, every row drawn the same way.
//
// `notifications` is the shell's `useNotifications` and `announcements` its
// `useAnnouncements`. The dot is lit while any row is unread. Opening the
// panel reads both again and marks nothing read. A row is read when it is
// clicked or its link followed, and every row by Mark all read, which marks
// each source on its own and says once if either refused.

const at = (iso) => Date.parse(iso) || 0;

export function AnnouncementsBell({ announcements, notifications }) {
  const [open, setOpen] = useState(false);

  // Both kinds as one row shape, newest first. Ties keep notifications first.
  const entries = [
    ...notifications.items.map((n) => ({
      key: `n:${n.id}`,
      ...noticeText(n),
      markdown: false,
      projectName: n.projectName,
      link: n.link,
      createdAt: n.createdAt,
      read: n.read,
      markRead: () => notifications.markRead(n.id),
    })),
    ...announcements.items.map((a) => ({
      key: `a:${a.id}`,
      title: a.title,
      body: a.body,
      markdown: true,
      projectName: null,
      link: null,
      createdAt: a.createdAt,
      read: a.read,
      markRead: () => announcements.markRead([a.id]),
    })),
  ].sort((x, y) => at(y.createdAt) - at(x.createdAt));

  const unread = entries.some((e) => !e.read);
  const failed = notifications.failed || announcements.failed;

  const markAllRead = async () => {
    const unreadPosts = announcements.items.filter((a) => !a.read).map((a) => a.id);
    const errors = await Promise.all([
      notifications.items.some((n) => !n.read) ? notifications.markAllRead() : null,
      announcements.markRead(unreadPosts),
    ]);
    const err = errors.find(Boolean);
    if (err) notifyError(err, t('Failed to mark all read'));
  };

  const onOpenChange = (next) => {
    setOpen(next);
    if (next) {
      announcements.refresh();
      notifications.refresh();
    }
  };

  return (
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
      <PopoverContent
        align="end"
        aria-labelledby="bell-feed"
        className="flex w-96 max-w-[calc(100vw-2rem)] flex-col p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
          <h2 id="bell-feed" className="py-1 text-sm font-semibold">
            {t('Notifications')}
          </h2>
          {unread && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={markAllRead}
            >
              {t('Mark all read')}
            </Button>
          )}
        </div>
        <div className="max-h-[70vh] overflow-y-auto p-1">
          {entries.length > 0 && (
            <ul aria-labelledby="bell-feed" className="flex flex-col gap-1">
              {entries.map((e) => (
                <NotificationItem key={e.key} entry={e} onFollow={() => setOpen(false)} />
              ))}
            </ul>
          )}
          {(failed || entries.length === 0) && (
            <p className="px-3 py-3 text-sm text-muted-foreground">
              {failed
                ? entries.length
                  ? t('Not all loaded.')
                  : t('Not loaded.')
                : t('No notifications.')}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
