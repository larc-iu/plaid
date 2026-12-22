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
  const said = useRef(null);
  const already = saved.list.find((s) => s.pattern === pattern);
  if (already) {
    // The status at the top of the card says that it waits.
    if (saved.isWaiting(already.id)) return null;
    const problem = saved.problemOf(already.id);
    return problem ? (
      <NotSaved problem={problem} onRetry={() => saved.retry()} />
    ) : (
      <span
        ref={said}
        role="status"
        tabIndex={-1}
        className="min-w-0 break-words text-sm text-muted-foreground outline-none"
      >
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
          requestAnimationFrame(() => said.current?.focus());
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
