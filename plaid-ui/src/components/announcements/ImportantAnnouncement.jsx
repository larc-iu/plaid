import { Button } from '../ui/button.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';
import { SafeMarkdown } from '../shared/markdown.jsx';
import { t } from '../../lib/i18n.js';

// An important announcement the reader has not read, in a dialog of its own,
// one at a time and the oldest first. Closing it in any way (OK, Esc, the
// close button) marks it read on the server, so it is shown once per reader
// and not again in another browser.
export function ImportantAnnouncement({ announcements }) {
  const { items, markRead } = announcements;
  const next = items
    .filter((a) => a.important && !a.read)
    .sort((a, b) =>
      a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1,
    )[0];

  return (
    <Dialog
      open={!!next}
      onOpenChange={(open) => {
        if (!open && next) markRead([next.id]);
      }}
    >
      {next && (
        <DialogContent key={next.id} className="max-w-xl">
          <DialogHeader>
            <DialogTitle dir="auto">{next.title}</DialogTitle>
          </DialogHeader>
          <SafeMarkdown className="text-sm">{next.body}</SafeMarkdown>
          <DialogFooter>
            <Button autoFocus onClick={() => markRead([next.id])}>
              {t('OK')}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
