import { Fragment, useRef } from 'react';
import { Link2 } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { t } from '@ui/lib/i18n.js';
import { morphemesOf, readingOf, targetOf } from './noteLinks.js';

const Reading = ({ reads }) => (
  <>
    <bdi className="font-text">{reads.text}</bdi>
    {reads.gloss && <bdi className="text-xs text-muted-foreground">{reads.gloss}</bdi>}
  </>
);

/** The sentence of a row, and each word and morpheme in it, as the target of a
 * link in the note's prose. `onLink(target)` answers whether the link went into a
 * text being written, which the keyboard is then in. */
export const LinkMenu = ({ row, fields, onLink, iconOnly = false }) => {
  // Linked once the menu is gone: while it closes it takes the keyboard back
  // from the text.
  const chosen = useRef(null);
  const link = (at) => {
    chosen.current = targetOf({ row, ...at }, fields);
  };
  const item = (at, className = '') => (
    <DropdownMenuItem className={`items-baseline ${className}`} onSelect={() => link(at)}>
      <Reading reads={readingOf({ row, ...at }, fields)} />
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size={iconOnly ? 'icon' : 'sm'}
          className={
            iconOnly ? 'h-7 w-7 text-muted-foreground' : 'h-7 shrink-0 px-2 text-muted-foreground'
          }
          title={t('Link in text')}
          aria-label={t('Link in text')}
        >
          <Link2 className="h-3.5 w-3.5" />
          {!iconOnly && t('Link')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        dir={row.doc.textDirection}
        className="max-h-80 max-w-sm overflow-y-auto"
        onCloseAutoFocus={(e) => {
          const target = chosen.current;
          chosen.current = null;
          if (target && onLink(target)) e.preventDefault();
        }}
      >
        <DropdownMenuItem onSelect={() => link({})}>{t('Whole sentence')}</DropdownMenuItem>
        <DropdownMenuSeparator />
        {(row.sentence.tokens ?? []).map((word) => (
          <Fragment key={word.id}>
            {item({ word })}
            {morphemesOf(word).length > 1 &&
              morphemesOf(word).map((morpheme) => (
                <Fragment key={morpheme.id}>{item({ word, morpheme }, 'ps-8')}</Fragment>
              ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
