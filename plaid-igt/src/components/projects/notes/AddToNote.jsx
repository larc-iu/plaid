import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@ui/components/ui/dialog';
import { Input } from '@ui/components/ui/input';
import { SearchInput } from '@ui/components/shared/list-search';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { compareNames } from '@ui/domain/collation.js';
import { t, tx } from '@ui/lib/i18n.js';
import { uuidv7 } from '@larc-iu/plaid-client';
import { humanizeError, notifySuccess } from '@/utils/feedback';
import { PatternText } from '@/components/projects/search/PatternText.jsx';
import { notePath, putInNote } from './addToNote.js';
import { noteBookFor } from './noteBook.js';

const NEW = 'new';
// A box to find a note by its title shows from this many notes on.
const FILTER_FROM = 8;

// Where a person last put something, by book, for the next one of a row of them.
const lastPlaces = new WeakMap();

const nameOf = (text) => text.trim() || t('Untitled');

/** One choice of a list, as a line to click. `children` stand under the chosen
 * one. */
const Choice = ({ name, checked, onChoose, label, children }) => (
  <div>
    <label className="flex cursor-pointer items-baseline gap-2 rounded px-2 py-1 text-sm hover:bg-accent/50 has-[:checked]:bg-accent">
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChoose}
        className="relative top-px shrink-0 accent-primary"
      />
      <span dir="auto" className="min-w-0 break-words">
        {label}
      </span>
    </label>
    {checked && children && <div className="py-1.5 pe-2 ps-7">{children}</div>}
  </div>
);

const Choices = ({ legend, children }) => (
  <fieldset className="flex min-w-0 flex-col gap-1.5">
    <legend className="mb-1.5 text-sm font-medium">{legend}</legend>
    {children}
  </fieldset>
);
const LIST = 'max-h-44 overflow-y-auto rounded-md border p-1';

/**
 * Puts a search, or a sentence it found, in one of the person's grammar notes:
 * under a claim of a note, a new claim, or in a new note. `what` is putInNote's,
 * with `label` to start a search's from and `shown` for how a sentence reads.
 */
export const AddToNote = ({ client, userId, projectId, what, onClose }) => {
  const book = useMemo(() => noteBookFor(client, userId, projectId), [client, userId, projectId]);
  const { search, example } = what;
  const [notes, setNotes] = useState(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('');
  const [noteId, setNoteId] = useState(NEW);
  const [claimId, setClaimId] = useState(NEW);
  const [title, setTitle] = useState('');
  const [claimText, setClaimText] = useState('');
  const [label, setLabel] = useState(search?.label ?? '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      await book.load();
    } catch (err) {
      console.error('Reading the grammar notes failed:', err);
      setFailed(true);
      return;
    }
    const read = [...book.notes].sort((a, b) => compareNames(a.title, b.title));
    setNotes(read);
    const last = lastPlaces.get(book);
    const note = read.find((n) => n.id === last?.noteId);
    if (!note) return;
    setNoteId(note.id);
    if (note.claims.some((c) => c.id === last.claimId)) setClaimId(last.claimId);
  }, [book]);
  useEffect(() => {
    load();
  }, [load]);

  const note = notes?.find((n) => n.id === noteId);
  const claims = note?.claims ?? [];
  const wanted = filter.trim().toLowerCase();
  const listed = (notes ?? []).filter((n) => nameOf(n.title).toLowerCase().includes(wanted));

  const add = async (e) => {
    e.preventDefault();
    if (busy || !notes) return;
    setBusy(true);
    setError(null);
    const to = {
      claimId: claimId === NEW ? uuidv7() : claimId,
      ...(claimId === NEW && { newClaim: claimText.trim() }),
      ...(!note && { title: title.trim() }),
    };
    const id = note?.id ?? uuidv7();
    try {
      await book.writeNow(
        id,
        (n) =>
          putInNote(n, to, search ? { search: { ...search, label: label.trim() } } : { example }),
        { create: !note },
      );
    } catch (err) {
      setError(humanizeError(err, t('Failed to save the note.')));
      setBusy(false);
      return;
    }
    lastPlaces.set(book, { noteId: id, claimId: to.claimId });
    notifySuccess(
      tx('Added to {note}', {
        // The toasts are outside the router, so an address and no Link.
        note: (
          <a className="underline" href={`#${notePath(projectId, id, to.claimId)}`}>
            <bdi>{nameOf(note?.title ?? title)}</bdi>
          </a>
        ),
      }),
      null,
      { duration: 10000 },
    );
    onClose();
  };

  const claimBox = (
    <Input
      aria-label={t('Claim')}
      placeholder={t('Claim')}
      value={claimText}
      onChange={(e) => setClaimText(e.target.value)}
    />
  );
  const titleBox = (
    <Input
      aria-label={t('Title')}
      placeholder={t('Title')}
      value={title}
      onChange={(e) => setTitle(e.target.value)}
    />
  );
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} data-add-to-note>
        <DialogHeader>
          <DialogTitle>{t('Add to note')}</DialogTitle>
        </DialogHeader>
        <form className="flex min-w-0 flex-col gap-4" onSubmit={add}>
          <div className="max-h-28 overflow-y-auto rounded-md bg-muted/50 px-3 py-2 text-sm">
            {search ? <PatternText pattern={search.pattern} /> : what.shown}
          </div>
          {search && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="add-to-note-label" className="text-sm font-medium">
                {t('Label')}
              </label>
              <Input
                id="add-to-note-label"
                value={label}
                placeholder={t('Optional')}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
          )}
          {failed && <LoadError onRetry={load}>{t('Failed to load the notes.')}</LoadError>}
          {!failed && !notes && <Loading />}
          {notes && (
            <>
              <Choices legend={notes.length ? t('Note') : t('New note')}>
                {notes.length === 0 && titleBox}
                {notes.length >= FILTER_FROM && (
                  <SearchInput value={filter} onChange={setFilter} placeholder={t('Find note')} />
                )}
                {notes.length > 0 && (
                  <div className={LIST}>
                    <Choice
                      name="note"
                      checked={!note}
                      onChoose={() => {
                        setNoteId(NEW);
                        setClaimId(NEW);
                      }}
                      label={t('New note')}
                    >
                      {titleBox}
                    </Choice>
                    {listed.map((n) => (
                      <Choice
                        key={n.id}
                        name="note"
                        checked={n === note}
                        onChoose={() => {
                          setNoteId(n.id);
                          setClaimId(n.claims.at(-1)?.id ?? NEW);
                        }}
                        label={nameOf(n.title)}
                      />
                    ))}
                  </div>
                )}
              </Choices>
              <Choices legend={claims.length ? t('Claim') : t('New claim')}>
                {claims.length === 0 ? (
                  claimBox
                ) : (
                  <div className={LIST}>
                    <Choice
                      name="claim"
                      checked={claimId === NEW}
                      onChoose={() => setClaimId(NEW)}
                      label={t('New claim')}
                    >
                      {claimBox}
                    </Choice>
                    {claims.map((c, i) => (
                      <Choice
                        key={c.id}
                        name="claim"
                        checked={claimId === c.id}
                        onChoose={() => setClaimId(c.id)}
                        label={t('{n}. {claim}', { n: i + 1, claim: nameOf(c.claim) })}
                      />
                    ))}
                  </div>
                )}
              </Choices>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button type="submit" disabled={busy || !notes}>
              {t('Add')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
