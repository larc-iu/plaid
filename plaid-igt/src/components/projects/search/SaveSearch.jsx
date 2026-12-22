import { useRef, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { t, tx } from '@ui/lib/i18n.js';
import { NotSaved } from './SavedSearchList.jsx';
import { SearchNameForm } from './SearchNameForm.jsx';

/** Saves the search whose results are on screen under a name, on the line that
 * counts them. One already saved is named there instead. */
export const SaveSearch = ({ saved, pattern, onSave }) => {
  const [naming, setNaming] = useState(false);
  const button = useRef(null);
  const already = saved.list.find((s) => s.pattern === pattern);
  if (already) {
    const problem = saved.problemOf(already.id);
    return problem ? (
      <NotSaved problem={problem} onRetry={() => saved.retry()} />
    ) : (
      <span role="status" className="min-w-0 break-words text-sm text-muted-foreground">
        {tx('Saved as “{name}”', { name: <bdi>{already.name}</bdi> })}
      </span>
    );
  }
  if (naming) {
    return (
      <SearchNameForm
        onSave={(name) => {
          setNaming(false);
          onSave(name);
        }}
        onCancel={() => {
          setNaming(false);
          requestAnimationFrame(() => button.current?.focus());
        }}
      />
    );
  }
  return (
    <Button ref={button} variant="outline" size="sm" onClick={() => setNaming(true)}>
      {t('Save search')}
    </Button>
  );
};
