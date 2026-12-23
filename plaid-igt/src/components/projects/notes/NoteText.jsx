import { memo } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { t } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';
import { DragHandle } from './DragHandle.jsx';
import { MachineMark } from './MachineMark.jsx';
import { NoteArgument } from './NoteArgument.jsx';
import { argumentId } from './noteFocus.js';
import { machineMade } from './noteMarks.js';
import { acceptText, changeText, moveItem, removeText } from './noteModel.js';
import { useAfterMenu } from './useAfterMenu.js';

/** A text block of a note, between its claims. One left with nothing in it is
 * deleted (NotePage.jsx). */
export const NoteText = memo(({ block, first, last, dragged, page }) => {
  const { change, editing, setEditing } = page;
  const confirm = useConfirm();
  const { later, onCloseAutoFocus } = useAfterMenu();
  const { id, text } = block;
  const writing = editing?.at === id && editing.argument ? editing : null;
  const remove = async () => {
    const ok = await confirm({
      title: t('Delete text?'),
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (ok) change((n) => removeText(n, id));
  };

  return (
    <section
      className={cn('relative flex items-start gap-2 px-4 py-1', dragged && 'opacity-50')}
      aria-label={t('Text')}
      data-text={id}
    >
      <DragHandle className="pt-3" onGrab={page.grab(id)} />
      <div className="min-w-0 flex-1">
        <NoteArgument
          id={argumentId(id)}
          label={t('Edit text')}
          value={text}
          writing={writing}
          page={page}
          onWrite={(how) => setEditing(how && { ...how, at: id, argument: true })}
          onChange={(typed) => change((n) => changeText(n, id, typed))}
        />
      </div>
      <div className="flex shrink-0 items-center">
        {machineMade(block) && <MachineMark onAccept={() => change((n) => acceptText(n, id))} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground"
              aria-label={t('Text actions')}
              title={t('Text actions')}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
            <DropdownMenuItem disabled={first} onSelect={() => change((n) => moveItem(n, id, -1))}>
              {t('Move up')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={last} onSelect={() => change((n) => moveItem(n, id, 1))}>
              {t('Move down')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={later(() => page.addText(id))}>
              {t('Add text above')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={remove}>{t('Delete text')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </section>
  );
});
NoteText.displayName = 'NoteText';
