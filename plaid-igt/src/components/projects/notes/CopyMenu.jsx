import { Copy } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { t } from '@ui/lib/i18n.js';
import { NOTE_FORMATS } from './noteCopy.js';

/** The formats a claim or a note copies in. `label` names the button. */
export const CopyMenu = ({ label, iconOnly = false, disabled = false, onCopy }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button
        variant={iconOnly ? 'ghost' : 'outline'}
        size={iconOnly ? 'icon' : 'sm'}
        className={iconOnly ? 'h-7 w-7 text-muted-foreground' : undefined}
        disabled={disabled}
        aria-label={label}
        title={label}
      >
        <Copy className="h-3.5 w-3.5" />
        {!iconOnly && t('Copy')}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {NOTE_FORMATS.map((f) => (
        <DropdownMenuItem key={f.id} onSelect={() => onCopy(f.id)}>
          {t(f.label)}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);
