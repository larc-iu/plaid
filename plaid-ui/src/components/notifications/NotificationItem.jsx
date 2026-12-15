import { SafeMarkdown } from '../shared/markdown.jsx';
import { fmtDate } from '../../domain/invites.js';
import { fullTimestamp } from '../../lib/formatTime.js';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';
import { noticeHref } from './notificationKinds.js';

// One row of the bell's feed, a person's notification or an announcement
// drawn the same way: the title, the body if there is one, the project's
// name if there is one, and the day. An unread row has a dot before its
// title, the title in bold, and says Unread to a screen reader.
//
// `entry` is `{title, body, markdown, projectName, link, createdAt, read,
// markRead}`, where `markdown` says the body is Markdown (an announcement's)
// rather than plain text, and `markRead()` resolves once the server answered.
//
// A row is read when it is clicked, its link followed included, and by Mark
// all read. Its title is the one control: a real anchor where there is a
// link, a button while an unread row has none, plain text otherwise. The
// control's click area covers the whole row. A link in a Markdown body sits
// above that area, opens on its own, and reads the row too.
//
// A link into another app loads that app, so a plain click waits for the mark
// to land before the page goes, at most `FOLLOW_WAIT_MS`.

/** How long a link into another app waits for the mark before it goes anyway. */
export const FOLLOW_WAIT_MS = 1500;

const control =
  "min-w-0 flex-1 text-start text-sm [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-md after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring";

export function NotificationItem({ entry: e, onFollow }) {
  const unread = !e.read;
  const markRead = () => (unread ? e.markRead() : Promise.resolve(null));
  const titleClass = unread ? 'font-semibold' : 'font-medium';
  const title = (
    <>
      <span data-notice-title dir="auto">
        {e.title}
      </span>
      {unread && (
        <>
          {' '}
          <span className="sr-only">{t('Unread')}</span>
        </>
      )}
    </>
  );

  let head;
  if (e.link) {
    const { href, here } = noticeHref(e.link);
    const follow = (ev) => {
      ev.stopPropagation();
      const marked = markRead();
      const plain = ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey;
      if (!plain) return;
      onFollow();
      if (here) return;
      ev.preventDefault();
      let gone = false;
      const go = () => {
        if (gone) return;
        gone = true;
        window.location.assign(href);
      };
      setTimeout(go, FOLLOW_WAIT_MS);
      marked.finally(go);
    };
    head = (
      <a
        href={href}
        onClick={follow}
        onAuxClick={(ev) => {
          ev.stopPropagation();
          if (ev.button === 1) markRead();
        }}
        className={cn(control, titleClass)}
      >
        {title}
      </a>
    );
  } else if (unread) {
    // Once read the row has no control, so focus moves to the row itself
    // rather than dropping out of the panel when the button goes.
    head = (
      <button
        type="button"
        onClick={(ev) => ev.currentTarget.closest('li').focus()}
        className={cn(control, titleClass)}
      >
        {title}
      </button>
    );
  } else {
    head = <span className={cn('min-w-0 flex-1 text-sm', titleClass)}>{title}</span>;
  }

  // Every click in the row reads it: the title's button, and a link in the
  // body. The title's anchor reads it itself and stops the click there.
  return (
    <li
      tabIndex={-1}
      data-unread={unread || undefined}
      onClick={() => markRead()}
      onAuxClick={(ev) => ev.button === 1 && markRead()}
      className={cn(
        // Every row darkens under the pointer, also one with nothing to
        // click, so one item is told from the next.
        'relative flex flex-col gap-1 rounded-md px-3 py-2 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
        unread && 'bg-accent/50',
      )}
    >
      <span className="flex items-baseline gap-2">
        {unread && (
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 translate-y-[-1px] rounded-full bg-primary"
          />
        )}
        {head}
      </span>
      {e.body &&
        (e.markdown ? (
          <SafeMarkdown className="text-sm [overflow-wrap:anywhere] [&_a]:relative [&_a]:z-10">
            {e.body}
          </SafeMarkdown>
        ) : (
          <span dir="auto" className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">
            {e.body}
          </span>
        ))}
      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        {e.projectName && (
          <span dir="auto" className="[overflow-wrap:anywhere]">
            {e.projectName}
          </span>
        )}
        <time dateTime={e.createdAt} title={fullTimestamp(e.createdAt)}>
          {fmtDate(e.createdAt)}
        </time>
      </span>
    </li>
  );
}
