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
import { MachineMark } from './MachineMark.jsx';
import { NoteArgument } from './NoteArgument.jsx';
import { argumentId } from './noteFocus.js';
import { machineMade } from './noteMarks.js';
import { acceptText, changeText, moveItem, removeText } from './noteModel.js';

/** A text block of a note, between its claims. One closed with nothing in it is
 * deleted. */
export const NoteText = memo(({ block, first, last, page }) => {
  const { change, editing, setEditing } = page;
  const confirm = useConfirm();
  const { id, text } = block;
  const writing = editing?.at === id && editing.argument;
  const remove = async () => {
    const ok = await confirm({
      title: t('Delete text?'),
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (ok) change((n) => removeText(n, id));
  };
  const write = (on) => {
    if (!on && !text.trim()) change((n) => removeText(n, id));
    setEditing(on ? { at: id, argument: true } : null);
  };

  return (
    <section className="flex items-start gap-2 px-4 py-1" aria-label={t('Text')} data-text={id}>
      <div className="min-w-0 flex-1">
        <NoteArgument
          id={argumentId(id)}
          value={text}
          writing={writing}
          read={page.readHandle}
          onWrite={write}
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
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={first} onSelect={() => change((n) => moveItem(n, id, -1))}>
              {t('Move up')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={last} onSelect={() => change((n) => moveItem(n, id, 1))}>
              {t('Move down')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => page.addText(id)}>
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
