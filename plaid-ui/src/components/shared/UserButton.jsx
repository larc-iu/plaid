import { Link } from 'react-router-dom';
import { Check, User, LogOut, Shield } from 'lucide-react';
import { UserAvatar } from './UserAvatar.jsx';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu.jsx';
import { adminUrl } from '../../domain/siblingApps.js';
import { LANGUAGES, language, setLanguage, t } from '../../lib/i18n.js';

// The account in the header band: who is signed in, and everything about
// being signed in. Logout lives in here rather than beside it, so the band
// carries one control for the account instead of two, and the one thing in it
// that cannot be undone is not a click away from a link.
//
// `profileHref` is where the account page is. The app says: a route is the
// app's, and a default here would be one app's routing table living in the
// package.
//
// An admin also finds Admin here. The server's admin area is plaid-igt's: the
// release jar ships every app on one server, so there is exactly one. `adminTo`
// is its route when it is a route of THIS app (a `Link`). Without it, Admin is
// a real anchor and a full page load into the app that has one.
export function UserButton({ user, client, onLogout, profileHref, adminTo }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background">
        <UserAvatar
          client={client}
          userId={user.id}
          displayName={user.displayName}
          avatarHash={user.avatarHash}
          className="h-7 w-7"
        />
        {/* On a phone the avatar alone, so the band fits one row. A long
            name is cut on a wider screen. */}
        <span className="sr-only text-sm font-medium sm:not-sr-only sm:max-w-64 sm:truncate">
          {user.displayName}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>{t('Account')}</DropdownMenuLabel>
        {/* A real anchor, not an onClick: Profile is a destination, so
            middle-click and cmd-click open it in a new tab like any link. */}
        <DropdownMenuItem asChild>
          <Link to={profileHref}>
            <User className="h-4 w-4" /> {t('Profile')}
          </Link>
        </DropdownMenuItem>
        {user.isAdmin && (
          <DropdownMenuItem asChild>
            {adminTo ? (
              <Link to={adminTo}>
                <Shield className="h-4 w-4" /> {t('Admin')}
              </Link>
            ) : (
              <a href={adminUrl()}>
                <Shield className="h-4 w-4" /> {t('Admin')}
              </a>
            )}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {/* The interface's language, each named in itself so a person who
            cannot read the current one still finds their own. Picking one
            reloads the page. */}
        <DropdownMenuLabel>{t('Language')}</DropdownMenuLabel>
        {LANGUAGES.map((l) => (
          <DropdownMenuItem key={l.code} lang={l.code} onClick={() => setLanguage(l.code)}>
            <Check className={l.code === language() ? 'h-4 w-4' : 'h-4 w-4 invisible'} />
            {l.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {/* `() => onLogout()` and not `onLogout`: logout takes an optional
            reason to show on the login page, and the click event went in as
            one. */}
        <DropdownMenuItem
          className="text-destructive focus:text-destructive"
          onClick={() => onLogout()}
        >
          <LogOut className="h-4 w-4" /> {t('Sign out')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
