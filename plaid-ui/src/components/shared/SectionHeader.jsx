import { cn } from '../../lib/utils.js';
import { TYPE } from '../../lib/typeScale.js';

/**
 * The heading of a project tab, the same on every tab in every app: the tab's
 * name as an h2 (the project's name above the tabs is the page's h1), an
 * optional line under it, and the tab's own actions at the right.
 *
 * The name is for screen readers only. The selected tab right above says it
 * already, and a second, bigger copy of it under the tab cost every tab a line
 * of a laptop's height. The h2 stays, so the page keeps its outline: the
 * project, then the tab. With no line and no actions, the h2 is all there is
 * and takes no room.
 *
 * Props:
 * - `title`: the heading.
 * - `showTitle`: draw the heading, for a page under a tab whose heading names
 *   something other than the tab (one job under Jobs).
 * - `description`: one line under it.
 * - `actions`: drawn at the right, beside the heading.
 * - `className`: merged over the row's own (its bottom margin).
 */
export const SectionHeader = ({ title, showTitle = false, description, actions, className }) => {
  const heading = <h2 className={showTitle ? TYPE.section : 'sr-only'}>{title}</h2>;
  if (!showTitle && !description && !actions) return heading;
  return (
    <div className={cn('mb-4 flex flex-wrap items-center justify-between gap-3', className)}>
      {/* It takes what the actions leave and wraps its line inside that, so
          a long line does not push the actions onto a row of their own until
          the window is too narrow for both. */}
      <div className="min-w-0 flex-1 basis-64">
        {heading}
        {description && (
          <p className={cn('text-sm text-muted-foreground', showTitle && 'mt-1')}>{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
};
