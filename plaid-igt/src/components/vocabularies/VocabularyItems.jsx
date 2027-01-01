import {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  useReducer,
} from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAddressParams } from '@ui/hooks/useAddressParams.js';
import { useDetailParam } from '@ui/hooks/useDetailParam.js';
import { createdId, isReviewed } from '@larc-iu/plaid-client';
import { useAuth } from '@/contexts/AuthContext';
import { isGone, statusOf } from '@ui/lib/errors.js';
import { canEditProject } from '@ui/domain/permissions.js';
import { AlertTriangle, History } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@ui/components/ui/tabs';
import { Button } from '@ui/components/ui/button';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { notifyError } from '@/utils/feedback';
import {
  fieldLabel,
  groupFieldsForForm,
  editableMetadata,
  reservedMetadata,
  vocabTagsetByField,
  FIELD_TYPES,
} from '@/domain/vocabFields';
import { fieldDisplayLabel } from '@/domain/vocabFieldLabels';
import {
  buildSenseTree,
  buildItemNumbers,
  fieldsForItem,
  validateVocabRefs,
  homographGroup,
  withParentSet,
  withExampleAdded,
  withExampleRemoved,
  statusFieldKey,
  itemLabel,
  morphTypeOf,
  planDeleteRefs,
  MACHINE_STATUS,
} from '@/domain/vocabDictionary';
import { dropPrecedent } from '@/domain/precedentCache';
import { changedElsewhereText, changedUnderSave, metadataPatchTo } from '@/domain/metadataPatch';
import { dropUnsavedDrafts, useUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { followIds, pendingId, settledId, stableKey } from '@ui/domain/pendingIds.js';
import { HomographDialog, ReferencedByPanel, ExamplesPanel } from './DictionaryPanels';
import { validateValue, changedValuesAllowed, entryTagsetFor } from '@/domain/tagsets';
import { useItemConcordance } from './useItemConcordance';
import { serializeVocabTsv } from '@/export/vocabTsv';
import { BulkAddDialog } from './BulkAddDialog';
import { ReplaceDialog } from './ReplaceDialog';
import { MergeDialog } from './MergeDialog';
import { fieldText, fieldEmpty } from '@/domain/vocabItemFilter';
import { EntryComments } from './EntryComments';
import { useCommentStore } from '@ui/domain/useCommentStore';
import { anchorCaption } from '@/domain/commentAnchors';
import { saveBlob, sanitizeFilename } from '@ui/lib/download.js';
import {
  NEW_ID,
  draftChanges,
  entryToSave,
  emptyFieldOf,
  overlayChanges,
  initialState,
  isDirty,
  hasTyped,
  reducer,
  seedKeyFor,
} from './vocabItemsState';
import { useEntryList } from './useEntryList';
import { useVocabEntries } from './useVocabEntries';
import { useEntryDelete } from './useEntryDelete';
import { countLinksTo, isMachineDraft, sendDeleteDrafts, sendMarkReviewed } from './machineDrafts';
import { t } from '@ui/lib/i18n.js';
import { useSenseMoves } from './useSenseMoves';
import { EntryList } from './EntryList';
import { assistantProjectOf } from '@/domain/vocabProject';
import { linksUmrProject, readRoleset, rolesetProblem } from '@/domain/vocabUmr';
import { EntryEditor } from './EntryEditor';
import { ConcordancePanel } from './ConcordancePanel';
import { EntryDialogs } from './EntryDialogs';
import { useAssistantAvailable } from '@ui/components/assistant/useAssistantAvailable.js';
import { useAskAssistant, useAssistantSubject } from '@ui/components/assistant/subject.js';
import { useWideEnoughToDock } from '@ui/components/assistant/useDock.js';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { IGT_ASSISTANT, assistantTabPath } from '../projects/assistant/adapter.js';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { EntryRestoreDialog } from './EntryRestoreDialog';
import { formatNumber } from '@ui/lib/formatNumber.js';

// The params that ride with one open entry (useDetailParam's `companions`).
const ITEM_COMPANIONS = ['parent', 'form', 'type'];

// The Entries screen of a vocabulary. The data (the entries, their usage
// counts) and the sends through `writes`, the vocabulary's entry WriteQueue,
// which outlives this screen, are in useVocabEntries; the selection lives in
// the URL; the draft, the list's scope, and the open dialog live in one
// reducer (vocabItemsState.js); the list's order and paging in useEntryList;
// and the concordance in useItemConcordance. The panes are EntryList,
// EntryEditor, ConcordancePanel, and EntryDialogs.
export const VocabularyItems = ({
  vocabularyId,
  vocabulary,
  client,
  fields,
  writes,
  // A maintainer of the vocabulary's project: renames, deletes and restores
  // entries. A writer there (`canEditEntries`) adds entries and changes
  // anything stored on one. A maintainer is a writer.
  canManage: canManageNow = true,
  canEditEntries: canEditNow = canManageNow,
  // What a reader is told instead of the controls (a node, or null).
  readOnlyNote = null,
  comments = null,
  canComment = false,
  past = null,
  historyPending = false,
  // Reads the vocabulary's fields and tagsets again, after an assistant plan
  // that may have changed them.
  onSettingsApplied = null,
  canRestore = false,
  onRestored = null,
  onOpenHistory = null,
  historyItemId = null,
}) => {
  // Re-render on comment changes, so the per-entry counts stay in step.
  useCommentStore(comments);
  // The assistant's records are keyed by the user whose store they live in.
  const { user } = useAuth();
  // Read-only from the click on a history entry, before its read lands.
  const canManage = canManageNow && !past && !historyPending;
  const canEdit = canEditNow && !past && !historyPending;
  const [restoring, setRestoring] = useState(false);

  const [state, dispatch] = useReducer(reducer, initialState);
  const { draft, scope, dialog } = state;

  // The open entry lives in `?item=` (`new` while creating one), so a reload,
  // the back button, and a link sent to someone all land on the same entry, and
  // each row in the list can be a real link. The draft follows whatever the
  // URL points at (NEW_ID = unsaved new item).
  // `?parent=` rides with `?item=new` only: "Add sense" opens the new-entry
  // form under an entry, and the entry it creates is a sense of that one. So do
  // `?form=` and `?type=`, what the link popover of a text had typed for the
  // entry, which the form opens with as if typed here.
  const [itemParam, setItemParam, itemHref] = useDetailParam('item', {
    companions: ITEM_COMPANIONS,
  });
  const [searchParams, setSearchParams] = useAddressParams();
  const selectedId = itemParam === 'new' ? NEW_ID : itemParam;
  const isNew = selectedId === NEW_ID;
  const newParent = itemParam === 'new' ? searchParams.get('parent') : null;
  const startForm = searchParams.get('form');
  const startType = searchParams.get('type');

  // `?item=` for one entry, keeping whatever else is on the URL (`?tab=`).
  const itemSlug = (id) => (id === NEW_ID ? 'new' : id);
  const parentOf = (id, parent) => (id === NEW_ID && parent ? { parent } : null);
  const itemTo = (id) => itemHref(itemSlug(id));
  const newSenseTo = (parentId) => itemHref('new', { parent: parentId });
  // The right pane's tab (`?pane=`): the entry itself, its concordance, or
  // its comments. The entry is the default and keeps the URL clean.
  const [pane, setPane, paneHref] = useTabParam(['entry', 'concordance', 'comments'], 'entry', {
    param: 'pane',
  });
  // The pane links keep the open entry, so a middle-click opens the same one.
  const { pathname } = useLocation();
  const paneTo = (name) => paneHref(pathname, name);
  const confirm = useConfirm();
  const goItem = (id, options, parent = null) =>
    setItemParam(itemSlug(id), options, parentOf(id, parent));

  // The open draft holds typing of the user's (set below, once the draft is
  // read).
  const typedRef = useRef(false);
  const entries = useVocabEntries({
    client,
    vocabularyId,
    writes,
    past,
    selectedId,
    goItem,
    dispatch,
    typedRef,
  });
  const {
    items,
    liveItems,

    setItems,
    pastTime,
    loading,
    error,
    usageCounts,
    usageKinds,
    readableProjects,
    vocabLinked,
    fetchItems,
    readNow,
    fetchUsageCounts,
    selectedIdRef,
    settleEntries,
    unseedUnlessTyped,
    sendInTurn,
    refuseMoved,
    sendPlanned,
    commitMetadata,
    foldPatches,
  } = entries;

  // Size the sticky left pane to fit from its own top to the viewport bottom, so
  // its footer is always visible without scrolling. Measured (not a guessed
  // chrome constant) so it is immune to breadcrumb wrapping, zoom, and so on.
  const paneWrapRef = useRef(null);
  const [paneMaxH, setPaneMaxH] = useState(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = paneWrapRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      // Subtract the page wrapper's bottom padding (pb-8 = 2rem) too, so a left
      // pane that's the tallest element doesn't push the document a few px past
      // the viewport (a tiny page scroll). Ceil for sub-pixel safety.
      setPaneMaxH(`calc(100vh - ${Math.max(0, Math.ceil(top))}px - 2rem)`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
    // `loading` is in here because the pane is NOT in the tree on the first
    // commit: `measure` found a null ref, returned, and a []-dep effect never
    // runs again, so the measured height never applied and the pane fell back
    // to the guessed constant this exists to replace. Only a window resize
    // ever rescued it.
  }, [loading]);

  // The open entry's concordance, loaded a batch at a time.
  const conc = useItemConcordance({
    client,
    vocabularyId,
    selectedId,
    skipId: NEW_ID,
    linked: vocabLinked,
  });

  // ---- derived from the entries ----
  const fieldNames = useMemo(() => fields.map((f) => f.name), [fields]);
  // name-ok: A15 built-in entry key
  const hasGloss = useMemo(() => fields.some((f) => f.name === 'gloss'), [fields]);
  // The editorial status field, by whatever name this vocabulary declares it.
  const statusKey = useMemo(() => statusFieldKey(fields), [fields]);
  // How entries are told apart: the dotted number ("a 1.2"), used wherever an
  // entry is named.
  const numbers = useMemo(() => buildItemNumbers(items), [items]);

  const tree = useMemo(() => buildSenseTree(items), [items]);
  // The morph type each entry goes by: its own, else its headword's.
  const typeOf = useCallback((id) => morphTypeOf(tree, id), [tree]);
  // `?parent=` as the lexicon actually has it. A stale id (the entry was
  // deleted, or the link was pasted) names nothing, and the new entry is
  // written as a headword, so every reader of it agrees on that.
  const liveNewParent = newParent && tree.byId.has(newParent) ? newParent : null;

  // field name -> the tagset governing it, the vocabulary's own (see
  // vocabFields.js). Everything below that judges a value asks this.
  const tagsetByField = useMemo(
    () => vocabTagsetByField(fields, vocabulary?.config),
    [fields, vocabulary],
  );
  const tagsetFor = useCallback((name) => tagsetByField.get(name) ?? null, [tagsetByField]);
  // Entries holding a value their field's tagset refuses (or a stray
  // delimiter). Every entry is already in memory, so the count is exact and
  // costs nothing, where the project needs a Validation tab and a query. Each
  // entry's values are read as its morph type gives (entryTagsetFor).
  const offTagsetIds = useMemo(() => {
    const out = new Set();
    if (!tagsetByField.size) return out;
    for (const it of items) {
      const read = entryTagsetFor(tagsetFor, typeOf(it.id), it.form);
      for (const name of tagsetByField.keys()) {
        if (validateValue(String(it.metadata?.[name] ?? ''), read(name)).length) {
          out.add(it.id);
          break;
        }
      }
    }
    return out;
  }, [items, typeOf, tagsetByField, tagsetFor]);
  // How many entries have nothing in the scoped field, and whether the
  // empty-only filter applies right now: it exists for a real field with
  // something to show, and is dropped by the reducer when the field changes.
  // Each entry's metadata as the form reads it: a reference to an entry that
  // is gone, a parent that is gone or loops back, and a stray sense order
  // read as none (validateVocabRefs). Reading writes nothing. The next save
  // of the entry stores what the form showed, since it sends what changed
  // from the entry as stored.
  const readMetadata = useMemo(
    () => new Map(validateVocabRefs(items, fields).patches.map((p) => [p.id, p.metadata])),
    [items, fields],
  );
  // A field holding only references to entries that are gone is empty, as
  // the form reads it.
  const emptyOf = useCallback(
    (it, field) =>
      fieldEmpty({ ...it, metadata: readMetadata.get(it.id) ?? it.metadata }, field, fields),
    [readMetadata, fields],
  );
  const emptyField = emptyFieldOf(scope.field);
  const emptyCount = useMemo(
    () => (emptyField ? items.filter((it) => emptyOf(it, emptyField)).length : 0),
    [items, emptyField, emptyOf],
  );
  useEffect(() => {
    if (!emptyField || emptyCount === 0) dispatch({ type: 'scope/clearEmptyOnly' });
  }, [emptyField, emptyCount]);
  useEffect(() => {
    if (offTagsetIds.size === 0) dispatch({ type: 'scope/clearOffTagsetOnly' });
  }, [offTagsetIds]);
  const emptyOnly = scope.emptyOnly && !!emptyField && emptyCount > 0;

  // The machine drafts (Status `machine`, what a job writes on the entries it
  // makes), listed on their own while the address says `?status=machine`, so
  // a job's report can link there. With none left the address drops it, and
  // the list is every entry again.
  const machineIds = useMemo(
    () => new Set(items.filter((it) => isMachineDraft(it, statusKey)).map((it) => it.id)),
    [items, statusKey],
  );
  const machineAsked = searchParams.get('status') === MACHINE_STATUS;
  const machineOnly = machineAsked && machineIds.size > 0;
  useEffect(() => {
    if (loading || !machineAsked || machineIds.size > 0) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('status');
        return next;
      },
      { replace: true },
    );
  }, [loading, machineAsked, machineIds, setSearchParams]);

  // An entry made a moment ago is known by a pending id until the server
  // answers (see the writes below), and `?item=` can still hold it.
  const selectedItem = useMemo(() => {
    if (!selectedId || isNew) return null;
    const id = settledId(selectedId);
    return items.find((i) => i.id === id) || null;
  }, [items, selectedId, isNew]);
  const selectedAsRead = useMemo(
    () =>
      selectedItem && {
        ...selectedItem,
        metadata: readMetadata.get(selectedItem.id) ?? selectedItem.metadata,
      },
    [selectedItem, readMetadata],
  );
  // --- the assistant docked beside the entry list ---------------------------
  // The vocabulary is the standing scope, the way a document is on Analyze. An
  // entry reaches the chat only through Ask, as a chip that clears when sent.
  //
  // A vocabulary is its OWN resource at /vocabularies/:id, with no project in
  // scope, while the assistant is per project: the service registers on one,
  // discovery is per project, and a conversation's record is keyed by it. So
  // the project has to be resolved backwards, from the projects that link this
  // vocabulary. `projects.list()` carries each project's vocabs, so that is one
  // call. The vocabulary's own project is the answer when this person can
  // read it, else the one readable project that links it. When several do
  // and the own project is not readable, the pane is not offered at all:
  // filing the thread under a project the user did not choose puts it in an
  // Assistant tab they were never on.
  // The project itself, not just its id: the panel's write gate is a question
  // about the PROJECT (a writer there may edit the corpus the assistant plans
  // over) and not about who maintains this vocabulary.
  const [assistantProject, setAssistantProject] = useState(null);
  // Whether a project that links this vocabulary annotates UMR, which is
  // what puts the roleset band on an entry. Read from the same call: ANY
  // linking project counts, unlike the assistant above, because a roleset
  // belongs to the entry rather than to one project's thread.
  const [umrLinked, setUmrLinked] = useState(false);
  useEffect(() => {
    if (!client || !vocabularyId) return undefined;
    let alive = true;
    readableProjects()
      .then((projects) => {
        if (!alive) return;
        const id = assistantProjectOf(projects, { id: vocabularyId, project: vocabulary?.project });
        setAssistantProject(id ? (projects || []).find((p) => p.id === id) || null : null);
        setUmrLinked(linksUmrProject(projects, vocabularyId));
      })
      .catch(() => {
        // Discovery of the project failed, so the pane is simply not offered.
        if (alive) {
          setAssistantProject(null);
          setUmrLinked(false);
        }
      });
    return () => {
      alive = false;
    };
    // `readableProjects` is rebuilt every render and reads the vocabulary it
    // is keyed on, so these, and the vocabulary's project (a move changes
    // it), are what the lookup depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, vocabularyId, vocabulary?.project]);
  const assistantAvailable = useAssistantAvailable(client, assistantProject?.id, IGT_ASSISTANT.app);
  // Ask sets a focus and the SHELL opens the panel on it, so in a window with
  // no room for a panel the button did nothing at all when pressed.
  const wideEnoughForAssistant = useWideEnoughToDock();

  // A rail opened from one entry lists that entry's changes, and follows the
  // entry the reader opens next.
  const followId =
    historyItemId && selectedItem && selectedItem.id !== historyItemId ? selectedItem.id : null;
  useEffect(() => {
    if (followId && onOpenHistory) onOpenHistory(followId);
  }, [followId, onOpenHistory]);

  const askAssistant = useAskAssistant();
  const askAboutEntry = () => {
    if (!selectedItem) return;
    // The reference is the one `find_entry` accepts back: the form, with its
    // homograph number after a "#". The label is what the screen shows, which
    // writes the number out rather than subscripting it.
    //
    // Straight through the provider this screen is already under. The window
    // event is the island's escape hatch, for vanilla code that has no hook to
    // call, and it had no business in React.
    const n = numbers.get(selectedItem.id);
    askAssistant({
      ref: n ? `${selectedItem.form}#${n}` : selectedItem.form,
      label: itemLabel(selectedItem, numbers),
    });
  };

  // The open entry as it is now, beside the one a past state shows.
  const liveItem = useMemo(
    () => (selectedItem ? liveItems.find((i) => i.id === selectedItem.id) || null : null),
    [liveItems, selectedItem],
  );

  const homographs = useMemo(
    () => (selectedItem ? homographGroup(items, selectedItem.id) : []),
    [items, selectedItem],
  );

  // An Entry field holds ids. The screen shows the entries they name, so the
  // search box reads the same thing rather than an id nobody types.
  const searchTextOf = useMemo(() => {
    const refs = new Set(fields.filter((f) => f.type === FIELD_TYPES.ITEM).map((f) => f.name));
    if (!refs.size) return fieldText;
    const byId = new Map(items.map((it) => [it.id, it]));
    const nameOf = (id) => itemLabel(byId.get(id), numbers);
    return (item, name) => {
      if (!refs.has(name)) return fieldText(item, name);
      const v = item.metadata?.[name];
      return (Array.isArray(v) ? v : v ? [v] : []).map(nameOf).filter(Boolean).join(' ');
    };
  }, [fields, items, numbers]);

  const list = useEntryList({
    vocabularyId,
    items,
    scope,
    emptyOnly,
    offTagsetIds,
    machineOnly,
    machineIds,
    fieldNames,
    searchTextOf,
    emptyOf,
    numbers,
    usageCounts,
    tree,
    selectedId,
  });

  // ---- the machine drafts the list shows: marked reviewed, or deleted ----
  // The toggle's address: this one with `?status=machine` on or off.
  const machineTo = (on) => {
    const next = new URLSearchParams(searchParams);
    if (on) next.set('status', MACHINE_STATUS);
    else next.delete('status');
    const query = next.toString();
    return `${pathname}${query ? `?${query}` : ''}`;
  };
  // Every draft the list shows, on every page, the search on top included.
  const shownDrafts = () => list.filteredItems.filter((it) => machineIds.has(it.id));
  // The change is shown at once over the list as drawn, and the write plans
  // from a fresh read, so an entry someone changed in between is written only
  // if it is still a draft. Once it lands the entries are read again, which
  // shows such an entry as it is (a refusal reads them again in keyedSend).
  const readAfter = async ({ landed }) => {
    if (landed && (await fetchItems({ quiet: true }))) unseedUnlessTyped();
  };
  const handleMarkReviewed = async () => {
    const shown = shownDrafts();
    if (!shown.length) return;
    const confirmed = await confirm({
      title: t('Mark {n, plural, one {# entry} other {# entries}} reviewed?', { n: shown.length }),
      confirmLabel: t('Mark reviewed'),
    });
    if (!confirmed) return;
    foldPatches(
      shown.map((it) => ({ id: it.id, metadata: { ...it.metadata, [statusKey]: 'reviewed' } })),
    );
    // An open draft shows what was stored: filled again, unless typed in.
    unseedUnlessTyped();
    const sent = await sendMarkReviewed({
      sendPlanned,
      client,
      vocabularyId,
      statusKey,
      ids: shown.map((it) => settledId(it.id)),
    });
    if (sent.error) notifyError(sent.error, t('Not marked reviewed'));
    await readAfter(sent);
  };
  const handleDeleteDrafts = async () => {
    const shown = shownDrafts();
    if (!shown.length) return;
    const ids = shown.map((it) => settledId(it.id));
    const links = (await vocabLinked()) ? await countLinksTo(client, ids) : 0;
    // What else it writes, as the single delete's question says it.
    const gone = new Set(shown.map((it) => it.id));
    const patches = planDeleteRefs(items, fields, [...gone]);
    const freesSenses = patches.some((p) => gone.has(tree.parentOf.get(p.id)));
    const of = shown.length;
    const said = [];
    if (links == null)
      said.push(
        t(
          'The links to {of, plural, one {it} other {them}} could not be counted. They are removed.',
          { of },
        ),
      );
    else if (links)
      said.push(
        of === 1
          ? t('{n, plural, one {# link to it is} other {# links to it are}} removed.', { n: links })
          : t('{n, plural, one {# link to them is} other {# links to them are}} removed.', {
              n: links,
            }),
      );
    if (patches.length)
      said.push(
        freesSenses
          ? t(
              '{n, plural, one {# entry refers} other {# entries refer}} to {of, plural, one {it. Its} other {them. Their}} senses become entries of their own, and those references are removed.',
              { n: patches.length, of },
            )
          : t(
              '{n, plural, one {# entry refers} other {# entries refer}} to {of, plural, one {it} other {them}}. Those references are removed.',
              { n: patches.length, of },
            ),
      );
    const confirmed = await confirm({
      title: t('Delete {n, plural, one {# entry} other {# entries}}?', { n: of }),
      description: said.join(' ') || undefined,
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (!confirmed) return;
    if (selectedId && gone.has(selectedId)) goItem(null, { replace: true });
    if (patches.length) foldPatches(patches);
    setItems((prev) => prev.filter((it) => !gone.has(it.id)));
    const sent = await sendDeleteDrafts({
      sendPlanned,
      client,
      user,
      vocabularyId,
      fields,
      statusKey,
      ids,
    });
    if (sent.error) notifyError(sent.error, t('Entries not deleted'));
    await readAfter(sent);
  };

  // The pending id a create has sent the URL to, until a render shows it
  // there: a refusal can arrive first.
  const creatingRef = useRef(null);
  if (creatingRef.current === selectedId) creatingRef.current = null;
  // A write that lands or is refused after this screen is left moves no one:
  // `goItem` would replace the address of the page they went to.
  useEffect(() => {
    selectedIdRef.current = selectedId;
    return () => {
      selectedIdRef.current = null;
      creatingRef.current = null;
    };
    // The ref follows every render, so only leaving matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The draft as of the latest render, for the async writes below that finish
  // a round trip later and need to know what the form was filled from.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // The entry being created and the draft as it was sent, `{ id, draft }`. What
  // is typed between Create and the form becoming that entry's is a change to
  // the entry, and stays in the form.
  const sentRef = useRef(null);
  // A refused new entry's draft, held until the form it goes back to opens.
  const refusedNewRef = useRef(null);

  // The draft follows the selection: seed it from the entry the URL names
  // whenever that changes (and once its data has arrived). The reducer keeps
  // what the draft was last filled from, so a re-fetch of the SAME entry
  // leaves the user's typing alone; the writes that do want a re-seed (a
  // save, an import, a repair) unseed it first.
  //
  // Keyed on the id the entry was first shown under, so a new entry's draft
  // is not filled again, over what is being typed, when its server id
  // replaces the pending one in the URL.
  // A past state is its own seed, so moving to it or back to now fills the
  // form from what is shown.
  const seedKey = seedKeyFor(stableKey(selectedId), newParent) + (pastTime ? `@${pastTime}` : '');
  useEffect(() => {
    if (draft.seedKey === seedKey) return;
    if (selectedId === NEW_ID && refusedNewRef.current?.seedKey === seedKey) {
      // A new entry the server refused, back in the form as it was typed.
      const back = refusedNewRef.current;
      refusedNewRef.current = null;
      dispatch({ type: 'draft/seed', seedKey, form: back.seedForm, fields: {} });
      dispatch({ type: 'draft/form', form: back.form });
      dispatch({ type: 'draft/fields', fields: back.fields });
      return;
    }
    if (!selectedId || selectedId === NEW_ID) {
      // A sense is spelled like its headword (a FLEx import gives every
      // sense the entry's form, and "adidi 1.2" reads that way), so Add sense
      // starts from that form. A new entry starts blank.
      const parent = newParent && tree.byId.get(newParent);
      // A sense opened by URL before the entries arrive waits for its
      // headword, or it would be seeded blank and never filled.
      if (newParent && !parent && loading) return;
      dispatch({ type: 'draft/seed', seedKey, form: parent?.form ?? '', fields: {} });
      if (selectedId === NEW_ID && startForm) dispatch({ type: 'draft/form', form: startForm });
      if (selectedId === NEW_ID && startType)
        dispatch({ type: 'draft/fields', fields: { morphType: startType } });
      return;
    }
    const item = selectedItem;
    if (!item) return; // not loaded yet (or gone); leave the draft as it is
    const fields = editableMetadata(readMetadata.get(item.id) ?? item.metadata);
    dispatch({ type: 'draft/seed', seedKey, form: item.form, fields });
    const sent = sentRef.current;
    sentRef.current = null;
    if (!sent || sent.id !== stableKey(selectedId)) return;
    const since = draftChanges(draftRef.current, sent.draft);
    if (since.form) dispatch({ type: 'draft/form', form: draftRef.current.form });
    if (since.keys.length)
      dispatch({
        type: 'draft/fields',
        fields: overlayChanges(fields, draftRef.current, since),
      });
  }, [
    selectedId,
    newParent,
    startForm,
    startType,
    selectedItem,
    tree,
    readMetadata,
    draft.seedKey,
    seedKey,
    loading,
  ]);

  // A row of the roleset band whose name is not an ARG or repeats another
  // (RolesetBand's onProblem). The draft's fields keep that argument as it was
  // read, so they alone would call the entry unchanged: the row still counts
  // as typed, Cancel takes it back, and Save refuses while it shows.
  const [argProblem, setArgProblem] = useState(null);
  const dirty =
    !!argProblem ||
    (isNew ? isDirty(draft, null) : selectedAsRead ? isDirty(draft, selectedAsRead) : false);
  // What leaving would lose. A new sense still holding only its headword's
  // form can be saved, but leaving it loses nothing.
  // Nor does the step from the new-entry form to the entry made from it, whose
  // draft is not the entry's yet: what was typed since counts once it is, and
  // is asked about anew (Create took the first question back).
  const typed = isNew
    ? !!argProblem || hasTyped(draft, null)
    : dirty && !(sentRef.current?.id === stableKey(selectedId) && draft.seedKey !== seedKey);
  // The draft's fields read as the morph type it has now: its own, else its
  // headword's (morphTypeOf), as the list above reads a saved entry.
  const draftTagsetFor = entryTagsetFor(
    tagsetFor,
    draft.fields?.morphType ||
      morphTypeOf(tree, isNew ? liveNewParent : (tree.parentOf.get(selectedId) ?? null)),
    draft.form,
  );
  // Only a CHANGED value is held to its tagset, so an off-tagset value an
  // import left behind does not lock the entry (see changedValuesAllowed).
  const tagsetsAllow = changedValuesAllowed(
    fields,
    draft.fields,
    (f) => draftTagsetFor(f.name),
    isNew ? {} : editableMetadata(selectedAsRead?.metadata),
  );
  // The roleset likewise: one an older entry or an import left behind does not
  // lock the entry, least of all where the band that could mend it is hidden.
  const draftRoleset = readRoleset(draft.fields);
  const rolesetRefused =
    draftRoleset !== (isNew ? '' : readRoleset(editableMetadata(selectedAsRead?.metadata)))
      ? rolesetProblem(draftRoleset)
      : null;
  const saveAllowed = tagsetsAllow && !rolesetRefused && !argProblem;

  const cancelEdit = () => {
    if (isNew) {
      // Replace: cancelling a draft undoes the step that opened it, so Back
      // should not walk into the abandoned form.
      goItem(null, { replace: true });
    } else if (selectedItem) {
      dispatch({
        type: 'draft/reset',
        form: selectedItem.form,
        fields: editableMetadata(selectedAsRead.metadata),
      });
    }
  };

  // Leaving an entry with unsaved edits asks first, whichever way out: a row,
  // a link in a panel, the vocabulary's tabs, the shell, Back, or a closed tab.
  useUnsavedDraft(typed ? 'The entry you have typed' : null, null, {
    one: t('The entry you have typed is not saved. Leaving loses it.'),
  });
  typedRef.current = typed;
  typedRef.current = typed;

  // A bulk import can fill in the very item the detail editor has open, which
  // would leave its draft showing pre-import values (and looking dirty against
  // the refreshed item). Re-seed the draft from what came back, unless the
  // user really does have unsaved edits, which stay theirs. The read waits for
  // the entry writes still queued (see fetchItems).
  const handleImported = async () => {
    const refreshed = await fetchItems({ quiet: true });
    if (!refreshed || typedRef.current) return;
    dispatch({ type: 'draft/unseed' });
    const openId = settledId(selectedIdRef.current);
    if (!openId || openId === NEW_ID) return;
    if (!refreshed.some((i) => i.id === openId)) goItem(null, { replace: true });
  };

  // What the shell's assistant panel is about while this screen is open: the
  // vocabulary, standing, the way a document is on the Analyze tab. An entry
  // reaches the chat only through Ask.
  useAssistantSubject({
    projectId: assistantProject?.id,
    projectName: assistantProject?.name,
    kind: 'lexicon',
    id: vocabularyId,
    name: vocabulary?.name,
    canWrite: canEditProject(assistantProject, user),
    contributor:
      !!assistantProject &&
      !!user &&
      isReviewed(assistantProject, user.id, { isAdmin: !!user.isAdmin }),
    onApplied: async () => {
      await Promise.all([onSettingsApplied?.(), handleImported()]);
    },
    // What `@` offers in the composer: this vocabulary's entries, by the
    // reference `find_entry` takes (the form, and its homograph number after a
    // "#"). The label writes the number out, the way the screen does. This is
    // the case the gesture exists for: two entries spelled alike are told
    // apart by a number a reader has no way to know they need.
    mentions: () => {
      const entries = items.map((item) => ({
        value: numbers.get(item.id) ? `${item.form}#${numbers.get(item.id)}` : item.form,
        label: itemLabel(item, numbers),
        hint: item.metadata?.gloss || '',
      }));
      return entries.length ? [{ group: t('Entries'), items: entries }] : [];
    },
  });

  // Throws the refusal a write to a deleted entry gets when `id` is gone,
  // saying which, by its `form`.
  const entryStillThere = (id, form) =>
    client.vocabItems.get(id).then(
      () => {},
      (err) => {
        if (![403, 404].includes(statusOf(err))) throw err;
        throw Object.assign(
          new Error(
            t('“{form}” was deleted elsewhere. Create again to add this as an entry of its own.', {
              form,
            }),
          ),
          { status: 403, method: 'POST', responseData: { unresolved: true }, parentGone: true },
        );
      },
    );

  // What a refused edit keeps for the read that follows it (see handleSave).
  const keptRef = useRef(null);

  const handleSave = async () => {
    if (!draft.form.trim()) {
      notifyError(t('The form cannot be empty'), t('Invalid form'));
      return;
    }
    if (rolesetRefused) {
      notifyError(rolesetRefused, t('Not saved'));
      return;
    }
    if (argProblem) {
      notifyError(argProblem, t('Not saved'));
      return;
    }
    if (!saveAllowed) {
      notifyError(t('A field holds a value its tagset does not accept.'), t('Not saved'));
      return;
    }
    // The structure the form does not edit (sense place, examples, import
    // identity) is carried over from the entry as it is NOW, so a renumber
    // or an example added while the form was open is not written back over
    // by this save. Read as the form reads it, so a parent that is gone is
    // stored as none.
    // An edit writes only what the person changed of what the form was built
    // from (`draft.base`), laid over the entry as stored now: a field someone
    // else saved meanwhile, which this person never touched, is neither sent
    // back nor checked.
    const stored = isNew ? null : editableMetadata(selectedAsRead?.metadata);
    const base = draft.base ?? { form: selectedItem?.form ?? '', fields: stored };
    const changes = isNew ? null : draftChanges(draft, base);
    const toSave = isNew
      ? entryToSave(draft.form, draft.fields)
      : entryToSave(
          changes.form ? draft.form : selectedItem.form,
          overlayChanges(stored, draft, changes),
        );
    const metadata = {
      ...(isNew ? {} : reservedMetadata(selectedAsRead?.metadata)),
      ...toSave.metadata,
    };
    const form = toSave.form;
    // The draft shows what was stored: the form without its markers, and the
    // type they named.
    const showSaved = () => {
      dispatch({ type: 'draft/form', form });
      const morphType = toSave.metadata.morphType;
      if (morphType && morphType !== draft.fields.morphType)
        dispatch({ type: 'draft/fields', fields: { ...draft.fields, morphType } });
    };
    // The saved entry is folded into `items` locally rather than re-fetching
    // the vocabulary: a re-fetch pulls every entry in the lexicon back over
    // the wire (thousands, for a FLEx import) to learn what we just wrote,
    // and re-seats the whole tab while it is in flight. `items` carries the
    // server's shape, so the patch mirrors it: no `metadata` key at all when
    // there is none, since that is what the API returns.
    const saved = (id, meta = metadata) => ({
      id,
      layer: vocabularyId,
      form,
      ...(Object.keys(meta).length ? { metadata: meta } : {}),
    });
    if (isNew) {
      // A second press while the first is on its way to the new entry.
      if (creatingRef.current) return;
      const withPlace = liveNewParent ? withParentSet(tree, { metadata }, liveNewParent) : metadata;
      // Each Create is an entry of its own (homonyms are ordinary), under an
      // id of its own. A create whose answer was lost is sent again until it
      // is answered, so no press is left unsure of what it made.
      const id = pendingId();
      const parent = liveNewParent;
      const parentForm = parent ? (tree.byId.get(parent)?.form ?? '') : '';
      setItems((prev) => [...prev, saved(id, withPlace)]);
      // Replace: the `?item=new` step becomes the entry it created, so Back
      // does not return to an empty form for an entry that now exists. The
      // entry the unsaved-draft guard stands in front of the form comes out
      // first: replaced, it would be a step of its own, and Back from the
      // new entry would land on the empty form.
      creatingRef.current = id;
      sentRef.current = { id, draft };
      await dropUnsavedDrafts();
      goItem(id, { replace: true });
      // Back to the new-entry form holding what is typed there, so Create
      // sends it again.
      const backToNew = ({ form: typedForm, fields: typedFields }) => {
        refusedNewRef.current = {
          seedKey: seedKeyFor(NEW_ID, parent),
          seedForm: parentForm,
          form: typedForm,
          fields: typedFields,
        };
        goItem(NEW_ID, { replace: true }, parent);
      };
      sendInTurn(
        `Add entry "${form}"`,
        async () => {
          // A sense under a headword someone else deleted since the tree was
          // read is refused as gone, and goes back to the form with what is
          // typed, rather than stored under a parent that names nothing.
          if (parent) await entryStillThere(settledId(parent), parentForm);
          const meta = followIds(withPlace);
          const created = await client.vocabItems.create(
            vocabularyId,
            form,
            Object.keys(meta).length ? meta : undefined,
            undefined,
            { id },
          );
          settleEntries(new Map([[id, createdId(created)]]));
        },
        t('Failed to save the entry'),
        {
          minted: [id],
          // A headword gone since says so by name (entryStillThere).
          answered: (err) => !!err?.parentGone,
          // The pending id names nothing now. Still open, it goes back to the
          // new-entry form.
          refused: (err) => {
            if (err?.parentGone) notifyError(err.message, t('Failed to save the entry'));
            const stillOpen = selectedIdRef.current === id || creatingRef.current === id;
            if (creatingRef.current === id) creatingRef.current = null;
            if (!stillOpen) {
              unseedUnlessTyped();
              return;
            }
            backToNew(draftRef.current);
          },
        },
      );
      return;
    }
    const item = selectedItem;
    // Once sent, what was saved is what the next save is measured from.
    dispatch({ type: 'draft/base', base: { form, fields: editableMetadata(metadata) } });
    // What the person typed and changed, laid back over the entry as stored
    // if the save is refused.
    const asTyped = { form: draft.form, fields: draft.fields };
    const fromBase = entryToSave(base.form, base.fields);
    const loaded = {
      form: fromBase.form,
      metadata: { ...reservedMetadata(selectedAsRead?.metadata), ...fromBase.metadata },
    };
    const labelOf = (key) =>
      key === 'form' ? t('Form') : fieldDisplayLabel(fields.find((f) => f.name === key) ?? key);
    setItems((prev) => prev.map((i) => (i.id === item.id ? saved(item.id) : i)));
    showSaved();
    // Only the keys the save changes are sent, so one written elsewhere
    // since this entry was loaded stays.
    const ops = metadataPatchTo(item.metadata, metadata);
    sendInTurn(
      `Edit entry "${form}"`,
      async () => {
        // A field this save changes that someone else saved since the form
        // was read is not written over: the save is refused as a conflict and
        // the entry is read again. An entry that is gone is left to the write
        // to refuse.
        const now = await client.vocabItems.get(settledId(item.id)).catch((err) => {
          if ([403, 404].includes(statusOf(err))) return null;
          throw err;
        });
        const clash =
          now && changedUnderSave(followIds(loaded), followIds({ form, metadata }), now);
        if (clash) {
          throw Object.assign(new Error(changedElsewhereText(clash, labelOf)), {
            status: 409,
            changedElsewhere: true,
          });
        }
        const update = {
          id: settledId(item.id),
          ...(form !== item.form ? { form } : {}),
          ...(ops.length ? { metadata: followIds(ops) } : {}),
        };
        if (Object.keys(update).length > 1) await client.vocabItems.bulkUpdate([update]);
      },
      t('Failed to save the entry'),
      {
        // A refusal says why. The entries are read again, and the form is
        // the entry as now stored with what the person changed (the form box
        // included) laid over it, so a second Save writes those changes on
        // purpose and nothing else. An entry that is gone takes the form away.
        answered: (err) => !!err?.changedElsewhere,
        refused: (err) => {
          if (err?.changedElsewhere) notifyError(err.message, t('Failed to save the entry'));
          if (isGone(err) || selectedIdRef.current !== item.id) return unseedUnlessTyped();
          if (err?.changedElsewhere) keptRef.current = { id: item.id, typed: asTyped, changes };
          else dispatch({ type: 'draft/reset', form: asTyped.form, fields: asTyped.fields, base });
        },
        resync: async () => {
          const list = await fetchItems({ quiet: true, inTurn: true });
          const kept = keptRef.current;
          keptRef.current = null;
          if (!kept || selectedIdRef.current !== kept.id) return list;
          const now = (list || []).find((i) => i.id === kept.id);
          if (!now) return list;
          const nowFields = editableMetadata(now.metadata);
          dispatch({
            type: 'draft/reset',
            form: kept.changes.form ? kept.typed.form : now.form,
            fields: overlayChanges(nowFields, kept.typed, kept.changes),
            base: { form: now.form, fields: nowFields },
          });
          return list;
        },
      },
    );
  };

  const {
    deleteRefPatches,
    deleteFreesSenses,
    deleteLinksChanged,
    deleteRefsChanged,
    deleteHidden,
    deleteTypesLost,
    deleting,
    openDelete,
    confirmDelete,
  } = useEntryDelete({
    entries,
    client,
    user,
    vocabularyId,
    fields,
    tree,
    selectedItem,
    dialog,
    dispatch,
    goItem,
  });

  // The open entry's row in the list, else the list's first, for focus to
  // land on when a dialog closes and what opened it is gone.
  const focusEntryList = () => {
    const pane = list.listRef.current;
    const row = pane?.querySelector('a[data-selected="true"]') ?? pane?.querySelector('a');
    row?.focus();
    return !!row;
  };

  // ---- dictionary: placing senses, examples ----
  const { handleMoveUnder, handleRaiseHeadword, handleSenseDrop, handleHomographOrder } =
    useSenseMoves({
      entries,
      client,
      vocabularyId,
      fields,
      tree,
      homographs,
      selectedId,
      dirty,
      confirm,
      dispatch,
    });
  // The examples are one list, written whole, so the write is refused when
  // someone else changed them since they were read here.
  const saveExamples = (item, metadata, label, failure) => {
    const { id, form } = item;
    return commitMetadata(id, metadata, label, failure, () =>
      refuseMoved(
        id,
        (now) =>
          !!changedUnderSave(
            followIds({ form, metadata: item.metadata }),
            followIds({ form, metadata }),
            now,
          ),
      ),
    );
  };
  const handleAddExample = async (docId, tokenId) => {
    if (!selectedItem) return;
    const next = withExampleAdded(selectedItem.metadata, { document: docId, token: tokenId });
    if (next === selectedItem.metadata) return;
    saveExamples(
      selectedItem,
      next,
      `Add an example to "${selectedItem.form}"`,
      t('Failed to add the example'),
    );
  };
  const handleRemoveExample = async (index) => {
    if (!selectedItem) return;
    saveExamples(
      selectedItem,
      withExampleRemoved(selectedItem.metadata, index),
      `Remove an example from "${selectedItem.form}"`,
      t('Failed to remove the example'),
    );
  };

  // After a restore, or its undo: back to the vocabulary as it is now, read
  // again. An entry's form or links changing moves what the Analyze tab would
  // propose for a word, so its remembered proposals go too.
  const afterRestore = async () => {
    dropPrecedent();
    await onRestored?.();
    await fetchItems({ quiet: true });
    // The form was filled from the entry as it read before the restore (the
    // list is read again only after the view leaves the past state), so it is
    // filled again from what was just read, or a Save would write the old
    // values back.
    if (!typedRef.current) dispatch({ type: 'draft/unseed' });
  };

  // ---- merging other entries with the open one (MergeDialog) ----
  // The merge ends on the survivor, so typing in the open entry is asked
  // about before it starts.
  const openMerge = async () => {
    if (typed) {
      const ok = await confirm({
        title: t('Discard unsaved changes?'),
        description: t('Merging opens the survivor.'),
        confirmLabel: t('Discard changes'),
        destructive: true,
      });
      if (!ok) return;
    }
    dispatch({ type: 'dialog/open', kind: 'merge' });
  };
  // The entries as stored now, behind the saves still on their way, so the
  // dialog shows what is lost as someone else left it, however long ago this
  // page read the list. Typing in the open entry stays.
  const readForMerge = async () => {
    const typing = typedRef.current;
    await readNow();
    if (!typing) dispatch({ type: 'draft/unseed' });
  };
  // The entry a merge just kept, until its row has focus. The list can take a
  // render or two to turn to it.
  const focusKeptRef = useRef(null);
  useEffect(() => {
    if (!focusKeptRef.current || dialog || settledId(selectedId) !== focusKeptRef.current) return;
    const drawn = list.listRef.current?.querySelector('a[data-selected="true"]');
    if (!drawn && list.listRows.some((r) => r.item.id === focusKeptRef.current)) return;
    focusKeptRef.current = null;
    focusEntryList();
  });
  const handleMerged = async (merged, survivorId) => {
    const open = settledId(selectedIdRef.current);
    if (open !== survivorId) await dropUnsavedDrafts();
    // A search that does not hold the survivor would hide it from the list.
    if (!list.filteredItems.some((it) => it.id === survivorId))
      dispatch({ type: 'scope/search', search: '' });
    setItems(merged);
    if (open === survivorId) {
      dispatch({ type: 'draft/unseed' });
      // The kept entry stays open, with the others' uses now its own.
      conc.reload();
    }
    // An entry merged away is no step to go Back to.
    else goItem(survivorId, { replace: !!open && !merged.some((it) => it.id === open) });
    list.turnToSelected();
    focusKeptRef.current = survivorId;
    dispatch({ type: 'dialog/close' });
    fetchUsageCounts();
  };
  // A merge that was refused, or whose answer never came: the entries as they
  // are now.
  const handleMergeReread = (fresh) => {
    setItems(fresh);
    unseedUnlessTyped();
    fetchUsageCounts();
  };

  // Replace works on the form (a maintainer's) and on each text field.
  const replaceable =
    canManage ||
    // name-ok: A15 built-in entry key
    fields.some((f) => f.name !== 'morphType' && f.type !== FIELD_TYPES.ITEM);

  // ---- TSV export (Form + every field + Uses) ----
  const handleExportTsv = () => {
    const tsv = serializeVocabTsv({
      items: list.filteredItems,
      allItems: items,
      fieldNames,
      fieldLabels: fields.map(fieldLabel),
      usageCounts,
      refFields: fields.filter((f) => f.type === FIELD_TYPES.ITEM).map((f) => f.name),
      numbers,
    });
    saveBlob(
      new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' }),
      `${sanitizeFilename(vocabulary?.name || 'vocabulary')}.tsv`,
    );
  };

  // The fields the open entry shows (an entry-only field is left off a
  // sense's form), in the form's groups: built-ins, custom, references. The
  // status field is lifted out to the header.
  const formGroups = useMemo(
    () =>
      groupFieldsForForm(
        // The draft carries no structure, so the entry as stored (or the
        // parent a new sense is being written under) says which fields show.
        fieldsForItem(
          fields,
          isNew ? { metadata: liveNewParent ? { parent: liveNewParent } : {} } : selectedItem,
        ),
        { statusField: statusKey },
      ),
    [fields, isNew, liveNewParent, selectedItem, statusKey],
  );

  const entryEditor = (
    <EntryEditor
      fields={fields}
      items={items}
      numbers={numbers}
      tree={tree}
      selectedId={selectedId}
      selectedItem={selectedItem}
      isNew={isNew}
      liveNewParent={liveNewParent}
      draft={draft}
      dispatch={dispatch}
      dirty={dirty}
      saveAllowed={saveAllowed}
      onRolesetProblem={setArgProblem}
      canEdit={canEdit}
      canManage={canManage}
      readOnlyNote={!canEditNow && !past && !historyPending ? readOnlyNote : null}
      tagsetFor={draftTagsetFor}
      statusKey={statusKey}
      formGroups={formGroups}
      umrLinked={umrLinked}
      homographs={homographs}
      usageCounts={usageCounts}
      usageKinds={past ? null : usageKinds}
      itemTo={itemTo}
      newSenseTo={newSenseTo}
      onSave={handleSave}
      onCancel={cancelEdit}
      onDelete={openDelete}
      onMerge={openMerge}
      onMoveUnder={handleMoveUnder}
      onRaiseHeadword={handleRaiseHeadword}
      onSenseDrop={handleSenseDrop}
      // Reordering writes the entries, so for a reader the number is only a number.
      onOpenHomographs={
        canEdit ? () => dispatch({ type: 'dialog/open', kind: 'homograph' }) : undefined
      }
    />
  );

  if (loading) {
    return <Loading label={t('Loading entries…')} className="py-6 text-center" />;
  }

  if (error) {
    return (
      <div className="rounded-md border border-destructive/50 bg-destructive/5 p-3">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div className="text-sm">
            <p className="font-medium text-destructive">{t('Error')}</p>
            <p className="mt-1 text-muted-foreground">{error}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={paneWrapRef} className="flex flex-col gap-4 md:flex-row md:items-start">
      <EntryList
        list={list}
        scope={scope}
        dispatch={dispatch}
        emptyOnly={emptyOnly}
        emptyField={emptyField}
        emptyCount={emptyCount}
        offTagsetIds={offTagsetIds}
        machineCount={machineIds.size}
        machineOnly={machineOnly}
        machineTo={machineTo}
        onMarkReviewed={canEdit ? handleMarkReviewed : null}
        onDeleteDrafts={canManage ? handleDeleteDrafts : null}
        items={items}
        fieldNames={fieldNames}
        hasGloss={hasGloss}
        selectedId={selectedId}
        numbers={numbers}
        comments={comments}
        usageCounts={usageCounts}
        canEdit={canEdit}
        canReplace={replaceable}
        itemTo={itemTo}
        maxHeight={paneMaxH}
        onBulkAdd={() => dispatch({ type: 'dialog/open', kind: 'bulk' })}
        onReplace={() => dispatch({ type: 'dialog/open', kind: 'replace' })}
        onExport={handleExportTsv}
      />

      {/* ---- right pane: the entry, its concordance, its comments ---- */}
      <div className="min-w-0 flex-1">
        {!selectedId ? (
          <div className="flex min-h-[24rem] items-center justify-center rounded-lg border border-dashed bg-card/50">
            <p className="text-sm text-muted-foreground">
              {canEdit ? t('Select an entry, or click “New” to add one.') : t('Select an entry.')}
            </p>
          </div>
        ) : (
          // The new-entry form stands where the entry's own does, without the
          // tabs, so Create keeps the boxes, the caret and what is being typed.
          <Tabs value={isNew ? 'entry' : pane} onValueChange={setPane}>
            {/* Ask shares the tab strip's row rather than taking one of its
                  own. In its own row it floated in the right margin with
                  nothing around it, and because it comes and goes with the
                  selection it moved the tabs down whenever an entry was
                  chosen. Here the row's height is the strip's, so nothing
                  reflows either way. Just "Ask": the entry it is about is the
                  heading directly below, so naming it in the label repeated a
                  fact from a centimetre away. */}
            {!isNew && (
              <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <TabsList>
                  <TabsTrigger value="entry" to={paneTo('entry')}>
                    {t('Entry')}
                  </TabsTrigger>
                  <TabsTrigger value="concordance" to={paneTo('concordance')}>
                    {t('Concordance')}
                    {conc.concPlan && (
                      <span className="rounded-full bg-muted px-1.5 text-[10px] leading-4 tabular-nums">
                        {formatNumber(conc.concPlan.totalHits)}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="comments" to={paneTo('comments')}>
                    {t('Comments')}
                    {(comments?.countFor(selectedId) ?? 0) > 0 && (
                      <span className="rounded-full bg-muted px-1.5 text-[10px] leading-4 tabular-nums">
                        {comments.countFor(selectedId)}
                      </span>
                    )}
                  </TabsTrigger>
                </TabsList>
                <div className="flex shrink-0 items-center gap-2">
                  {past && selectedItem && !liveItem && (
                    <span className="text-xs text-muted-foreground">{t('Deleted since')}</span>
                  )}
                  {past && selectedItem && canRestore && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setRestoring(true)}
                    >
                      {t('Restore')}
                    </Button>
                  )}
                  {!past && selectedItem && onOpenHistory && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => onOpenHistory(selectedItem.id)}
                    >
                      <History className="h-3.5 w-3.5" /> {t('History')}
                    </Button>
                  )}
                  {!past && assistantAvailable && selectedItem && wideEnoughForAssistant && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="shrink-0 gap-1.5"
                      onClick={askAboutEntry}
                      title={t('Ask the assistant about this entry')}
                    >
                      <AssistantMark className="h-3.5 w-3.5" />
                      {t('Ask')}
                    </Button>
                  )}
                  {/* No panel on a window this narrow, so no Ask: the project's
                    Assistant tab in its place, the one way to the assistant here. */}
                  {!past &&
                    assistantProject &&
                    assistantAvailable &&
                    selectedItem &&
                    !wideEnoughForAssistant && (
                      <Button variant="ghost" size="sm" className="shrink-0 gap-1.5" asChild>
                        <Link to={assistantTabPath(assistantProject.id)}>
                          <AssistantMark className="h-3.5 w-3.5" />
                          {t('Assistant')}
                        </Link>
                      </Button>
                    )}
                </div>
              </div>
            )}

            <TabsContent value="entry" className={isNew ? 'mt-0' : undefined}>
              <div className="flex flex-col gap-4">
                {/* An entry the URL names that is not among the entries: deleted
                    elsewhere (a save to it is refused), or not made yet at the
                    past state shown. No form, so nothing invites edits that
                    cannot land. */}
                {isNew || selectedItem ? (
                  entryEditor
                ) : (
                  <div className="flex min-h-[12rem] items-center justify-center rounded-lg border border-dashed bg-card/50">
                    <p className="text-sm text-muted-foreground">
                      {past
                        ? t('Not in the vocabulary at this time.')
                        : t('This entry was deleted.')}
                    </p>
                  </div>
                )}
                {selectedItem && (
                  <>
                    <ExamplesPanel
                      item={selectedItem}
                      client={client}
                      linkedTokenIds={
                        conc.concPlan && !conc.concPlan.hitIdsCapped ? conc.concPlan.hitIds : null
                      }
                      canEdit={canEdit}
                      onRemove={handleRemoveExample}
                    />
                    <ReferencedByPanel
                      item={selectedItem}
                      items={items}
                      fields={fields}
                      numbers={numbers}
                      itemTo={itemTo}
                    />
                  </>
                )}
              </div>
            </TabsContent>

            <TabsContent value="concordance">
              <ConcordancePanel
                conc={conc}
                selectedItem={selectedItem}
                canEdit={canEdit}
                onAddExample={handleAddExample}
              />
            </TabsContent>

            <TabsContent value="comments">
              {selectedItem && comments && (
                <div className="rounded-lg border bg-card">
                  <div className="flex items-center justify-between border-b px-4 py-2">
                    <span className="text-sm font-medium">{t('Comments')}</span>
                    {comments.countFor(selectedItem.id) > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {comments.countFor(selectedItem.id)}
                      </span>
                    )}
                  </div>
                  <div className="px-4 py-3">
                    <EntryComments
                      store={comments}
                      itemId={selectedItem.id}
                      caption={anchorCaption({
                        kind: 'entry',
                        label: selectedItem.form,
                        detail: hasGloss ? selectedItem.metadata?.gloss || '' : '',
                      })}
                      canWrite={canComment}
                      // An entry deleted since takes no comment.
                      canPost={canComment && !(past && !liveItem)}
                      canDeleteAny={canManage}
                    />
                  </div>
                </div>
              )}
            </TabsContent>
          </Tabs>
        )}
      </div>

      {homographs.length > 1 && (
        <HomographDialog
          open={dialog?.kind === 'homograph'}
          onOpenChange={(o) => {
            if (!o) dispatch({ type: 'dialog/close' });
          }}
          group={homographs}
          currentId={tree.rootOf.get(selectedId)}
          onReorder={handleHomographOrder}
        />
      )}

      <BulkAddDialog
        open={dialog?.kind === 'bulk'}
        onOpenChange={(o) => {
          if (!o) dispatch({ type: 'dialog/close' });
        }}
        vocabularyId={vocabularyId}
        vocabularyName={vocabulary?.name}
        vocabulary={vocabulary}
        fields={fields}
        tagsetFor={tagsetFor}
        existingItems={items}
        client={client}
        send={sendPlanned}
        onImported={handleImported}
      />

      {replaceable && (
        <ReplaceDialog
          open={dialog?.kind === 'replace'}
          onOpenChange={(o) => {
            if (!o) dispatch({ type: 'dialog/close' });
          }}
          vocabularyId={vocabularyId}
          vocabularyName={vocabulary?.name}
          fields={fields}
          tagsetFor={tagsetFor}
          morphTypeOf={typeOf}
          items={items}
          numbers={numbers}
          canRename={canManage}
          client={client}
          send={sendPlanned}
          onApplied={handleImported}
        />
      )}

      {dialog?.kind === 'merge' && canManage && (
        <MergeDialog
          openedId={selectedId}
          items={items}
          tree={tree}
          usageCounts={usageCounts}
          fields={fields}
          numbers={numbers}
          client={client}
          vocabularyId={vocabularyId}
          ready={readForMerge}
          linked={vocabLinked}
          onMerged={handleMerged}
          onReread={handleMergeReread}
          focusAfterClose={focusEntryList}
          onClose={() => dispatch({ type: 'dialog/close' })}
        />
      )}

      {past && selectedItem && (
        <EntryRestoreDialog
          open={restoring}
          onOpenChange={setRestoring}
          client={client}
          user={user}
          vocabularyId={vocabularyId}
          asOf={pastTime}
          past={selectedItem}
          live={liveItem}
          label={itemLabel(selectedItem, numbers)}
          fields={fields}
          onRestored={afterRestore}
        />
      )}

      <EntryDialogs
        dialog={dialog}
        dispatch={dispatch}
        selectedItem={selectedItem}
        numbers={numbers}
        usageCounts={usageCounts}
        deleteRefPatches={deleteRefPatches}
        deleteFreesSenses={deleteFreesSenses}
        deleteLinksChanged={deleteLinksChanged}
        deleteRefsChanged={deleteRefsChanged}
        deleteHidden={deleteHidden?.id === selectedItem?.id ? deleteHidden : null}
        deleteTypesLost={deleteTypesLost}
        deleting={deleting}
        onConfirmDelete={confirmDelete}
        focusAfterClose={focusEntryList}
      />
    </div>
  );
};
