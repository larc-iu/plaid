import { MoreHorizontal } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { t } from '@ui/lib/i18n.js';
import { CopyItems } from './CopyMenu.jsx';
import { addSearchId } from './noteFocus.js';
import { LOOSE } from './noteModel.js';
import { useAfterMenu } from './useAfterMenu.js';

/** The actions on a whole note. Its button is the one that opens a new search
 * outside claims, which the keyboard goes back to. */
export const NoteMenu = ({ onAddSearch, onAddFile, onCopy, onDelete }) => {
  const { later, onCloseAutoFocus } = useAfterMenu();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          id={addSearchId(LOOSE)}
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-muted-foreground"
          aria-label={t('Note actions')}
          title={t('Note actions')}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
        <DropdownMenuItem onSelect={later(onAddSearch)}>
          {t('Add search outside claims')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!onAddFile} onSelect={onAddFile}>
          {t('Add file')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('Copy note')}</DropdownMenuLabel>
        <CopyItems onCopy={onCopy} />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onDelete}>{t('Delete note')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
