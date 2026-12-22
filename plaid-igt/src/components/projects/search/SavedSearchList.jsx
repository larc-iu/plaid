import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Trash2 } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { t } from '@ui/lib/i18n.js';
import { PatternEntries } from './PatternEntries.jsx';
import { SearchNameForm } from './SearchNameForm.jsx';

const renameId = (id) => `saved-search-rename-${id}`;
const deleteId = (id) => `saved-search-delete-${id}`;

const RowButton = ({ icon: Icon, label, ...props }) => (
  <Button
    variant="ghost"
    size="icon"
    title={label}
    aria-label={label}
    className="h-7 w-7 text-muted-foreground"
    {...props}
  >
    <Icon className="h-3.5 w-3.5" />
  </Button>
);

/** A person's saved searches (SavedSearches), each a link to it by its name.
 * `hrefOf(search)` is its address, and `onOpen(search)` opens it here, which a
 * plain click does. `onRetryLoad` is given when they could not be read. */
export const SavedSearchList = ({ saved, hrefOf, onOpen, onRetryLoad, project, client }) => {
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(null);
  const doneRenaming = (id) => {
    setRenaming(null);
    // The button is back in the row on the next frame.
    requestAnimationFrame(() => document.getElementById(renameId(id))?.focus());
  };
  const remove = async (search) => {
    const ok = await confirm({
      title: t('Delete saved search?'),
      description: search.name,
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (!ok) return;
    // The keyboard goes on to the next row, or the one before the last.
    const { list } = saved;
    const at = list.findIndex((s) => s.id === search.id);
    const next = list[at + 1] ?? list[at - 1];
    saved.remove(search.id);
    if (next) setTimeout(() => document.getElementById(deleteId(next.id))?.focus());
  };
  const row = (search) => {
    const problem = saved.problemOf(search.id);
    return (
      <li key={search.id} data-saved-search className="flex flex-wrap items-center gap-x-2">
        {renaming === search.id ? (
          <SearchNameForm
            name={search.name}
            onSave={(name) => {
              saved.rename(search.id, name);
              doneRenaming(search.id);
            }}
            onCancel={() => doneRenaming(search.id)}
          />
        ) : (
          <>
            <Link
              to={hrefOf(search)}
              dir="auto"
              className="min-w-0 break-words text-sm text-primary underline-offset-4 hover:underline"
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onOpen(search);
              }}
            >
              {search.name}
            </Link>
            <code
              dir="ltr"
              className="min-w-0 whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground"
            >
              {search.pattern}
            </code>
            <PatternEntries pattern={search.pattern} project={project} client={client} />
            <span className="flex">
              <RowButton
                id={renameId(search.id)}
                icon={Pencil}
                label={t('Rename')}
                onClick={() => setRenaming(search.id)}
              />
              <RowButton
                id={deleteId(search.id)}
                icon={Trash2}
                label={t('Delete')}
                onClick={() => remove(search)}
              />
            </span>
          </>
        )}
        {problem && <NotSaved problem={problem} onRetry={() => saved.retry()} />}
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-2">
      {onRetryLoad && (
        <LoadError onRetry={onRetryLoad}>{t('Failed to load the saved searches.')}</LoadError>
      )}
      <ul className="flex flex-col gap-1">{saved.list.map(row)}</ul>
    </div>
  );
};

/** What a refused save says beside its search. */
export const NotSaved = ({ problem, onRetry }) => (
  <span className="flex items-center gap-1 text-xs text-destructive" title={problem}>
    {t('Not saved')}
    <Button variant="link" size="sm" className="h-auto px-1 py-0" onClick={onRetry}>
      {t('Try again')}
    </Button>
  </span>
);
