import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { SaveStatus } from '@ui/components/shared/SaveStatus.jsx';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { useUnsavedGuard } from '@ui/hooks/useUnsavedDraft.js';
import { ACCEPT } from '@ui/components/assistant/attachments.js';
import { uuidv7 } from '@larc-iu/plaid-client';
import { copyText } from '@ui/lib/download.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { cn } from '@ui/lib/utils';
import { humanizeError, notifyError, notifySuccess } from '@/utils/feedback';
import { interlinearFields } from '@/domain/interlinearFields.js';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import { t } from '@ui/lib/i18n.js';
import { AskAssistant } from './AskAssistant.jsx';
import { ClaimCard } from './ClaimCard.jsx';
import { DropLine } from './DragHandle.jsx';
import { Evidence } from './Evidence.jsx';
import { NoteFiles } from './NoteFiles.jsx';
import { NoteMenu } from './NoteMenu.jsx';
import { NoteText } from './NoteText.jsx';
import { NoteSaved } from './NoteSaved.jsx';
import { NoteProblem } from './NoteProblem.jsx';
import { MoveDialog } from './MoveDialog.jsx';
import { loadEditor } from './noteEditor.js';
import { leaveOnEscape, openerOf } from './noteFocus.js';
import { InsertPoint } from './InsertPoint.jsx';
import { MachineMark } from './MachineMark.jsx';
import { machineMade } from './noteMarks.js';
import {
  LOOSE,
  acceptTitle,
  addClaim,
  addLink,
  addText,
  bodyOf,
  changeTitle,
  dropEmptyText,
  moveExample,
  moveSearch,
  placeItem,
  searchesOf,
} from './noteModel.js';
import { copyNote, noteFields } from './noteCopy.js';
import { fillHandles, handleReader, handlesIn } from './noteHandles.js';
import { useNoteLinks } from './noteLinks.js';
import { noteDocuments, patternError, sentenceOf } from './noteSearches.js';
import { useAddFiles } from './useAddFiles.js';
import { useDragItem } from './useDragItem.js';
import { useNoteCounts } from './useNoteCounts.js';

/** The searches of a note, the same array until one of them changes, so that a
 * key typed in a claim draws no argument again. */
const useSameSearches = (note) => {
  const held = useRef([]);
  const now = searchesOf(note);
  const same = now.length === held.current.length && now.every((s, i) => s === held.current[i]);
  if (!same) held.current = now;
  return held.current;
};

const NO_LINKS = [];

// The Markdown of the items of a note's body.
const proseOf = (body) => body.map(({ claim, block }) => (claim ? claim.argument : block.text));

