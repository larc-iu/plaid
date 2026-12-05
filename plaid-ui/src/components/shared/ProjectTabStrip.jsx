import { useLocation, useNavigate } from 'react-router-dom';
import { isReviewed } from '@larc-iu/plaid-client';
import { useAuth } from '../../contexts/useAuth.js';
import { canEditProject } from '../../domain/permissions.js';
import { appRoutes } from '../../lib/uiConfig.js';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { Breadcrumb } from './Breadcrumb.jsx';
import { MoreTabsMenu } from './MoreTabs.jsx';
import { splitMoreTabs } from './moreTabs.js';
import { ProjectTartan } from './ProjectTartan.jsx';
import { useFillsWindow } from './fillsWindow.js';
import { useAssistantSubject } from '../assistant/subject.js';
import { useUnsavedGuard } from '../../hooks/useUnsavedDraft.js';
import { useProjectFavicon } from '../../hooks/useProjectFavicon.js';
import { TYPE } from '../../lib/typeScale.js';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';

/**
 * The breadcrumb, heading and tab row every project-level screen wears. Each
 * tab is route-backed and renders no panel: the route renders its own body.
 * The tabs are text over an underline, unlike a document's segmented track
 * (DocumentTabStrip), so the two screens do not pass for each other.
 *
 * `tabs` is the app's, as data: `{ value, label, to }`, plus `show` for one
 * that is not always offered (drawn only when it is `true`), `alsoWhenActive` for one whose route works even
 * then, `match` where the tab stands for several paths, and `more` for one
 * kept under the More menu at the end of the row (moreTabs.js says the rule).
 * The strip decides which is active and draws them; which tabs a project has
 * is the app's.
 *
 * `active` is for an app that keeps the tab somewhere a path does not show
 * (plaid-igt's `?tab=`): it names the active tab outright, and `match` and
 * the path are not consulted.
 *
 * Above the tabs, the breadcrumb and a heading naming the project, so a reader
 * who lands from a link is told where they are in more than a small trail.
 *
 * It is also where the shell's assistant panel learns which project the reader
 * is on. Every project-level screen renders this strip and is already handed
 * the project, so this is the ONE place that fact exists for all of them: the
 * alternative was the same five-line hook call repeated in seven screens, each
 * of which would then have to remember it. A document has a subject of its own
 * (its editor shell publishes it) and does not render this.
 */
export const ProjectTabStrip = ({
  projectId,
  project,
  tabs,
  active: activeValue,
  defaultValue = tabs[0]?.value,
  // The screen under the tabs publishes a subject of its own (plaid-igt's job
  // page, which is a place the assistant reads), so the strip publishes none.
  screenSubject = false,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  // A screen under these tabs may hold typed text (a guideline being written),
  // and a tab is a way out of it like any link.
  const guard = useUnsavedGuard();
  useProjectFavicon(project);

  // The panel is about the PROJECT here. No subject of its own: what a reader
  // is looking at on these screens is the project at large, and naming a screen
  // the assistant has no tool for (the importer, the access list) would invite
  // it to claim it can act there.
  useAssistantSubject({
    projectId: screenSubject ? null : projectId,
    projectName: project?.name,
    canWrite: canEditProject(project, user),
    contributor: !!project && !!user && isReviewed(project, user.id, { isAdmin: !!user.isAdmin }),
  });

  const p = location.pathname;
  const active =
    activeValue ??
    tabs.find((tab) => (tab.match ? tab.match.test(p) : p.endsWith(`/${tab.value}`)))?.value ??
    defaultValue;
  // A tab that carries `show` is offered only once it is TRUE: null is "not
  // known yet" (whether an assistant is online, say), and drawing the tab and
  // then withdrawing it is a flicker, or a tab that opens onto nothing.
  const shown = tabs.filter(
    (tab) => !('show' in tab) || tab.show === true || (tab.alsoWhenActive && active === tab.value),
  );
  const to = Object.fromEntries(tabs.map((tab) => [tab.value, tab.to]));
  const { row, menu } = splitMoreTabs(shown, active);

  // Closer together on a screen that fills the window (the Assistant tab),
  // where every pixel of them is taken from the conversation.
  const tight = useFillsWindow();

  return (
    <div className={tight ? 'mb-3 shrink-0' : 'mb-6'}>
      <Breadcrumb
        className={tight ? 'mb-1' : 'mb-2'}
        items={[{ label: t('Projects'), to: appRoutes().projects, fixed: true }]}
      />
      {/* The name is data in any script, so it takes its own direction inside
          a heading that stays with the chrome: an Arabic name reads right to
          left and still starts at the left edge under the breadcrumb. The
          minimum height holds the tabs still while the project loads. */}
      <h1
        className={cn(
          'flex min-h-9 items-center gap-3 font-text',
          tight ? 'mb-2' : 'mb-3',
          TYPE.page,
        )}
      >
        <ProjectTartan project={project} size={32} className="shrink-0" />
        <span dir="auto" className="min-w-0 truncate">
          {project?.name}
        </span>
      </h1>

      {/* Every tab is a real anchor (`to`), so middle-click and cmd-click open
          it in a new browser tab; a plain click is Radix's, and this navigates
          on its behalf. The shared trigger already swallows Radix's double
          fire. The underline is the box's, so it runs under More too. */}
      <div className="inline-flex max-w-full items-center border-b align-top">
        <Tabs
          value={active}
          onValueChange={(v) => navigate(to[v])}
          guard={guard}
          className="min-w-0"
        >
          <TabsList className="border-b-0">
            {row.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value} to={tab.to}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <MoreTabsMenu tabs={menu} guard={guard} />
      </div>
    </div>
  );
};
