import { fmtDate } from '../../domain/invites.js';
import { fullTimestamp } from '../../lib/formatTime.js';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';
import { noticeHref, noticeText } from './notificationKinds.js';

// One notification in the bell's panel: the title, the body if it has one,
// its project's name and the day it came, drawn as an announcement is. An
// unread one has a dot before its title and the title in bold.
//
// A row with a link is a real anchor, and following it, in this tab or a
// new one, marks the notice read. A link into another app loads that app,
// so a plain click waits for the mark to land before the page goes, at most
// `FOLLOW_WAIT_MS`. A row without a link marks the notice read when clicked.

/** How long a link into another app waits for the mark before it goes anyway. */
export const FOLLOW_WAIT_MS = 1500;

export function NotificationItem({ notification: n, onRead, onFollow }) {
  const { title, body } = noticeText(n);
  const unread = !n.read;
  const content = (
    <>
      <span className="flex items-baseline gap-2">
        {unread && (
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 translate-y-[-1px] rounded-full bg-primary"
          />
        )}
        <span
          data-notice-title
          dir="auto"
          className={cn(
            'min-w-0 flex-1 text-sm [overflow-wrap:anywhere]',
            unread ? 'font-semibold' : 'font-medium',
          )}
        >
          {title}
        </span>
        {unread && <span className="sr-only">{t('Unread')}</span>}
      </span>
      {body && (
        <span dir="auto" className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">
          {body}
        </span>
      )}
      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        {n.projectName && (
          <span dir="auto" className="[overflow-wrap:anywhere]">
            {n.projectName}
          </span>
        )}
        <time dateTime={n.createdAt} title={fullTimestamp(n.createdAt)}>
          {fmtDate(n.createdAt)}
        </time>
      </span>
    </>
  );
  const rowClass = cn(
    'flex w-full flex-col gap-1 rounded-md px-3 py-2 text-start',
    unread && 'bg-accent/50',
  );

  if (n.link) {
    const { href, here } = noticeHref(n.link);
    const follow = (e) => {
      const marked = unread ? onRead(n.id) : Promise.resolve();
      const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
      if (!plain) return;
      onFollow();
      if (here) return;
      e.preventDefault();
      let gone = false;
      const go = () => {
        if (gone) return;
        gone = true;
        window.location.assign(href);
      };
      setTimeout(go, FOLLOW_WAIT_MS);
      marked.finally(go);
    };
    return (
      <li data-unread={unread || undefined}>
        <a
          href={href}
          onClick={follow}
          onAuxClick={(e) => e.button === 1 && unread && onRead(n.id)}
          className={cn(rowClass, 'hover:bg-accent')}
        >
          {content}
        </a>
      </li>
    );
  }
  if (unread) {
    return (
      <li data-unread>
        <button
          type="button"
          onClick={() => onRead(n.id)}
          className={cn(rowClass, 'hover:bg-accent')}
        >
          {content}
        </button>
      </li>
    );
  }
  return (
    <li>
      <div className={rowClass}>{content}</div>
    </li>
  );
}
