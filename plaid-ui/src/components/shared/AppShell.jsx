import { useRef } from 'react';
import { Outlet, useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../../contexts/useAuth.js';
import { appName, appRoutes } from '../../lib/uiConfig.js';
import { DOC_GUTTER, LIST_PAGE_WIDTH } from '../../lib/pageWidth.js';
import { cn } from '../../lib/utils.js';
import { Menu } from 'lucide-react';
import { PlaidMark } from '../assistant/PlaidMarks.jsx';
import { Button } from '../ui/button.jsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.jsx';
import { UserButton } from './UserButton';
import { headerItem } from './headerItem.js';
import { AssistantChrome } from '../assistant/AssistantChrome.jsx';
import { AssistantSubjectProvider } from '../assistant/AssistantSubject.jsx';
import { FillsWindowContext } from './fillsWindow.js';
import { Suspended } from './Suspended.jsx';
import { NewVersionDialog } from './NewVersionDialog.jsx';
import { AnnouncementsBell } from '../announcements/AnnouncementsBell.jsx';
import { ImportantAnnouncement } from '../announcements/ImportantAnnouncement.jsx';
import { useAnnouncements } from '../announcements/useAnnouncements.js';
import { useNotifications } from '../notifications/useNotifications.js';
import { useAssistantScope } from '../assistant/subject.js';
import { useAwayRuns } from '../../hooks/useAwayRuns.js';
import { useUserKeymap } from '../../hooks/useUserKeymap.js';
import { useUnsavedGuard } from '../../hooks/useUnsavedDraft.js';
import { focusMain, useRouteFocus } from '../../hooks/useRouteFocus.js';
import { SLIDE_CLASSES } from '../../hooks/useSlide.js';
import { t } from '../../lib/i18n.js';

// The app shell, and the one place the assistant panel is mounted.
//
// It is a LAYOUT route, so it mounts once and the screens swap inside its
// Outlet. That is what lets a panel living here hold a conversation from one
// screen to the next: an answer can be read while the reader gets on with
// something else, and a question can span two documents.
//
// The panel itself, the chip, the rail and the gutter are `AssistantChrome`.
// What an app tells this shell:
// - `adapter`, its assistant, and `keymap`, if it has a rebindable one.
// - `nav`, its own destinations on the left of the band, as
//   `[{ to, label, match }]`, where `match(pathname)` says the item is where the
//   reader is. Empty for an app with none.
// - `guideHref`, its user guide on the docs site, drawn last in the nav.
// - `adminTo`, where the admin area is when it is a route of THIS app (a
//   `Link`). Without it, Admin is a full page load into the app that has one.
//   Admin is in the account menu (UserButton).
// - `isAssistantRoute(location)`, for an app whose assistant is not a route of
//   its own (plaid-igt's is a `?tab=`), so the path alone cannot say.
// - `runNotices`, the app's words for a service run's counts by its task, as
//   its document screen takes them (DocumentEditorShell): a run whose document
//   is not open as it ends is announced here (useAwayRuns).
// - `children`, parts of the app that draw nothing but need the shell's
//   context (plaid-igt's bridge from the lit island's "Ask").
// The rest it reads from `configureUi` (its name on screen, and which of its
// routes a path is).
const Shell = ({
  adapter,
  keymap,
  nav = [],
  guideHref,
  adminTo,
  isAssistantRoute,
  runNotices,
  children,
}) => {
  const { user, logout, getClient } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // A new page puts focus on its heading (useRouteFocus.js).
  const mainRef = useRef(null);
  useRouteFocus(location.pathname, mainRef);
  // `getClient` throws when nobody is signed in, and this is a layout route:
  // everything below it is guarded, but the shell itself renders first.
  const client = user ? getClient() : null;
  const subject = useAssistantScope();
  // What the server's admins posted: the bell, and the dialog for an
  // important one. Read here once, for the signed-in reader only.
  const announcements = useAnnouncements(client);
  // The reader's own notifications, in the same list in the bell.
  const notifications = useNotifications(client);
  // The signed-in person's own shortcuts, over the app's table.
  useUserKeymap(keymap);
  // How a service run went, when its document is not the page open.
  useAwayRuns(client, runNotices);

  const routes = appRoutes();

  // Signing out takes the screen underneath with it, so it is a way out like
  // any other: the text typed on the screen below is asked about first.
  const guardLeaving = useUnsavedGuard();

  const handleLogout = async () => {
    if (!(await guardLeaving())) return;
    logout();
    navigate(routes.login);
  };

  // A document's tabs want the full viewport width: an annotation grid or a
  // canvas does, and the tab row stays in one place only if every tab has it
  // (each app's editor shell holds the others to a readable width). Every other
  // screen is constrained to a centered container, as wide as a list is. A
  // settings page or a form holds itself to the narrower width inside it, from
  // its left edge, so the page's left edge does not move between tabs.
  const path = location.pathname;
  const isDocument = routes.at.document(path);
  const assistantRoute = isAssistantRoute ? isAssistantRoute(location) : routes.at.assistant(path);

  return (
    <AssistantChrome
      adapter={adapter}
      client={client}
      user={user}
      subject={subject}
      routeHasProject={routes.at.project(path)}
      assistantRoute={assistantRoute}
      // A document's History drawer steps the whole page right, header and
      // all, as the assistant's dock does from the other side, on the same
      // slide (useSlide.js). A border and not padding: as its width changes
      // the browser holds the text on screen where it is, whatever wraps
      // above it, and under a change of padding it does not.
      // On the Assistant screen the shell is exactly the window's height and the
      // page under the header fills what is left (fillsWindow.js), so the chat
      // runs to the bottom edge with no page scrollbar. Everywhere else it is
      // at least that tall and grows with the page.
      className={cn(
        'flex flex-col bg-background border-l-[length:var(--plaid-history-width,0px)] border-l-transparent text-foreground',
        assistantRoute ? 'h-dvh' : 'min-h-screen',
        SLIDE_CLASSES,
      )}
    >
      {({ chip }) => (
        <>
          {children}
          {user && <ImportantAnnouncement announcements={announcements} />}
          {user && <NewVersionDialog />}
          {/* The first Tab stop on every page. Not an in-page `#` link: the
              apps route on the hash. */}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              focusMain(mainRef.current);
            }}
            className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:outline-none focus:ring-2 focus:ring-ring"
          >
            {t('Skip to content')}
          </a>
          {/* Sticky in every app: the band is how a reader leaves a long
              document, and plaid-igt's document bar sits right under it. The
              assistant dock is fixed at z-30, below this. */}
          <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
            {/* `h-14`, the same band in every app, which is also what the
                assistant panel's own header measures itself against. The band
                has to line up with the container below it. One row at every
                width: the nav scrolls sideways in the room left beside the
                account. */}
            <div
              className={cn(
                'flex h-14 items-center gap-2 sm:gap-4',
                // On a document the band runs the window's width with the
                // document's own gutter, so the mark, the breadcrumb and the
                // title share one left edge.
                isDocument ? cn('w-full', DOC_GUTTER) : cn('mx-auto px-4', LIST_PAGE_WIDTH),
              )}
            >
              {/* Two links. The mark is the server's and leads to the root the
                  server serves, a full page load out of this app. The name is
                  this app's and leads to its projects. The name stays on screen
                  at every width, since on a phone it is the way to them. */}
              <div className="flex shrink-0 items-center gap-2">
                <a href="/" aria-label={t('Plaid home')} className="shrink-0">
                  <PlaidMark className="h-[18px] w-[18px] shrink-0" />
                </a>
                <Link to={routes.projects} className="font-bold">
                  {appName()}
                </Link>
              </div>
              {(nav.length > 0 || guideHref) && (
                <nav className="hidden min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] sm:flex">
                  {nav.map(({ to, label, match }) => (
                    <Link key={to} to={to} className={headerItem(!!match?.(path))}>
                      {t(label)}
                    </Link>
                  ))}
                  {/* The user guide is published with the docs site, not
                      bundled with the app. */}
                  {guideHref && (
                    <a href={guideHref} target="_blank" rel="noreferrer" className={headerItem()}>
                      {t('Guide')}
                    </a>
                  )}
                </nav>
              )}
              {user && (
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {chip}
                  <AnnouncementsBell announcements={announcements} notifications={notifications} />
                  {/* On a phone the band has room for the name and the account
                      only, so the nav and the guide fold into one menu of the
                      same links. Admin is in the account menu at every width. */}
                  {(nav.length > 0 || guideHref) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="sm:hidden"
                          aria-label={t('Menu')}
                        >
                          <Menu className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {nav.map(({ to, label }) => (
                          <DropdownMenuItem key={to} asChild>
                            <Link to={to}>{t(label)}</Link>
                          </DropdownMenuItem>
                        ))}
                        {guideHref && (
                          <DropdownMenuItem asChild>
                            <a href={guideHref} target="_blank" rel="noreferrer">
                              {t('Guide')}
                            </a>
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {/* Profile, Admin and Logout are all in here. Two bare text buttons
                      beside the name made the account three controls wide and
                      left Logout one stray click from Profile. */}
                  <UserButton
                    user={user}
                    client={client}
                    onLogout={handleLogout}
                    profileHref={routes.profile}
                    adminTo={adminTo}
                  />
                </div>
              )}
            </div>
          </header>

          <main
            ref={mainRef}
            className={cn('flex-1 focus:outline-none', assistantRoute && 'flex min-h-0 flex-col')}
          >
            {/* One container that changes shape, never a `cond ? <Outlet/> :
                <div><Outlet/></div>`. Swapping the element AT this position
                would unmount everything below it when you move into or out of a
                document, which is exactly the remount each app's editor shell
                exists to prevent, since the shell renders through this Outlet.
                On the Assistant screen it is a column filling the window under
                the header, with less room below the page. The room above is
                the same on every page, so a project's strip stays put from the
                Assistant tab to the next. */}
            <div
              className={
                isDocument
                  ? 'w-full'
                  : cn(
                      'mx-auto px-4 pt-4',
                      LIST_PAGE_WIDTH,
                      assistantRoute ? 'flex min-h-0 w-full flex-1 flex-col pb-2' : 'pb-8',
                    )
              }
            >
              <FillsWindowContext.Provider value={assistantRoute}>
                {/* A lazy screen loads, or fails to, under the header. */}
                <Suspended>
                  <Outlet />
                </Suspended>
              </FillsWindowContext.Provider>
            </div>
          </main>
        </>
      )}
    </AssistantChrome>
  );
};

export const AppShell = (props) => (
  <AssistantSubjectProvider>
    <Shell {...props} />
  </AssistantSubjectProvider>
);
