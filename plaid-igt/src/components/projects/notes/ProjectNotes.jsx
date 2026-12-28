import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { useAssistantSubject } from '@ui/components/assistant/subject.js';
import { EmptyState } from '@ui/components/shared/EmptyState.jsx';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { useDetailParam } from '@ui/hooks/useDetailParam.js';
import { useSavingGuard } from '@ui/hooks/useSavingGuard.js';
import { useSignInAgain } from '@ui/lib/signInAgain.js';
import { t } from '@ui/lib/i18n.js';
import { AskAssistant } from './AskAssistant.jsx';
import { noteBookFor } from './noteBook.js';
import { NoteList } from './NoteList.jsx';
import { NotePage } from './NotePage.jsx';

// The claim a link to a note is to goes with that note.
const COMPANIONS = ['claim'];

/**
 * The project's Grammar notes tab: this person's own notes, listed by title,
 * and the one open, which `?note=` names. Anyone who opens the project keeps
 * notes, and nothing of them is written to it. `canWrite` and `contributor` are
 * what the assistant panel is told of the person, and the first lets a file of a
 * note be kept in the project.
 */
export const ProjectNotes = ({ project, projectId, client, userId, canWrite, contributor }) => {
  const book = useMemo(() => noteBookFor(client, userId, projectId), [client, userId, projectId]);
  useSyncExternalStore(book.subscribe, book.getSnapshot);
  useSavingGuard(book);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const [addressed, setNoteId, noteTo] = useDetailParam('note', { companions: COMPANIONS });
  // A note just made, shown until the address names it. The router takes some
  // moments to, and what is typed meanwhile goes in the title.
  const [made, setMade] = useState(null);
  if (made && addressed) setMade(null);
  const noteId = addressed ?? made;
  const [params] = useSearchParams();

  // Counts and sentences are read again once the assistant's plan has changed
  // the texts: how many plans have been applied here.
  const [applied, setApplied] = useState(0);
  useAssistantSubject({
    projectId,
    projectName: project?.name,
    canWrite,
    contributor,
    onApplied: () => setApplied((n) => n + 1),
  });

  const load = useCallback(async () => {
    setFailed(false);
    setReading(true);
    try {
      await book.load();
    } catch (err) {
      console.error('Reading the grammar notes failed:', err);
      setFailed(true);
    } finally {
      setReading(false);
    }
  }, [book]);
  useEffect(() => {
    load();
    return () => book.flush();
  }, [load, book]);

  // The list reads the notes again, for one changed in another tab since, and
  // so does an address opened for a note made there. The first read is above.
  const shown = useRef(noteId);
  useEffect(() => {
    if (shown.current === noteId) return;
    shown.current = noteId;
    if (!noteId || !book.note(noteId)) load();
  }, [noteId, book, load]);
  // Once more on coming back to the tab, and when this one is signed in again.
  const signIn = useSignInAgain();
  useEffect(() => book.retry(), [book, signIn]);

  const { notes } = book;
  const start = () => {
    const id = book.create();
    setMade(id);
    setNoteId(id);
  };
  const newButton = (
    <Button size="sm" onClick={start}>
      <Plus className="h-4 w-4" />
      {t('New note')}
    </Button>
  );

  // One made in another tab may be missing only until it is read.
  if (!notes || (noteId && !book.note(noteId) && (reading || failed))) {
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
            // A note replaced by what another tab wrote is a new page, or a box
            // open on it would write back the text it was opened with.
            key={`${note.id} ${book.openedAt(note.id)}`}
            note={note}
            atClaim={params.get('claim')}
            book={book}
            client={client}
            project={project}
            projectId={projectId}
            userId={userId}
            applied={applied}
            canWrite={canWrite}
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

  return (
    <>
      <SectionHeader
        title={t('Grammar notes')}
        description={t('Private notes, not shown to other members of the project.')}
        actions={notes.length > 0 && newButton}
      />
      {notes.length ? (
        <NoteList
          notes={notes}
          problemOf={(id) => book.problemOf(id)}
          client={client}
          project={project}
          applied={applied}
          hrefOf={noteTo}
        />
      ) : (
        <div className="rounded-md border">
          <EmptyState
            project={project}
            title={t('No grammar notes yet.')}
            hint={t('Claims, each with searches and example sentences, and text between them.')}
            className="py-16"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {newButton}
                <AskAssistant client={client} projectId={projectId} />
              </div>
            }
          />
        </div>
      )}
    </>
  );
};
