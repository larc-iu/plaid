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

/** The formats a claim or a note copies in, as items of a menu. None can be
 * chosen while there is no `onCopy`. */
export const CopyItems = ({ onCopy }) =>
  NOTE_FORMATS.map((f) => (
    <DropdownMenuItem key={f.id} disabled={!onCopy} onSelect={() => onCopy(f.id)}>
      {t(f.label)}
    </DropdownMenuItem>
  ));

/** The copy button of a claim. `label` names it. */
export const CopyMenu = ({ label, disabled = false, onCopy }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground"
        disabled={disabled}
        aria-label={label}
        title={label}
      >
        <Copy className="h-3.5 w-3.5" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <CopyItems onCopy={onCopy} />
    </DropdownMenuContent>
  </DropdownMenu>
);
