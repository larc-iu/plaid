import { Search } from 'lucide-react';
import { CopyButton } from '@ui/components/assistant/WorkTrace.jsx';
import { Button } from '@ui/components/ui/button';
import { t } from '@ui/lib/i18n.js';
import { AppLink } from '../jobs/jobLines.jsx';
import { PatternEntries } from '../search/PatternEntries.jsx';
import { PatternText } from '../search/PatternText.jsx';
import { OPEN, hitsLine, searchPath, valuesLine } from '../search/searchTotals.js';

/** A search the assistant wrote for the reader: the pattern to copy, how much
 * it found when it was written, and a link that runs it in the Search tab.
 * `card` is the service's (`{project, projectName?, pattern, kind, hits, ...}`),
 * `projectName` there when the search is of another project. */
export const SearchCard = ({ card }) => (
  <div className="flex flex-col gap-2 rounded-md border bg-card p-3" data-testid="search-card">
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <PatternText pattern={card.pattern} />
        <PatternEntries pattern={card.pattern} projectId={card.project} />
      </div>
      <div className="shrink-0 text-xs text-muted-foreground">
        <CopyButton text={card.pattern} />
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground">
        {card.projectName && (
          <>
            <bdi>{card.projectName}</bdi>
            {' · '}
          </>
        )}
        {card.kind === 'values' ? valuesLine(card) : hitsLine(card)}
      </p>
      <Button asChild variant="outline" size="sm" className="h-7 text-xs">
        <AppLink to={searchPath(card.project, card.pattern)} state={OPEN}>
          <Search className="h-3.5 w-3.5" />
          {t('Open in Search')}
        </AppLink>
      </Button>
    </div>
  </div>
);
