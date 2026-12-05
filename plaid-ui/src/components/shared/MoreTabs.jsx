import { useState } from 'react';
import { useHref, useNavigate } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { isModified } from '../ui/tabs';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';

/** A tab's count, drawn beside its label when above zero (the Comments tab's threads). */
export const TabCount = ({ count }) =>
  count > 0 ? (
    <span className="ms-1.5 rounded-full bg-muted px-1.5 text-[10px] leading-4 tabular-nums">
      {count}
    </span>
  ) : null;

/**
 * The More trigger and its menu. Each item is a real anchor, as a tab is, so
 * middle-click and cmd-click open it in a new browser tab, and a plain click
 * is asked about by the same `guard` as a tab before it navigates. `onPick`
 * hears every pick, as the strip's own does.
 */
export const MoreTabsMenu = ({ tabs, guard, onPick, disabled = false }) => {
  // Held here because a plain click closes the menu itself: the item cancels
  // the anchor's own navigation, and Radix then skips its close as well.
  const [open, setOpen] = useState(false);
  // A menu already open when the strip turns disabled closes, and stays shut
  // once the strip is live again, so nothing in it is picked while the body
  // is busy.
  if (disabled && open) setOpen(false);
  if (!tabs.length) return null;
  return (
    <DropdownMenu open={open && !disabled} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          data-testid="tab-row-more"
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-sm font-medium text-muted-foreground transition-colors',
            'hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=open]:text-foreground',
          )}
        >
          {t('More')}
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {tabs.map((tab) => (
          <MoreItem
            key={tab.value}
            tab={tab}
            guard={guard}
            onPick={onPick}
            close={() => setOpen(false)}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const MoreItem = ({ tab, guard, onPick, close }) => {
  const href = useHref(tab.to);
  const navigate = useNavigate();
  return (
    <DropdownMenuItem asChild>
      <a
        href={href}
        className="no-underline"
        // The page's own guard on links stands aside: this asks itself, once.
        data-guarded="true"
        // A middle click opens a new browser tab with no click event, so it
        // closes the menu here, as a cmd-click does.
        onAuxClick={(e) => e.button === 1 && close()}
        onClick={(e) => {
          onPick?.(e);
          // A modified click is the browser's: a new tab, and this one stays.
          if (isModified(e)) return;
          e.preventDefault();
          close();
          Promise.resolve(guard ? guard() : true).then((ok) => ok && navigate(tab.to));
        }}
      >
        {tab.label}
        <TabCount count={tab.count} />
      </a>
    </DropdownMenuItem>
  );
};
