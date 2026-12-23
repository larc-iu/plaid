import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Input } from '../ui/input.jsx';
import { SafeMarkdown } from '../shared/markdown.jsx';
import { ListCount, ListPager, SearchInput } from '../shared/list-search.jsx';
import { Suspended } from '../shared/Suspended.jsx';
import { Loading } from '../shared/Loading.jsx';
import { useConfirm } from '../shared/ConfirmProvider.jsx';
import { useUnsavedDraft, useUnsavedGuard } from '../../hooks/useUnsavedDraft.js';
import { useSavingGuard } from '../../hooks/useSavingGuard.js';
import { WriteQueue } from '../../domain/WriteQueue.js';
import { useLatestCall } from '../../hooks/useLatestCall.js';
import { useDetailParam } from '../../hooks/useDetailParam.js';
import { pageKey, LIST_PAGE_SIZE, usePagedList } from '../../hooks/usePagedList.js';
import { collationKey, compareText, textIncludes } from '../../domain/collation.js';
import { humanizeError, isGone, isUnknownOutcome, statusOf } from '../../lib/errors.js';
import { createOnce } from '../../lib/createOnce.js';
import { lazyNamed } from '../../lib/lazyNamed.js';
import { markdownWords } from '../../lib/markdown.js';
import { notifyError, notifySuccess } from '../../lib/notify.js';
import { useGuidelineCaps } from './guidelineCaps.js';
import { cn } from '../../lib/utils.js';
import { EmptyState } from '../shared/EmptyState.jsx';
import { t } from '../../lib/i18n.js';

// Where the counter appears, as a fraction of the server's body cap: below it a
// guideline is nowhere near the ceiling and the number is noise.
const COUNTER_FROM = 0.9;

// A project's annotation manual: the conventions the people on it have agreed
// to, written down where everyone (and the assistant) can read them.
//
// One screen for every app. There is no per-app adapter the way the assistant
// has one, because the assistant's adapter exists to give a cited sentence an
// address in that app's editor and a guideline has no such thing: it is a
// project-level document and reads the same in IGT and UD.
//
// The editor is LAZY. It is the only thing in the package that pulls in Tiptap,
// so a reader who never edits never downloads it. Do not turn this into a
// static import.
const GuidelineEditor = lazyNamed(() => import('./GuidelineEditor.jsx'), 'GuidelineEditor');

/** The list order the assistant also uses: pinned first, then by title. */
const inReadingOrder = (entries) =>
  [...entries].sort((a, b) => Number(b.pinned) - Number(a.pinned) || compareText(a.title, b.title));

// A draft carries what it was opened with (`base`), so what counts as typed is
// a difference from that and not merely an open editor.
//
// `key` is this draft's alone. The editor reads its text once, as it opens, so
// each draft opened is an editor of its own.
let draftsOpened = 0;
const draftKey = () => (draftsOpened += 1);
const blankDraft = () => ({
  key: draftKey(),
  id: null,
  title: '',
  body: '',
  pinned: false,
  base: { title: '', body: '' },
  // The id the create names, kept across presses of Save (createOnce.js).
  mint: { current: null },
});

/**
 * One row in the list. A link to the guideline, so it opens in a new tab too.
 * A plain click is the list's own: it asks about an unsaved draft first and
 * replaces the address rather than adding to history.
 */
const GuidelineRow = ({ entry, selected, to, onSelect }) => (
  <Link
    to={to}
    data-guarded="true"
    onClick={(e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      onSelect(entry.id);
    }}
    aria-current={selected ? 'true' : undefined}
    className={cn(
      'flex w-full flex-col border-b px-3 py-2 text-left transition-colors last:border-b-0',
      selected ? 'bg-accent' : 'hover:bg-accent/50',
    )}
  >
    <span className="flex items-center gap-1.5">
      {entry.pinned && (
        <Pin className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={t('Pinned')} />
      )}
      <span dir="auto" className="truncate text-sm font-medium">
        {entry.title}
      </span>
    </span>
  </Link>
);

