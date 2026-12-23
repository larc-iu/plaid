import { Search } from 'lucide-react';
import { t } from '@ui/lib/i18n.js';
import { APP_ROUTES } from '../../../appRoutes.js';
import { AppLink } from '../jobs/jobLines.jsx';
import { roleLabel } from '../notes/noteModel.js';
import { PatternEntries } from '../search/PatternEntries.jsx';
import { PatternText } from '../search/PatternText.jsx';
import { hitsLine, searchPath } from '../search/searchTotals.js';

const Part = ({ label, children }) => (
  <div className="flex flex-col gap-0.5">
    <span className="font-medium text-foreground">{label}</span>
    {children}
  </div>
);

/** An addition to a grammar note on a plan card (`detail`, the service's): the
 * claim, and each search with its role, pattern and count, the example or the
 * argument. */
export const NoteChange = ({ detail, projectId }) => {
  const { number, claim, searches = [], example, argument, replaces } = detail;
  return (
    <div className="flex flex-col gap-2 py-1" data-testid="note-change">
      <p className="text-sm">
        <span className="me-2 text-xs text-muted-foreground">
          {detail.new ? t('New claim') : t('Claim {number}', { number })}
        </span>
        <span dir="auto" className="font-medium">
          {claim}
        </span>
      </p>
      {searches.map((s) => (
        <Part key={s.handle} label={t(roleLabel(s.role))}>
          {s.label && <span dir="auto">{s.label}</span>}
          <PatternText pattern={s.pattern} />
          <PatternEntries pattern={s.pattern} projectId={projectId} />
          <span className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
            {hitsLine(s.found)}
            <AppLink
              to={searchPath(projectId, s.pattern)}
              className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
            >
              <Search className="h-3 w-3" />
              {t('Open in Search')}
            </AppLink>
          </span>
        </Part>
      ))}
      {example && (
        <Part label={t('Example')}>
          <span className="text-muted-foreground">{t(roleLabel(example.role))}</span>
          <AppLink
            to={APP_ROUTES.sentence(projectId, example.doc, example.sentence)}
            className="hover:underline"
          >
            <bdi>{example.document}</bdi> {example.ref} <bdi>{example.text}</bdi>
          </AppLink>
        </Part>
      )}
      {argument && (
        <Part label={replaces ? t('Argument, in place of the present one') : t('Argument')}>
          <p dir="auto" className="whitespace-pre-wrap">
            {argument}
          </p>
        </Part>
      )}
    </div>
  );
};
