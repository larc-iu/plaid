import { ExternalLink } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';

// The frame of a cited sentence that can be drawn more than one way, as UD and
// UMR draw theirs: a link into the editor, the switch between the views, the
// sentence, and the view itself (`children`).
//
// `views` are the ones this sentence has, `{ id, label }`, the label a message
// (msg()). `shown` is the id of the one on screen, and `onView` hears the one
// the reader picks. `linkTitle` and `title` arrive translated.
export const CitationFrame = ({ href, title, linkTitle, views, shown, onView, text, children }) => (
  <div className="my-3 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
    <div className="mb-1.5 flex items-start gap-2 text-xs">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground hover:underline"
        title={linkTitle}
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{title}</span>
      </a>
      <div
        className={cn(
          'ml-auto flex shrink-0 rounded border bg-background',
          // One view is not a switch.
          views.length < 2 && 'hidden',
        )}
      >
        {views.map((v) => (
          <button
            key={v.id}
            type="button"
            onClick={() => onView(v.id)}
            aria-pressed={shown === v.id}
            className={cn(
              'px-1.5 py-0.5 text-[11px] first:rounded-l last:rounded-r',
              shown === v.id
                ? 'bg-primary/15 font-medium text-foreground'
                : 'text-muted-foreground hover:bg-muted',
            )}
          >
            {t(v.label)}
          </button>
        ))}
      </div>
    </div>
    <div dir="auto" className="py-0.5 font-text">
      {text}
    </div>
    {children}
  </div>
);
