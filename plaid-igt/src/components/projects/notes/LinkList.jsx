import { Check, X } from 'lucide-react';
import { t } from '@ui/lib/i18n.js';
import { openingOf } from './linkPart.js';
import { handlesNamed } from './noteHandles.js';
import { removeLink, renewLink } from './noteModel.js';
import { IconButton } from './NoteSearch.jsx';

/** The links of the note under a text being written: one pressed goes in at the
 * caret. One no text names can be removed, and one whose target reads otherwise
 * now can take that as its own. */
export const LinkList = ({ page }) => {
  const note = page.noteNow();
  const links = note.links ?? [];
  if (!links.length) return null;
  const named = handlesNamed([
    ...note.claims.map((c) => c.argument),
    ...(note.texts ?? []).map((b) => b.text),
  ]);
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t('Links')} data-links>
      {links.map((link) => {
        const { handle } = link;
        const standing = page.readHandle(handle).link;
        const { text, gloss } = standing?.reads ?? link.was;
        return (
          <li
            key={handle}
            className="flex items-center rounded-md border text-xs"
            data-link={handle}
          >
            <button
              type="button"
              className="flex items-baseline gap-1.5 rounded-md px-2 py-1 hover:bg-accent"
              title={t('Insert')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => page.insert.current?.(`{${handle}}`)}
            >
              <code className="text-muted-foreground">{`{${handle}}`}</code>
              <bdi className="font-text">{link.token ? text : openingOf(text)}</bdi>
              {gloss && <bdi className="text-muted-foreground">‘{gloss}’</bdi>}
              {standing?.state === 'gone' && <i>{t('deleted')}</i>}
              {standing?.state === 'changed' && <i>{t('changed')}</i>}
            </button>
            {standing?.state === 'changed' && (
              <IconButton
                icon={Check}
                label={t('Accept')}
                className="h-6 w-6"
                onClick={() => page.change((n) => renewLink(n, handle, standing.reads))}
              />
            )}
            {!named.has(handle) && (
              <IconButton
                icon={X}
                label={t('Remove link')}
                className="h-6 w-6"
                onClick={() => page.change((n) => removeLink(n, handle))}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
};
