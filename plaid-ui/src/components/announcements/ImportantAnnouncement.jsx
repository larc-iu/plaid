import { useState } from 'react';
import { Button } from '../ui/button.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';
import { SafeMarkdown } from '../shared/markdown.jsx';
import { t } from '../../lib/i18n.js';

// An important announcement the reader has not read, in a dialog of its own,
// one at a time and the oldest first. Only OK closes it and marks it read on
// the server, so it is shown once per reader and not again in another
// browser. Esc and a click outside do nothing, and it opens with focus on
// itself rather than on OK, so a key typed elsewhere as it appears cannot
// dismiss it unseen. Tab reaches OK. One OK was pressed on does not come back
// on this page, even where the server refused the mark (one deleted meanwhile).
const keepOpen = (e) => e.preventDefault();

export function ImportantAnnouncement({ announcements }) {
  const { items, markRead } = announcements;
  const [dismissed, setDismissed] = useState(() => new Set());
  const next = items
    .filter((a) => a.important && !a.read && !dismissed.has(a.id))
    .sort((a, b) =>
      a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1,
    )[0];

  return (
    <Dialog open={!!next}>
      {next && (
        <DialogContent
          key={next.id}
          className="max-w-xl outline-none"
          showClose={false}
          onEscapeKeyDown={keepOpen}
          onInteractOutside={keepOpen}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle dir="auto">{next.title}</DialogTitle>
          </DialogHeader>
          <SafeMarkdown className="text-sm">{next.body}</SafeMarkdown>
          <DialogFooter>
            <Button
              onClick={() => {
                setDismissed((prev) => new Set(prev).add(next.id));
                markRead([next.id]);
              }}
            >
              {t('OK')}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