/** One grammar note, written in place: every change is kept as it is made. */
export const NotePage = ({
  note,
  atClaim,
  book,
  client,
  project,
  projectId,
  userId,
  applied,
  canWrite,
  backTo,
  onDelete,
}) => {
  const layerInfo = useMemo(() => getIgtLayerInfo(project), [project]);
  const fields = useMemo(() => interlinearFields(layerInfo), [layerInfo]);
  // The documents read are dropped with every new count, so that the sentences
  // shown are those counted.
  const [reads, setReads] = useState(0);
  const documents = useMemo(
    () => noteDocuments(client, project),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, project, applied, reads],
  );
  const searches = useSameSearches(note);
  const patterns = useMemo(() => searches.map((s) => s.pattern), [searches]);
  const { countFor, ask } = useNoteCounts(client, project, layerInfo, patterns, applied);
  const counts = useMemo(
    () => ({
      countFor,
      ask: (pattern) => {
        setReads((n) => n + 1);
        ask(pattern);
      },
    }),
    [countFor, ask],
  );
  // The one part being written: { at, id } a search (null a new one), or
  // { at, argument: true } the argument of the claim, or the text block, `at`,
  // with `point` or `typed` where it was opened by a click or a key
  // (NoteArgument.jsx).
  const [editing, setEditing] = useState(null);
  // The loose { search } or { sentence } a claim is being chosen for.
  const [moving, setMoving] = useState(null);
  const [newClaim, setNewClaim] = useState(null);
  const confirm = useConfirm();
  const guard = useUnsavedGuard();

  const change = useCallback((fn) => book.change(note.id, fn), [book, note.id]);
  const check = useCallback(
    (pattern) => patternError(client, project, layerInfo, pattern),
    [client, project, layerInfo],
  );
  // Opening another part to write leaves the one open now. Closing one goes
  // back to the button that opened it. A text block left empty is deleted.
  const opener = useRef(null);
  const edit = useCallback(
    async (next) => {
      if (next && editing && !(await guard())) return;
      opener.current = !next && editing ? openerOf(editing) : null;
      change((n) => dropEmptyText(n, editing?.at));
      setEditing(next);
      if (!next) book.flush();
    },
    [editing, guard, change, book],
  );
  // The person went on to another part, which has the keyboard already. `from`
  // is the text left, unless that part has opened in its place.
  const leave = useCallback(
    (from) => {
      setEditing((now) => (now === from ? null : now));
      change((n) => dropEmptyText(n, from.at));
      book.flush();
    },
    [book, change],
  );
  const save = useCallback(() => book.flush(), [book]);
  useEffect(() => {
    if (!editing && opener.current) document.getElementById(opener.current)?.focus();
  }, [editing]);

  useEffect(loadEditor, []);

  // A link to a claim opens the note there.
  useEffect(() => {
    const card = atClaim && document.querySelector(`[data-claim="${CSS.escape(atClaim)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'start' });
    card.focus({ preventScroll: true });
  }, [atClaim]);

  const links = note.links ?? NO_LINKS;
  const standing = useNoteLinks(documents, links, fields);
  const readHandle = useMemo(
    () => handleReader(searches, countFor, links, standing),
    [searches, countFor, links, standing],
  );
  // Puts a text at the caret of the argument or text block being written.
  const insert = useRef(null);
  const noteNow = useCallback(() => book.note(note.id), [book, note.id]);
  // The handle of a link goes into the text being written, or is copied.
  const link = useCallback(
    (target) => {
      const { handle } = addLink(noteNow(), target);
      change((n) => addLink(n, target).note);
      const typed = `{${handle}}`;
      if (insert.current) {
        insert.current(typed);
        return true;
      }
      copyText(typed, t('Failed to copy to the clipboard.'), t('Not copied')).then(
        (ok) => ok && notifySuccess(t('Copied {handle}', { handle: typed })),
      );
      return false;
    },
    [noteNow, change],
  );
  // Copying waits for the counts and links its texts name.
  const counting = useCallback(
    (body) => handlesIn(proseOf(body), readHandle, ['loading']).length > 0,
    [readHandle],
  );

  const copy = useCallback(
    async (body, format, title) => {
      const dead = handlesIn(proseOf(body), readHandle, ['gone', 'error']);
      if (dead.length) {
        const ok = await confirm({
          title: t('Copy with these as typed?'),
          description: dead.map((handle) => `{${handle}}`).join(', '),
          confirmLabel: t('Copy'),
        });
        if (!ok) return;
      }
      try {
        const texts = await Promise.all(
          body.map(async ({ claim: c, block }) =>
            block
              ? { text: fillHandles(block.text, readHandle) }
              : {
                  claim: c.claim,
                  argument: fillHandles(c.argument, readHandle),
                  sentences: (
                    await Promise.all(c.examples.map((e) => sentenceOf(documents, e)))
                  ).flatMap((row) => (row ? [row.sentence] : [])),
                },
          ),
        );
        const text = copyNote(texts, {
          format,
          fields: noteFields(fields),
          title,
          linkOf: (handle) => readHandle(handle).link,
        });
        if (await copyText(text, t('Failed to copy to the clipboard.'), t('Not copied'))) {
          notifySuccess(t('Copied'));
        }
      } catch (err) {
        notifyError(humanizeError(err, t('Failed to copy')));
      }
    },
    [readHandle, confirm, documents, fields],
  );

  // A new text block opens to be written, and a new claim takes the keyboard.
  const newText = useCallback(
    async (above) => {
      if (editing && !(await guard())) return;
      const id = uuidv7();
      change((n) => dropEmptyText(addText(n, above, id), editing?.at));
      opener.current = null;
      setEditing({ at: id, argument: true });
    },
    [change, editing, guard],
  );
  const claimAbove = useCallback(
    (above) => {
      const id = uuidv7();
      setNewClaim(id);
      change((n) => addClaim(n, above, id));
    },
    [change],
  );

  const root = useRef(null);
  const { drag, grab } = useDragItem(
    () => [...root.current.querySelectorAll('[data-claim], [data-text]')],
    (id, place) => change((n) => placeItem(n, id, place)),
  );

  const files = useAddFiles(note, book, client);
  const fileInput = useRef(null);

  const reload = async () => {
    if (!(await guard())) return;
    try {
      await book.reload(note.id);
    } catch (err) {
      notifyError(humanizeError(err, t('Failed to load the note.')));
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: t('Delete note?'),
      description: note.title,
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (ok) onDelete();
  };

  // What the parts of the note share, the same object while someone types in one
  // of them, so that the others are not drawn again.
  const hasClaims = note.claims.length > 0;
  const page = useMemo(
    () => ({
      hasClaims,
      client,
      project,
      projectId,
      userId,
      layerInfo,
      fields,
      documents,
      counts,
      change,
      check,
      copy,
      counting,
      readHandle,
      insert,
      link,
      noteNow,
      editing,
      setEditing: edit,
      leave,
      save,
      addText: newText,
      setMoving,
      newClaim,
      grab,
    }),
    [
      hasClaims,
      client,
      project,
      projectId,
      userId,
      layerInfo,
      fields,
      documents,
      counts,
      change,
      check,
      copy,
      counting,
      readHandle,
      link,
      noteNow,
      editing,
      edit,
      leave,
      save,
      newText,
      newClaim,
      grab,
    ],
  );
  const { loose } = note;
  const addingLoose = editing?.at === LOOSE && editing.id === null;
  const showLoose = loose.searches.length > 0 || loose.examples.length > 0 || addingLoose;
  const body = bodyOf(note);
  let number = 0;
  const problem = book.problemOf(note.id);
  return (
    <div className="flex max-w-5xl flex-col gap-4" ref={root} data-note>
      {problem && <NoteProblem problem={problem} onRetry={() => book.retry()} onReload={reload} />}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <Link
            to={backTo}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t('Grammar notes')}
          </Link>
          <div className="flex items-center">
            <SaveStatus doc={book} />
            <NoteSaved book={book} problem={problem} />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={note.title}
            aria-label={t('Title')}
            placeholder={t('Title')}
            autoFocus={!note.title && !body.length}
            onChange={(e) => {
              const title = e.target.value;
              change((n) => changeTitle(n, title));
            }}
            onBlur={save}
            onKeyDown={leaveOnEscape}
            className={cn(
              '-ms-2 h-10 border-transparent px-2 shadow-none hover:border-input',
              TYPE.section,
              machineMade(note.titleProv) && 'plaid-prov--machine',
            )}
          />
          {machineMade(note.titleProv) && <MachineMark onAccept={() => change(acceptTitle)} />}
          <NoteMenu
            onAddSearch={() => edit({ at: LOOSE, id: null })}
            onAddFile={files.full || files.adding ? null : () => fileInput.current.click()}
            onCopy={
              !body.length || counting(body) ? null : (format) => copy(body, format, note.title)
            }
            onDelete={remove}
          />
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept={ACCEPT.join(',')}
            onChange={(e) => {
              files.add([...e.target.files]);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {body.map(({ claim, block }, i) => {
        const { id } = claim ?? block;
        const place = {
          first: i === 0,
          last: i === body.length - 1,
          dragged: drag?.id === id,
          page,
        };
        if (claim) number += 1;
        return (
          <Fragment key={id}>
            {drag?.place === i ? (
              <DropLine />
            ) : (
              <InsertPoint onClaim={() => claimAbove(id)} onText={() => newText(id)} />
            )}
            {claim ? (
              <ClaimCard claim={claim} number={number} {...place} />
            ) : (
              <NoteText block={block} {...place} />
            )}
          </Fragment>
        );
      })}
      {drag?.place === body.length && <DropLine />}
      <div
        className={cn(
          'flex flex-col gap-3',
          !body.length && 'items-center rounded-lg border bg-card px-4 py-10 text-center',
        )}
        data-empty={!body.length || undefined}
      >
        {!body.length && (
          <p className="text-sm text-muted-foreground">
            {t('Claims, each with searches and example sentences, and text between them.')}
          </p>
        )}
        <div className={cn('flex flex-wrap gap-2', !body.length && 'justify-center')}>
          <Button size="sm" onClick={() => claimAbove(null)}>
            <Plus className="h-4 w-4" />
            {t('Add claim')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => newText(null)}>
            <Plus className="h-4 w-4" />
            {t('Add text')}
          </Button>
          {!body.length && (
            <AskAssistant client={client} projectId={projectId} title={note.title} />
          )}
        </div>
      </div>

      {showLoose && (
        <section className="mt-2 flex flex-col gap-3 rounded-lg border p-4" data-loose>
          <div>
            <h3 className="text-sm font-semibold">{t('Searches outside claims')}</h3>
            <p className="text-xs text-muted-foreground">
              {t('Searches and examples not tied to a claim yet.')}
            </p>
          </div>
          <Evidence at={LOOSE} place={loose} page={page} />
        </section>
      )}

      {(note.files.length > 0 || files.adding) && (
        <NoteFiles
          note={note}
          book={book}
          adding={files.adding}
          client={client}
          projectId={projectId}
          canWrite={canWrite}
        />
      )}

      {moving && (
        <MoveDialog
          claims={note.claims}
          onClose={() => setMoving(null)}
          onMove={(claimId) => {
            change((n) =>
              moving.search
                ? moveSearch(n, moving.search, claimId)
                : moveExample(n, moving.sentence, claimId),
            );
            setMoving(null);
          }}
        />
      )}
    </div>
  );
};
