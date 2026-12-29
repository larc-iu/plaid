import { useLayoutEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { appRoutes } from '../../lib/uiConfig.js';
import { cn } from '../../lib/utils.js';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { MoreTabsMenu, TabCount } from './MoreTabs.jsx';
import { splitMoreTabs } from './moreTabs.js';
import { ProjectTartan } from './ProjectTartan.jsx';
import { useUnsavedGuard } from '../../hooks/useUnsavedDraft.js';
import { useProjectFavicon } from '../../hooks/useProjectFavicon.js';
import { t } from '../../lib/i18n.js';

/**
 * The header over an open document, in every app: one band that names the
 * project and the document and carries the document's tabs.
 *
 *   ← [tartan] Project / Document   [ Baseline | Analyze | Comments 3 ]  More ▾   Saved  History
 *
 * It is drawn unlike the project's header on purpose. The project's screens
 * have a breadcrumb, a big name and an underlined tab row, and a document used
 * to have the same three, so readers took one screen for the other. Here the
 * way back is a link to the project's documents (arrow, tartan, name, a real
 * anchor), the document's name is a modest heading beside it, and the tabs are
 * a segmented track. It is one line on a wide window and wraps on a narrow one,
 * the tabs going under the names, each part whole: the names give way first,
 * truncating with the full name on hover.
 *
 * `tabs` is the app's, as data (`{ value, label, to, count, more }`), because
 * which tabs a document has is the app's: plaid-ud edits the text under its
 * annotation and plaid-umr does not, plaid-umr compares two graphs and plaid-ud
 * does not. The order every app keeps is its own work tabs first, then
 * Comments, Export, Details. `count` is drawn as a small number beside the
 * label when above zero (the Comments tab's threads). `more` puts a tab under
 * the More menu at the end of the tabs (moreTabs.js says the rule).
 *
 * `active` is the tab showing. Left out, it is read off the path, where the
 * app keeps one route per tab (ud, umr), and the first tab is what an
 * unrecognised path falls back to. plaid-igt keeps its tab in `?tab=` and says.
 *
 * `disabled` makes every tab a plain disabled button instead of an anchor, and
 * the More trigger a disabled button: while the body is busy (plaid-umr's
 * repair on open) an anchor cannot be stopped from navigating, and a tab
 * switch mid-repair leaves the repair writing under a screen that has moved
 * on. Dropping `to` gives a real disabled trigger, so click, cmd-click and
 * keyboard activation are all inert.
 *
 * `failed` says the document could not be read: nothing is loading, the link
 * back names the project as far as it is known, and there is no heading,
 * since the document's name is not known, no tabs and no actions.
 *
 * `heading` is a ref to the tab the page is on its way to and has not drawn
 * yet, where the page moved itself (a landing): see `Tabs`.
 *
 * `onPick` is called when the reader presses a tab, or a key in the tab row,
 * or picks from More, before any tab changes. A press on the tab already
 * showing changes nothing, and it is still a pick: the shell's landing tab
 * stands down for it.
 *
 * `status` (the document's save status, SaveStatus) and `actions` (History,
 * which is about the document on every tab rather than about one of them) are
 * drawn at the end of the band.
 *
 * `sticky` pins the whole band under the app header while the page scrolls, in
 * every app, so a reader far down a long document still sees which document
 * it is and has the way back to the project. The header's height comes from
 * `--plaid-sticky-top` (plaid-ui's index.css sets it on the root). The band
 * then sits in its parent's box, so it stays pinned for as long as that box is
 * on screen: the parent should be the whole page, not a wrapper around the
 * strip. `inset` is the horizontal padding the band takes in that box, for a
 * page whose body runs to the window's edge (plaid-ud's and plaid-umr's grids).
 *
 * `below` is a line of its own at the foot of the band, pinned with it (the
 * line over a past state, with its controls).
 *
 * While pinned, the band's height is measured into `--plaid-tab-row-height` on
 * the root, where index.css adds it to the page's scroll padding, so a row
 * scrolled to the top of the window lands below the band. Measured, because a
 * narrow window wraps it to two lines or more.
 */
export const DocumentTabStrip = ({
  projectId,
  project,
  document,
  failed = false,
  tabs,
  active: activeProp = null,
  disabled = false,
  status = null,
  actions = null,
  sticky = false,
  inset = '',
  below = null,
  onPick = undefined,
  heading = undefined,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  // A tab that holds something typed and unsaved is asked about before the
  // strip leaves it.
  const guard = useUnsavedGuard();
  const routes = appRoutes();
  const rowRef = useRef(null);
  useProjectFavicon(project);

  // The root says a band is pinned, for index.css to pad the page's scrolling
  // by it. An attribute of its own, where the stylesheet asked `html:has()`
  // for the row: every change to the page then made the browser search the
  // whole of it again (about 30 ms on a page of Analyze). It runs again on
  // `failed`, since the band is not drawn while the document has failed to
  // load.
  useLayoutEffect(() => {
    if (!sticky || !rowRef.current) return undefined;
    const root = window.document.documentElement;
    root.setAttribute('data-plaid-pinned-row', '');
    return () => root.removeAttribute('data-plaid-pinned-row');
  }, [sticky, failed]);

  // `document` here is the Plaid document, so the page is `window.document`.
  // Measured again as the line below comes or goes, before the page is placed.
  const hasBelow = !!below;
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!sticky || !row || typeof ResizeObserver === 'undefined') return undefined;
    const root = window.document.documentElement;
    const measure = () => root.style.setProperty('--plaid-tab-row-height', `${row.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--plaid-tab-row-height');
    };
  }, [sticky, failed, hasBelow]);

  const p = location.pathname;
  const active =
    activeProp ?? tabs.find((tab) => p.includes(`/${tab.value}`))?.value ?? tabs[0].value;
  const to = Object.fromEntries(tabs.map((tab) => [tab.value, tab.to]));
  const target = (value) => (disabled ? { disabled: true } : { to: to[value] });
  const { row, menu } = splitMoreTabs(tabs, active);
  const name = document?.name;

  // The way back, a link to the project's documents. It and the name take
  // their own direction inside chrome that stays left to right, so an Arabic
  // name reads right to left and the arrow still points to the left edge.
  const back = (
    <Link
      to={routes.documents(projectId)}
      dir="auto"
      data-testid="tab-row-project"
      className="flex min-w-0 max-w-[16rem] shrink items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:underline"
    >
      <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
      <ProjectTartan project={project} size={14} className="shrink-0" />
      <span className="truncate">{project?.name || (failed ? t('Project') : '…')}</span>
    </Link>
  );

  // A document that could not be read has no name to give, no tabs to go to
  // and no History to open: the way back alone.
  if (failed) return <div className={cn('mb-4 flex', inset)}>{back}</div>;

  return (
    <div className={sticky ? 'contents' : 'mb-6'}>
      <div
        ref={rowRef}
        data-testid="document-tab-row"
        data-pinned={sticky || undefined}
        className={cn(
          'flex flex-wrap items-center gap-x-6 gap-y-1.5 py-1.5',
          sticky &&
            'sticky top-[var(--plaid-sticky-top,0px)] z-30 mb-3 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80',
          inset,
        )}
      >
        {/* The names, one flex item: it wraps to a line of its own before
            either name is cut, and gives way to its own width after. */}
        <div className="flex min-w-0 max-w-full items-center gap-2">
          {back}
          <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">
            /
          </span>
          {/* The heading keeps the band one line tall while the name loads.
              The tabs beside it move along when the names arrive. It takes
              the name's own direction, as the box that truncates: an Arabic
              name keeps its first words and loses its last. It is a flex item
              of its own, so the band stays left to right. */}
          <h1
            dir="auto"
            aria-busy={!name || undefined}
            title={name}
            className="min-w-[4rem] truncate font-text text-lg font-semibold leading-tight"
          >
            {name}
          </h1>
        </div>

        <Tabs
          value={active}
          onValueChange={(v) => !disabled && navigate(to[v])}
          guard={guard}
          heading={heading}
          className="flex min-w-0 max-w-full items-center gap-1"
        >
          <div className="min-w-0" onPointerDown={onPick} onKeyDown={onPick}>
            <TabsList variant="segmented">
              {row.map((tab) => (
                <TabsTrigger key={tab.value} value={tab.value} {...target(tab.value)}>
                  {tab.label}
                  <TabCount count={tab.count} />
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <MoreTabsMenu tabs={menu} onPick={onPick} disabled={disabled} />
        </Tabs>

        {(status || actions) && (
          <div className="ms-auto flex shrink-0 items-center gap-3">
            {/* A flex box, so the pill is as tall as itself and no taller: a
                line box around it took the page's line height and pushed the
                band, and everything under it, down when the pill appeared. */}
            {status && <span className="flex shrink-0 items-center">{status}</span>}
            {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
          </div>
        )}
        {below && <div className="w-full">{below}</div>}
      </div>
    </div>
  );
};
