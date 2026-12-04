import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.jsx';
import { t } from '../../lib/i18n.js';
import { AnnouncementItem } from './AnnouncementItem.jsx';
import { AllAnnouncementsDialog } from './AllAnnouncementsDialog.jsx';

// The bell in the header band, and the panel it opens.
//
// `announcements` is the shell's `useAnnouncements`. The dot says the reader
// has a current announcement not yet read. Opening the panel reads the list
// again and marks what it shows read, and what was unread when shown stays
// drawn as new until the panel closes, so the reader can see which they are.
export function AnnouncementsBell({ client, announcements }) {
  const { items, failed, refresh, markRead } = announcements;
  const [open, setOpen] = useState(false);
  const [allOpen, setAllOpen] = useState(false);
  const [shownUnread, setShownUnread] = useState(() => new Set());
  const unread = items.some((a) => !a.read);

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
            aria-label={unread ? t('Announcements, unread') : t('Announcements')}
            title={t('Announcements')}
          >
            <Bell className="h-4 w-4" />
            {unread && (
              <span
                data-testid="announcements-unread"
                aria-hidden
                className="absolute right-2 top-2 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
              />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="flex w-96 max-w-[calc(100vw-2rem)] flex-col p-0">
          <h2 className="border-b px-4 py-3 text-sm font-semibold">{t('Announcements')}</h2>
          <div className="max-h-[60vh] overflow-y-auto p-1">
            {items.length ? (
              <div className="flex flex-col gap-1">
                {items.map((a) => (
                  <AnnouncementItem key={a.id} announcement={a} unread={shownUnread.has(a.id)} />
                ))}
              </div>
            ) : (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                {failed ? t('Not loaded.') : t('No announcements.')}
              </p>
            )}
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