export function GuidelinesTab({ client, projectId, project, canWrite }) {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [opened, setOpened] = useState(null);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const [draft, setDraft] = useState(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [saving, setSaving] = useState(false);
  // Set when a save was refused because somebody else had saved first. The
  // NEXT save goes through unconditionally, which is what "Save again to
  // overwrite it" promises. Cleared whenever a different draft is opened.
  const [overwrite, setOverwrite] = useState(false);
  const [query, setQuery] = useState('');
  const confirm = useConfirm();
  const begin = useLatestCall();
  const beginBody = useLatestCall();
  const { titleMax, bodyMax } = useGuidelineCaps(client);
  // A pin and a delete show at once and are sent here, in the order made. A
  // send whose answer was lost goes again until it is answered, and closing
  // the tab asks meanwhile. Save is a form with its own button, and waits.
  const [writes] = useState(() => new WriteQueue());
  useSavingGuard(writes);
  useEffect(() => {
    writes.hold();
    return () => writes.letGo();
  }, [writes]);

  // The open guideline lives in `?guideline=`, beside every other param, and
  // each one opened is a history entry, so Back steps through them.
  // `guidelineTo` is a row's address.
  const [selectedId, setSelectedId, guidelineTo] = useDetailParam('guideline');
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  // The index only: each entry carries its body's LENGTH, not its text. The
  // bodies come with it once something is searched for.
  const withBodies = useRef(false);
  const failed = useRef(false);
  const readList = useCallback(
    () =>
      withBodies.current
        ? client.guidelines.list(projectId, { includeBodies: true })
        : client.guidelines.list(projectId),
    [client, projectId],
  );

  const load = useCallback(async () => {
    const isCurrent = begin();
    setLoading(true);
    try {
      const rows = await readList();
      if (!isCurrent()) return;
      setEntries(rows);
      failed.current = false;
      setLoadError(null);
    } catch (error) {
      if (!isCurrent()) return;
      failed.current = true;
      setLoadError(humanizeError(error, t('Failed to load the guidelines.')));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [begin, readList]);

  useEffect(() => {
    load();
  }, [load]);

  const sought = query.trim();
  const searching = !!sought;
  useEffect(() => {
    // After a read that failed, either way: clearing the search is a way back.
    if (!failed.current && (!searching || withBodies.current)) return;
    withBodies.current = searching;
    load();
  }, [searching, load]);

  // The body is fetched when a guideline is opened, never with the list.
  useEffect(() => {
    if (!selectedId) {
      setOpened(null);
      return;
    }
    const isCurrent = beginBody();
    let cancelled = false;
    (async () => {
      try {
        const full = await client.guidelines.get(selectedId);
        if (cancelled || !isCurrent()) return;
        setOpened(full);
      } catch (error) {
        if (cancelled || !isCurrent()) return;
        setOpened(null);
        notifyError(humanizeError(error, t('Failed to open that guideline.')));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [beginBody, client, selectedId]);

  // Back, or an address typed, away from the guideline being written closes its
  // editor: what was typed has been asked about by then.
  useEffect(() => {
    setDraft((d) => (d && d.id !== selectedId ? null : d));
    setOverwrite(false);
  }, [selectedId]);

  const ordered = useMemo(() => inReadingOrder(entries), [entries]);
  // The text as it reads: it is stored as "DEM\_SG" and "kitab<strong>-ta</strong>".
  const words = useMemo(
    () => new Map(entries.map((g) => [g.id, searching ? markdownWords(g.body) : ''])),
    [entries, searching],
  );
  const matched = useMemo(
    () =>
      sought
        ? ordered.filter((g) =>
            [g.title, g.body, words.get(g.id)].some((text) => textIncludes(text, sought)),
          )
        : ordered,
    [ordered, words, sought],
  );
  const paged = usePagedList(matched, {
    // A row is one line now that a guideline has no summary under its title.
    pageSize: LIST_PAGE_SIZE,
    resetKey: sought,
    storageKey: pageKey('guidelines', projectId),
  });

  const startNew = () => {
    setSelectedId(null);
    setOverwrite(false);
    setDraft(blankDraft());
  };

  const startEdit = () => {
    if (!opened) return;
    setOverwrite(false);
    const body = opened.body ?? '';
    setDraft({ ...opened, key: draftKey(), body, base: { title: opened.title, body } });
  };

  const save = async () => {
    const title = draft.title.trim();
    if (!title) {
      notifyError(t('A guideline needs a title.'));
      return;
    }
    // The server's own sentence, said before the round trip rather than after
    // it, so the text stays on screen with the count beside it.
    if (draft.body.length > bodyMax) {
      // The number as a string, unformatted, as the server words it.
      notifyError(t('Guideline body exceeds {max} characters', { max: String(bodyMax) }));
      return;
    }
    setSaving(true);
    try {
      if (draft.id) {
        // A pin or a delete pressed before Save is sent first, and the save
        // is checked against what the pin left, not the guideline as Edit
        // copied it, which would refuse the save over the person's own pin.
        // Only when the pin's answer holds the title and body the draft was
        // opened from: one carrying someone else's save is still a conflict.
        await writes.whenIdle();
        const o = openedRef.current;
        const pinOnly =
          o?.id === draft.id && o.title === draft.base.title && (o.body ?? '') === draft.base.body;
        const now = pinOnly ? o : draft;
        await client.guidelines.update(draft.id, {
          title,
          body: draft.body,
          pinned: now.pinned,
          // What this draft was opened against. Leaving it off is what makes
          // the retry after a conflict an overwrite rather than another 409.
          expectedUpdatedAt: overwrite ? undefined : now.updatedAt,
        });
      } else {
        // The draft keeps the id of what it makes across presses, so Save
        // after an answer that never came cannot make a second.
        let stored = false;
        const created = await createOnce(draft.mint, async (id) => {
          const row = await client.guidelines.create(projectId, title, {
            body: draft.body,
            pinned: draft.pinned,
            id,
          });
          stored = true;
          return row;
        });
        // An earlier press had made it, with the text of then. The draft is an
        // edit of it from here on, so a Save after a refusal is one too.
        if (!stored) {
          setDraft((d) => ({ ...d, id: created.id }));
          await client.guidelines.update(created.id, {
            title,
            body: draft.body,
            pinned: draft.pinned,
          });
        }
        setSelectedId(created.id, { replace: true });
      }
      setDraft(null);
      setOverwrite(false);
      await load();
      // Reopen so the pane shows what was saved rather than what was loaded.
      // Not over another one opened meanwhile.
      if (draft.id) {
        const saved = await client.guidelines.get(draft.id);
        if (selectedRef.current === draft.id) setOpened(saved);
      }
      notifySuccess(draft.id ? t('Guideline saved.') : t('Guideline created.'));
    } catch (error) {
      if (statusOf(error) === 409) {
        // NOT humanizeError's 409 wording. That one is written for a document,
        // where the editor resyncs and the change being redone is one cell. A
        // guideline body is a document somebody typed, so nothing here is
        // discarded and nothing is refreshed underneath them: the draft stays
        // exactly as it is and the next save wins.
        setOverwrite(true);
        notifyError(
          t('Someone else changed this guideline after you opened it. Save again to overwrite it.'),
        );
      } else {
        notifyError(
          isUnknownOutcome(error)
            ? error
            : humanizeError(error, t('Failed to save the guideline.')),
        );
      }
    } finally {
      setSaving(false);
    }
  };

  // What the server holds, after a pin or a delete it refused: the list, and
  // the guideline open now.
  const resync = async () => {
    await load();
    const id = selectedRef.current;
    if (!id) return;
    try {
      const full = await client.guidelines.get(id);
      setOpened((prev) => (prev?.id === id ? full : prev));
    } catch (error) {
      // The server answers a read of what is gone as it does a write (isGone),
      // 404 or 403 `unresolved`. What is being written stays on screen.
      const gone = statusOf(error) === 404 || error?.responseData?.unresolved === true;
      if (!gone) throw error;
      if (draftRef.current?.id !== id) setSelectedId(null, { replace: true });
    }
  };

  const togglePinned = () => {
    const id = opened.id;
    const next = !opened.pinned;
    setOpened((prev) => (prev?.id === id ? { ...prev, pinned: next } : prev));
    setEntries((prev) => prev.map((g) => (g.id === id ? { ...g, pinned: next } : g)));
    writes.push(
      async () => {
        const updated = await client.guidelines.update(id, { pinned: next });
        // Its new `updatedAt` is what an edit opened next is checked against.
        // The pin shown stays: a later press may have changed it since.
        setOpened((prev) => (prev?.id === id ? { ...updated, pinned: prev.pinned } : prev));
      },
      {
        resendWhenBack: isUnknownOutcome,
        refused: (error) => notifyError(humanizeError(error, t('Failed to change that.'))),
        resync,
      },
    );
  };

  const remove = async () => {
    const ok = await confirm({
      title: t('Delete guideline?'),
      description: opened.title,
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (!ok) return;
    const id = opened.id;
    setSelectedId(null, { replace: true });
    setEntries((prev) => prev.filter((g) => g.id !== id));
    writes.push(
      async () => {
        try {
          await client.guidelines.delete(id);
        } catch (error) {
          // Already gone: a delete sent again after its answer was lost, or
          // one someone else made first.
          if (!isGone(error)) throw error;
        }
      },
      {
        resendWhenBack: isUnknownOutcome,
        refused: (error) => notifyError(humanizeError(error, t('Failed to delete the guideline.'))),
        resync,
      },
    );
  };

  const editing = draft !== null;
  // Every way out of this screen asks before it drops the text: the app's tabs
  // and links through the shared guard, and another guideline or New here.
  const typed = editing && (draft.title !== draft.base.title || draft.body !== draft.base.body);
  useUnsavedDraft(typed ? t('The guideline you have typed') : null, null, {
    one: t('The guideline you have typed is not saved. Leaving loses it.'),
  });
  const guardLeaving = useUnsavedGuard();
  // Titles are not unique and the server does not police them, so this is a
  // note and not a blocker: it is said while the title is being typed, which is
  // before there is any work to lose, and Save goes through either way.
  const titleTaken =
    editing &&
    draft.title.trim() &&
    entries.some(
      (g) => g.id !== draft.id && collationKey(g.title) === collationKey(draft.title.trim()),
    );

  // A project with no guidelines has no list to search and nothing to open:
  // one empty state across the tab, with the way to write the first.
  if (!loading && !loadError && !editing && entries.length === 0) {
    return (
      <div className="rounded-md border">
        <EmptyState
          project={project}
          title={t('No guidelines yet.')}
          className="py-16"
          action={
            canWrite && (
              <Button type="button" size="sm" onClick={startNew}>
                <Plus className="h-4 w-4" />
                {t('New guideline')}
              </Button>
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <div className="flex w-full shrink-0 flex-col overflow-hidden rounded-md border lg:w-80">
        {/* The list's own header, inside its border: the count on the left and
            New opposite it. The button used to sit in a bare row above the
            border with nothing beside it until a search box appeared, so on a
            project with a handful of guidelines it floated in mid-air. */}
        <div className="flex flex-col gap-2 border-b p-2">
          <div className="flex items-center justify-between gap-2">
            <ListCount
              shown={matched.length}
              total={entries.length}
              countLabel={(v) => t('{total} {n, plural, one {guideline} other {guidelines}}', v)}
            />
            {canWrite && (
              <Button
                type="button"
                size="sm"
                onClick={async () => {
                  if (await guardLeaving()) startNew();
                }}
              >
                <Plus className="h-4 w-4" />
                {t('New')}
              </Button>
            )}
          </div>
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={t('Search guidelines…')}
            inputClassName="h-8"
          />
        </div>

        {/* The rows and their pagers are one group, so a row's
            `last:border-b-0` still sees the last row as the last child. */}
        <div className="min-w-0">
          <ListPager {...paged} onPage={paged.setPage} position="top" />
          {loading ? (
            <Loading className="px-3 py-6 text-center" />
          ) : loadError ? (
            <p className="px-3 py-6 text-center text-sm text-destructive">{loadError}</p>
          ) : paged.pageItems.length === 0 && entries.length === 0 ? (
            <EmptyState project={project} title={t('No guidelines yet.')} className="px-3 py-6" />
          ) : paged.pageItems.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {t('Nothing matches.')}
            </p>
          ) : (
            paged.pageItems.map((entry) => (
              <GuidelineRow
                key={entry.id}
                entry={entry}
                selected={entry.id === selectedId && !editing}
                to={guidelineTo(entry.id)}
                onSelect={async (id) => {
                  if (!(await guardLeaving())) return;
                  setDraft(null);
                  setSelectedId(id);
                }}
              />
            ))
          )}
          <ListPager {...paged} onPage={paged.setPage} />
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="guideline-title">
                {t('Title')}
              </label>
              <Input
                key={draft.key}
                id="guideline-title"
                autoFocus={!draft.id}
                value={draft.title}
                maxLength={titleMax}
                spellCheck={false}
                placeholder={t('Glossing conventions')}
                aria-describedby={titleTaken ? 'guideline-title-taken' : undefined}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
              {titleTaken && (
                <p id="guideline-title-taken" className="text-xs text-muted-foreground">
                  {t('Another guideline has this title.')}
                </p>
              )}
            </div>
            <Suspended>
              <GuidelineEditor
                key={draft.key}
                value={draft.body}
                disabled={saving}
                onChange={(body) => setDraft((d) => ({ ...d, body }))}
              />
            </Suspended>
            {draft.body.length > bodyMax * COUNTER_FROM && (
              <p
                className={cn(
                  'text-xs',
                  draft.body.length > bodyMax ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {t('{n, number} of {max, number} characters', {
                  n: draft.body.length,
                  max: bodyMax,
                })}
              </p>
            )}
            <div className="flex items-center gap-2">
              <Button type="button" onClick={save} disabled={saving}>
                {t('Save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  // Someone else's save refused this one: show theirs.
                  if (overwrite) {
                    resync().catch((error) =>
                      notifyError(humanizeError(error, t('Failed to open that guideline.'))),
                    );
                  }
                  setOverwrite(false);
                  setDraft(null);
                }}
                disabled={saving}
              >
                {t('Cancel')}
              </Button>
            </div>
          </div>
        ) : opened ? (
          <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 dir="auto" className="flex items-center gap-1.5 text-lg font-semibold">
                  {opened.pinned && <Pin className="h-4 w-4 shrink-0 text-muted-foreground" />}
                  {opened.title}
                </h2>
              </div>
              {canWrite && (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={togglePinned}
                    title={opened.pinned ? t('Unpin') : t('Always send to the assistant')}
                    aria-label={opened.pinned ? t('Unpin') : t('Pin')}
                  >
                    {opened.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={startEdit}>
                    {t('Edit')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive"
                    onClick={remove}
                    title={t('Delete')}
                    aria-label={t('Delete')}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
            {opened.body ? (
              <SafeMarkdown className="max-w-3xl">{opened.body}</SafeMarkdown>
            ) : (
              <p className="text-sm text-muted-foreground">{t('Nothing written yet.')}</p>
            )}
          </div>
        ) : entries.length === 0 ? null : (
          <div className="rounded-lg border bg-card p-4">
            <p className="text-sm text-muted-foreground">{t('Open a guideline to read it.')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
