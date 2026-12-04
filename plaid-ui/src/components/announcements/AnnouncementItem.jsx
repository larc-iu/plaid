import { SafeMarkdown } from '../shared/markdown.jsx';
import { fmtDate } from '../../domain/invites.js';
import { fullTimestamp } from '../../lib/formatTime.js';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';

// One announcement as the bell's panel and the full list show it: the title,
// the day it was posted, a quiet word for an important or an expired one, and
// the body through the one Markdown renderer.
//
// `unread` draws it as new: a dot before the title and the title in bold.
export function AnnouncementItem({ announcement: a, unread = false, expired = false }) {
  return (
    <article
      data-unread={unread || undefined}
      className={cn('flex flex-col gap-1 rounded-md px-3 py-2', unread && 'bg-accent/50')}
    >
      <header className="flex items-baseline gap-2">
        {unread && (
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 translate-y-[-1px] rounded-full bg-primary"
          />
        )}
        <h3
          dir="auto"
          className={cn('min-w-0 flex-1 text-sm', unread ? 'font-semibold' : 'font-medium')}
        >
          {a.title}
        </h3>
        {unread && <span className="sr-only">{t('Unread')}</span>}
      </header>
      <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <time dateTime={a.createdAt} title={fullTimestamp(a.createdAt)}>
          {fmtDate(a.createdAt)}
        </time>
        {a.important && <span>{t('Important')}</span>}
        {expired && <span>{t('Expired')}</span>}
      </p>
      <SafeMarkdown className="text-sm">{a.body}</SafeMarkdown>
    </article>
  );
}
