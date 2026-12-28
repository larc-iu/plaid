// The project page's content tabs, which ride in `?tab=`.
//
// Settings and Export are not here: they are path-backed, because a settings
// section and a preset's editor are pages of their own.

// Bulk Edit, Validation and Activity are maintainers-only. The Assistant is
// open to everyone, since it acts under the reader's own permissions, and so
// are Guidelines: a reader reads the manual, and the writes inside it are
// gated on the tab's own canWrite. Files are the same, with their downloads
// open to a reader. Grammar notes are each person's own, a
// reader's too. So are Jobs: a reader sees what a job did,
// and Start job and Stop are gated on their own. So are Models, whose switch is
// gated on its own, and which exist only where a model server wrote its status
// or runs on the project, before any training too.
const CONTENT_TABS = [
  'documents',
  'search',
  'guidelines',
  'files',
  'notes',
  'bulk',
  'validate',
  'activity',
  'assistant',
  'jobs',
  'models',
];

// The query keys a tab keeps beside `tab`: the Models tab's own tab (`models`)
// and a training's page (`training`), the grammar note open (`note`) at a
// claim (`claim`) and the page of a list (`page`, the files' too).
// Dropped when the project page moves to another tab.
export const TAB_PARAMS = ['models', 'training', 'note', 'claim', 'page'];

const MAINTAINER_TABS = new Set(['bulk', 'validate', 'activity']);

/**
 * The tabs this reader has. The NARROWED list is what goes to `useTabParam`:
 * that is what makes a reader's `?tab=bulk` drop out of the address instead of
 * sitting there naming a tab that is not on screen. Correcting it at render
 * time instead left the URL saying one thing and the page showing another.
 */
export const contentTabsFor = (canManage, hasModels = false) =>
  CONTENT_TABS.filter(
    (t) => (canManage || !MAINTAINER_TABS.has(t)) && (hasModels || t !== 'models'),
  );

// The spellings a person types from reading the tab bar, mapped onto the slugs
// this group uses. `?tab=validation` used to render Documents.
// Export and Settings are deliberately NOT here: aliasing `?tab=export` onto a
// tab would send someone somewhere other than the page they named.
export const TAB_ALIASES = {
  validation: 'validate',
  'bulk-edit': 'bulk',
  bulkedit: 'bulk',
  'grammar-notes': 'notes',
};

// Whether `?tab=` names a maintainers-only tab, by its slug or a spelling of
// it, so a reader who follows such a link can be told why it opens Documents.
export const isMaintainerTab = (raw) => MAINTAINER_TABS.has(TAB_ALIASES[raw] ?? raw);
