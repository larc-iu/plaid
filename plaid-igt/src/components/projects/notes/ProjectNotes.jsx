import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { DataTable } from '@ui/components/shared/data-table';
import { EmptyState } from '@ui/components/shared/EmptyState.jsx';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { useDetailParam } from '@ui/hooks/useDetailParam.js';
import { useSavingGuard } from '@ui/hooks/useSavingGuard.js';
import { compareNames } from '@ui/domain/collation.js';
import { t } from '@ui/lib/i18n.js';
import { noteBookFor } from './noteBook.js';
import { NotePage } from './NotePage.jsx';

/**
 * The project's Grammar notes tab: this person's own notes, listed by title,
 * and the one open, which `?note=` names. Anyone who opens the project keeps
 * notes, and nothing of them is written to it.
 */
export const ProjectNotes = ({ project, projectId, client, userId }) => {
  const book = useMemo(() => noteBookFor(client, userId, projectId), [client, userId, projectId]);
  useSyncExternalStore(book.subscribe, book.getSnapshot);
  useSavingGuard(book);
  const [failed, setFailed] = useState(false);
  const [noteId, setNoteId, noteTo] = useDetailParam('note');

  const load = useCallback(async () => {
    setFailed(false);
    try {
      await book.load();
    } catch (err) {
      console.error('Reading the grammar notes failed:', err);
      setFailed(true);
    }
  }, [book]);
  useEffect(() => {
    load();
    return () => book.flush();
  }, [load, book]);

  const { notes } = book;
  const start = () => setNoteId(book.create());
  const newButton = (
    <Button size="sm" onClick={start}>
      <Plus className="h-4 w-4" />
      {t('New note')}
    </Button>
  );

  if (!notes) {
    return (
      <>
        <SectionHeader title={t('Grammar notes')} />
        {failed ? (
          <LoadError onRetry={load}>{t('Failed to load the notes.')}</LoadError>
        ) : (
          <Loading />
        )}
      </>
    );
  }

  if (noteId) {
    const note = book.note(noteId);
    return (
      <>
        <SectionHeader title={t('Grammar notes')} />
        {note ? (
          <NotePage
            key={note.id}
            note={note}
            book={book}
            client={client}
            project={project}
            projectId={projectId}
            backTo={noteTo(null)}
            onDelete={() => {
              setNoteId(null, { replace: true });
              book.remove(note.id);
            }}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('Note not found.')}{' '}
            <Link to={noteTo(null)} className="text-primary hover:underline">
              {t('Grammar notes')}
            </Link>
          </p>
        )}
      </>
    );
  }

  // Each cell is the link, since an anchor cannot wrap a table row.
  const cell = (note, children) => (
    <Link to={noteTo(note.id)} className="block">
      {children}
    </Link>
  );
  const columns = [
    {
      key: 'title',
      label: t('Title'),
      render: (n) =>
        cell(
          n,
          n.title.trim() ? (
            <span className="font-medium">{n.title}</span>
          ) : (
            <span className="text-muted-foreground">{t('Untitled')}</span>
          ),
        ),
      sort: (n) => n.title,
      compare: compareNames,
    },
    {
      key: 'claims',
      label: t('Claims'),
      align: 'right',
      headerClassName: 'w-28',
      className: 'tabular-nums',
      render: (n) => cell(n, n.claims.length.toLocaleString()),
      sort: (n) => n.claims.length,
    },
  ];
  return (
    <>
      <SectionHeader
        title={t('Grammar notes')}
        description={t('Private notes, not shown to other members of the project.')}
        actions={notes.length > 0 && newButton}
      />
      {notes.length ? (
        <DataTable
          id="grammar-notes"
          scope={projectId}
          rows={notes}
          rowKey={(n) => n.id}
          columns={columns}
          defaultSort={{ key: 'title', dir: 'asc' }}
          countLabel={(v) => t('{total} {n, plural, one {note} other {notes}}', v)}
        />
      ) : (
        <div className="rounded-md border">
          <EmptyState
            project={project}
            title={t('No grammar notes yet.')}
            className="py-16"
            action={newButton}
          />
        </div>
      )}
    </>
  );
};
