import { useRef } from 'react';
import { Plus } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { t } from '@ui/lib/i18n.js';

/** The gap above a claim or a text block, where another can go. It is all
 * button, and shows while the pointer or the keyboard is on it, or always where
 * nothing can hover. */
export const InsertPoint = ({ onClaim, onText }) => {
  // Added once the menu is gone: while it closes it takes the keyboard back
  // from the new piece.
  const chosen = useRef(null);
  const choose = (add) => () => {
    chosen.current = add;
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('Add here')}
        title={t('Add here')}
        data-insert
        className="group -my-4 flex h-4 w-full items-center text-muted-foreground opacity-0 outline-none transition-opacity hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-60"
      >
        <span className="relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border bg-card group-hover:border-primary group-hover:text-primary group-focus-visible:border-primary group-focus-visible:text-primary group-focus-visible:ring-2 group-focus-visible:ring-ring group-data-[state=open]:border-primary group-data-[state=open]:text-primary">
          <Plus className="h-3 w-3" />
        </span>
        <span className="h-px flex-1 bg-border group-hover:bg-primary/40 group-focus-visible:bg-primary/40 group-data-[state=open]:bg-primary/40" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(e) => {
          const add = chosen.current;
          chosen.current = null;
          if (!add) return;
          e.preventDefault();
          add();
        }}
      >
        <DropdownMenuItem onSelect={choose(onClaim)}>{t('Add claim')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={choose(onText)}>{t('Add text')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
