import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight, CornerLeftUp, X, FileText, Merge, Plus } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@ui/components/ui/dialog';
import { cn } from '@ui/lib/utils';
import { fieldDisplayName } from '@/domain/vocabFieldLabels';
import {
  descendantsOf,
  referencesTo,
  refIds,
  withRefIds,
  allExamples,
} from '@/domain/vocabDictionary';
import { loadConcordanceGroups, sentenceTo } from './vocabConcordance';
import { ItemPicker } from './ItemPicker';
import { FormLabel } from './FormLabel';
import { MarkedText } from '@ui/components/shared/MarkedText.jsx';
import { StackedSentence } from './StackedSentence';
import { NoteLine } from '@/components/projects/search/NoteLine.jsx';
import { t, tx } from '@ui/lib/i18n.js';

// The dictionary panels of an entry: where it sits in its sense tree, what
// refers to it, and its examples.

/** An entry named inline as a link to it: form, number, gloss. */
const ItemLink = ({ item, numbers, itemTo, className }) => {
  return (
    <Link to={itemTo(item.id)} className={cn('no-underline hover:underline', className)}>
      <FormLabel form={item.form} index={numbers?.get(item.id)} className="font-medium" />
      {item.metadata?.gloss ? (
        <span className="ml-1 text-xs text-muted-foreground">{String(item.metadata.gloss)}</span>
      ) : null}
    </Link>
  );
};

const Chip = ({ children, onRemove, disabled }) => (
  <span className="inline-flex max-w-full items-center gap-1 rounded-sm border bg-muted/40 px-1.5 py-0.5 text-sm">
    {children}
    {!disabled && onRemove && (
      <button
        type="button"
        aria-label={t('Remove')}
        onClick={onRemove}
        className="rounded-sm p-0.5 text-muted-foreground hover:text-destructive"
      >
        <X className="h-3 w-3" />
      </button>
    )}
  </span>
);

/**
 * The input for a reference field on the entry form: the entries it names as
 * chips (each a link), and a picker to add one. A single field's picker goes
 * away once it holds an entry.
 */
export const ItemRefField = ({
  id,
  field,
  values,
  onChange,
  items,
  numbers,
  itemTo,
  selfId,
  disabled,
}) => {
  const ids = refIds({ metadata: values }, field);
  const byId = useMemo(() => new Map((items || []).map((it) => [it.id, it])), [items]);
  const exclude = useMemo(() => new Set([selfId, ...ids].filter(Boolean)), [selfId, ids]);
  const set = (next) => onChange(withRefIds(values, field, next));
  return (
    <div className="flex flex-col gap-1.5">
      {ids.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ids.map((x) => {
            const it = byId.get(x);
            return (
              <Chip key={x} disabled={disabled} onRemove={() => set(ids.filter((y) => y !== x))}>
                {it ? (
                  <ItemLink item={it} numbers={numbers} itemTo={itemTo} />
                ) : (
                  <span className="text-muted-foreground">{t('(missing entry)')}</span>
                )}
              </Chip>
            );
          })}
        </div>
      )}
      {(field.many || ids.length === 0) && !disabled && (
        <ItemPicker
          // What is typed to find an entry belongs to the entry it is typed on.
          key={selfId ?? 'new'}
          id={id}
          items={items}
          numbers={numbers}
          exclude={exclude}
          onPick={(x) => set([...ids, x])}
          placeholder={t('Find an entry for {field}…', { field: fieldDisplayName(field.name) })}
        />
      )}
    </div>
  );
};

/**
 * Where the entry sits: "Entry", or "Sense N of <parent>", with the number
 * editable, then the entry's whole sense tree, unfolded on demand. Moving is
 * done by dragging in the tree: above or below a sense to reorder, onto one
 * to nest under it, onto Own entry to free it, onto Another entry to pick
 * where it goes. A lone entry has nothing to drag, so it keeps a picker.
 */
export const EntryPlace = ({
  item,
  tree,
  items,
  numbers,
  itemTo,
  canEdit,
  onMoveUnder,
  onRaiseHeadword,
  onDrop,
  onReorderHomographs,
  newSenseTo,
  // Opens the Merge dialog on this entry, or null for someone who may not.
  onMerge = null,
}) => {
  // Which item the picker is choosing a parent for: this one (the lone
  // entry's link) or one dropped on Another entry.
  const [pickFor, setPickFor] = useState(null);
  const parentId = tree.parentOf.get(item.id);
  const parent = parentId ? tree.byId.get(parentId) : null;
  const number = tree.numberOf.get(item.id);
  const exclude = useMemo(
    () =>
      pickFor ? new Set([pickFor, ...descendantsOf(tree, pickFor).map((d) => d.id)]) : new Set(),
    [tree, pickFor],
  );
  const root = tree.byId.get(tree.rootOf.get(item.id));
  const senseCount = root ? descendantsOf(tree, root.id).length : 0;
  const [treeOpen, setTreeOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {parent && (
          <span>
            {tx('Sense <num>{n}</num> of {parent}', {
              n: numbers?.get(item.id) ?? number,
              parent: <ItemLink key="parent" item={parent} numbers={numbers} itemTo={itemTo} />,
              num: (c) => <span className="tabular-nums">{c}</span>,
            })}
          </span>
        )}
        {senseCount > 0 && (
          <button
            type="button"
            aria-expanded={treeOpen}
            onClick={() => setTreeOpen((v) => !v)}
            className="inline-flex items-center gap-0.5 text-primary hover:underline"
          >
            {treeOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {t('Senses')}
          </button>
        )}
        <Popover open={!!pickFor} onOpenChange={(o) => !o && setPickFor(null)}>
          {canEdit && (
            <PopoverTrigger asChild>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-primary hover:underline"
                onClick={() => setPickFor(item.id)}
              >
                <CornerLeftUp className="h-3 w-3" /> {t('Set parent')}
              </button>
            </PopoverTrigger>
          )}
          <PopoverContent align="start" className="flex w-80 flex-col gap-2 p-2">
            <ItemPicker
              autoFocus
              items={items}
              numbers={numbers}
              exclude={exclude}
              onPick={(id) => {
                const moving = pickFor;
                setPickFor(null);
                onMoveUnder(moving, id);
              }}
              placeholder={t('Find the entry')}
            />
          </PopoverContent>
        </Popover>
        {/* Beside Set parent rather than inside its popover. It was in there,
            and a lexicographer looking for exactly this gesture read the row,
            found Set parent and Add sense, and concluded the app could not do
            it. Only the open entry can be raised: a row dropped on Move to
            other entry is choosing among the entries that already exist. */}
        {canEdit && (
          <button
            type="button"
            title={t(
              'A new entry over this one, with the same form. This one becomes its first sense.',
            )}
            className="inline-flex items-center gap-1 text-primary hover:underline"
            onClick={() => onRaiseHeadword(item.id)}
          >
            <Plus className="h-3 w-3" /> {t('Add headword')}
          </button>
        )}
        {canEdit && (
          <Link
            to={newSenseTo(item.id)}
            className="inline-flex items-center gap-1 text-primary no-underline hover:underline"
          >
            <Plus className="h-3 w-3" /> {t('Add sense')}
          </Link>
        )}
        {onMerge && (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-primary hover:underline"
            onClick={onMerge}
          >
            <Merge className="h-3 w-3" /> {t('Merge')}
          </button>
        )}
      </div>
      {treeOpen && senseCount > 0 && root && (
        <SenseTree
          root={root}
          current={item.id}
          tree={tree}
          numbers={numbers}
          itemTo={itemTo}
          canEdit={canEdit}
          onDrop={onDrop}
          onPickEntry={(id) => setPickFor(id)}
          onReorderHomographs={onReorderHomographs}
        />
      )}
    </div>
  );
};

// Which part of a row the pointer is over: the top and bottom quarters mean
// before and after it, the middle means into it.
const zoneAt = (event) => {
  const r = event.currentTarget.getBoundingClientRect();
  const y = (event.clientY - r.top) / Math.max(1, r.height);
  return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'into';
};

/**
 * The whole entry as a tree, for getting around it and rearranging it: the
 * headword and every sense under it, depth-first and numbered, each a link,
 * the open one marked. Rows drag; while one is in the air two extra rows
 * appear at the top to drop it on: Own entry, and Another entry.
 */
const SenseTree = ({
  root,
  current,
  tree,
  numbers,
  itemTo,
  canEdit,
  onDrop,
  onPickEntry,
  onReorderHomographs,
}) => {
  const rows = [{ item: root, depth: 0 }];
  const walk = (id, depth) => {
    for (const c of tree.childrenOf.get(id) || []) {
      rows.push({ item: c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(root.id, 1);
  const [dragId, setDragId] = useState(null);
  const [over, setOver] = useState(null); // {id, zone} | 'root' | 'pick' | null
  const banned = useMemo(
    () => (dragId ? new Set([dragId, ...descendantsOf(tree, dragId).map((d) => d.id)]) : new Set()),
    [tree, dragId],
  );
  const end = () => {
    setDragId(null);
    setOver(null);
  };
  // The two places outside the tree a row can be dropped. Always there
  // when the tree can be edited, so the ways out are visible before a drag
  // starts; they light up while one is in the air.
  const dropZone = (key, label, onDropHere) => (
    <li
      key={key}
      data-drop={key}
      onDragOver={(e) => {
        if (!dragId) return;
        e.preventDefault();
        setOver(key);
      }}
      onDragLeave={() => setOver((o) => (o === key ? null : o))}
      onDrop={(e) => {
        if (!dragId) return;
        e.preventDefault();
        onDropHere();
        end();
      }}
      className={cn(
        'mx-2 my-0.5 rounded-sm border border-dashed px-2 py-0.5 text-xs text-muted-foreground/70',
        dragId && 'text-muted-foreground',
        over === key && 'border-primary bg-accent text-foreground',
      )}
    >
      {label}
    </li>
  );
  return (
    <ul className="max-h-72 overflow-y-auto rounded-md border bg-muted/20 py-1 text-sm">
      {canEdit && (
        <li className="px-3 pb-0.5 pt-1 text-[10px] uppercase tracking-wide text-muted-foreground/70">
          {t('Drag a sense to')}
        </li>
      )}
      {canEdit &&
        dropZone('root', t('Make separate entry'), () => onDrop(dragId, { kind: 'root' }))}
      {canEdit && dropZone('pick', t('Move to other entry'), () => onPickEntry(dragId))}
      {rows.map(({ item, depth }) => {
        const isCurrent = item.id === current;
        const isOver = over && over.id === item.id;
        const zone = isOver ? over.zone : null;
        const canTake = dragId && !banned.has(item.id);
        return (
          <li
            key={item.id}
            data-sense={item.id}
            aria-current={isCurrent ? 'true' : undefined}
            draggable={canEdit}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', item.id);
              setDragId(item.id);
            }}
            onDragEnd={end}
            onDragOver={(e) => {
              if (!canTake) return;
              e.preventDefault();
              // An entry (the root) has nothing before or after it.
              const z = depth === 0 ? 'into' : zoneAt(e);
              setOver((o) => (o?.id === item.id && o.zone === z ? o : { id: item.id, zone: z }));
            }}
            onDragLeave={() => setOver((o) => (o?.id === item.id ? null : o))}
            onDrop={(e) => {
              if (!canTake) return;
              e.preventDefault();
              onDrop(dragId, { kind: depth === 0 ? 'into' : zoneAt(e), id: item.id });
              end();
            }}
            className={cn(
              'relative flex items-baseline gap-2 py-0.5 pr-3',
              canEdit &&
                'cursor-grab [&_a]:underline [&_a]:decoration-dotted [&_a]:underline-offset-2 [&_.igt-sense-self]:underline [&_.igt-sense-self]:decoration-dotted [&_.igt-sense-self]:underline-offset-2',
              isCurrent && 'bg-accent/60',
              dragId === item.id && 'opacity-40',
              zone === 'into' && 'bg-accent ring-1 ring-inset ring-primary',
              zone === 'before' && 'shadow-[inset_0_2px_0_0_hsl(var(--primary))]',
              zone === 'after' && 'shadow-[inset_0_-2px_0_0_hsl(var(--primary))]',
            )}
            style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}
          >
            {depth === 0 ? (
              <HomographNumber
                number={numbers?.get(item.id) || ''}
                onOpen={onReorderHomographs}
                className="w-12 shrink-0 text-right text-xs"
              />
            ) : (
              <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {numbers?.get(item.id) ?? tree.numberOf.get(item.id)}
              </span>
            )}
            <span className="min-w-0 truncate">
              {isCurrent ? (
                <>
                  <span dir="auto" className="igt-sense-self font-medium">
                    {item.form}
                  </span>
                  {item.metadata?.gloss ? (
                    <span dir="auto" className="ms-1 text-xs text-muted-foreground">
                      {String(item.metadata.gloss)}
                    </span>
                  ) : null}
                </>
              ) : (
                <ItemLink item={item} itemTo={itemTo} />
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
};

/**
 * An entry's homograph number. A button that opens the dialog to reorder the
 * entries spelled that way, when there are any: with no `onOpen` the number is
 * just a number, which is what a lone headword with senses has.
 */
export const HomographNumber = ({ number, onOpen, className }) => {
  if (!number) return <span className={className} />;
  if (!onOpen)
    return <span className={cn('tabular-nums text-muted-foreground', className)}>{number}</span>;
  return (
    <button
      type="button"
      title={t('Reorder the entries spelled this way')}
      aria-label={t('{number}. Reorder the entries spelled this way', { number })}
      onClick={onOpen}
      className={cn(
        'rounded-sm px-0.5 tabular-nums text-muted-foreground underline decoration-dotted underline-offset-2 hover:bg-accent hover:text-foreground',
        className,
      )}
    >
      {number}
    </button>
  );
};

/**
 * The entries that share a form, in order, for dragging into a new order.
 * Each drop writes the numbers straight away.
 */
export const HomographDialog = ({ open, onOpenChange, group, currentId, onReorder }) => {
  const [dragId, setDragId] = useState(null);
  const [overIdx, setOverIdx] = useState(null);
  const form = group[0]?.form ?? '';
  const end = () => {
    setDragId(null);
    setOverIdx(null);
  };
  // Where a drop over row `i` lands, as an index in the list without the
  // dragged row: before or after that row.
  const landing = (e, i) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const before = e.clientY - rect.top < rect.height / 2;
    const from = group.findIndex((x) => x.id === dragId);
    return i - (from < i ? 1 : 0) + (before ? 0 : 1);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('Entries spelled “{form}”', { form })}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t('Drag to reorder. The order is their number.')}
        </p>
        <ol className="divide-y rounded-md border">
          {group.map((r, i) => (
            <li
              key={r.id}
              data-homograph={r.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', r.id);
                setDragId(r.id);
              }}
              onDragEnd={end}
              onDragOver={(e) => {
                if (!dragId || dragId === r.id) return;
                e.preventDefault();
                setOverIdx(landing(e, i));
              }}
              onDrop={(e) => {
                if (!dragId || dragId === r.id) return;
                e.preventDefault();
                // Where the LAST dragover said, not where this event says: a
                // layout shift between the two would move the rows under
                // the pointer.
                const at = overIdx ?? landing(e, i);
                const ids = group.map((x) => x.id).filter((id) => id !== dragId);
                ids.splice(at, 0, dragId);
                onReorder(ids);
                end();
              }}
              className={cn(
                'flex cursor-grab items-baseline gap-3 px-3 py-1.5 text-sm',
                r.id === currentId && 'bg-accent/60',
                dragId === r.id && 'opacity-40',
                // The landing line: above the row that would follow the
                // dropped one, or under the last row.
                overIdx != null &&
                  i === overIdx + (group.findIndex((x) => x.id === dragId) < overIdx ? 1 : 0) &&
                  'shadow-[inset_0_2px_0_0_hsl(var(--primary))]',
                overIdx != null &&
                  i === group.length - 1 &&
                  overIdx >= group.length - 1 &&
                  'shadow-[inset_0_-2px_0_0_hsl(var(--primary))]',
              )}
            >
              <span className="w-6 shrink-0 text-right tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <span
                dir="auto"
                className="font-medium underline decoration-dotted underline-offset-2"
              >
                {r.form}
              </span>
              {r.metadata?.gloss ? (
                <span dir="auto" className="truncate text-xs text-muted-foreground">
                  {String(r.metadata.gloss)}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  );
};

/** Everything that points at this entry, computed, read-only. */
export const ReferencedByPanel = ({ item, items, fields, numbers, itemTo }) => {
  const refs = useMemo(
    () => referencesTo(items, fields, item.id).filter((r) => r.field),
    [items, fields, item.id],
  );
  if (!refs.length) return null;
  return (
    <div className="rounded-lg border bg-card">
      <div className="border-b px-4 py-2">
        <span className="text-sm font-medium">{t('Referenced by')}</span>
      </div>
      <ul className="divide-y">
        {refs.map((r, i) => (
          <li key={i} className="flex items-center gap-2 px-4 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">
              <ItemLink item={r.item} numbers={numbers} itemTo={itemTo} />
            </span>
            <span className="text-xs text-muted-foreground">{fieldDisplayName(r.field.name)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/**
 * One sentence of context, as the concordance and the examples draw it.
 * `segmented` sets the segmentation under every word with a morpheme hit,
 * where the row otherwise does so only for a word its forms do not spell.
 */
export const ContextRow = ({ row, to, segmented = false }) => {
  const stacks = segmented ? row.segmentations : row.stacks;
  const body = (
    <>
      <p className="text-sm text-foreground">
        <span className="mr-2 text-xs text-muted-foreground">#{row.sentenceIndex + 1}</span>
        {stacks?.length ? (
          <StackedSentence text={row.text} marks={row.marks} stacks={stacks} />
        ) : (
          <MarkedText text={row.text} marks={row.marks} />
        )}
      </p>
      {row.notes?.length > 0 && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          <NoteLine notes={row.notes} />
        </p>
      )}
      {row.translation && (
        <p dir="auto" className="mt-0.5 text-xs italic text-muted-foreground">
          ‘{row.translation}’
        </p>
      )}
    </>
  );
  // Without a project (an unreadable one) there is nowhere to go, so the row
  // is just text.
  return to ? (
    <Link
      to={to}
      className="block min-w-0 flex-1 px-3 py-1.5 text-left no-underline hover:bg-muted/50"
      title={t('Open in Analyze (middle-click for a new tab)')}
    >
      {body}
    </Link>
  ) : (
    <div className="block min-w-0 flex-1 px-3 py-1.5 text-left">{body}</div>
  );
};

/**
 * The entry's examples, resolved live: a reference is looked up in its
 * document and shown in context, or marked as gone when the token no longer
 * exists or no longer links here. A document of a project the viewer cannot
 * open is not gone, and its example is not theirs to remove: core refuses it
 * 403 without `unresolved`, which it adds only for an id that resolves to
 * nothing (deleted or never there). Imported text examples show as text.
 *
 * `linkedTokenIds` is the concordance plan's set of tokens linked to this
 * entry (null while loading, or when the plan was capped and cannot say).
 */
export const ExamplesPanel = ({ item, client, linkedTokenIds, canEdit, onRemove }) => {
  const examples = useMemo(() => allExamples(item), [item]);
  const refKey = examples
    .filter((e) => e.document)
    .map((e) => `${e.document}/${e.token}`)
    .join(',');
  const [resolved, setResolved] = useState(null); // Map "doc/token" -> {row, projectId, docName} | null
  const [refusedDocs, setRefusedDocs] = useState(() => new Set());
  const [failedDocs, setFailedDocs] = useState(() => new Set());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!refKey) {
      setResolved(new Map());
      return undefined;
    }
    let alive = true;
    setLoading(true);
    const refs = examples.filter((e) => e.document);
    const byDoc = new Map();
    for (const r of refs) byDoc.set(r.document, (byDoc.get(r.document) || 0) + 1);
    const tokenIds = new Set(refs.map((r) => r.token));
    (async () => {
      const out = new Map();
      const refused = new Set();
      const failed = new Set();
      await Promise.all(
        [...byDoc.entries()].map(async ([docId, n]) => {
          try {
            const [g] = await loadConcordanceGroups(client, tokenIds, [[docId, n]], {
              morphemes: true,
            });
            for (const row of g.rows) {
              for (const tokenId of row.tokenIds || []) {
                if (tokenIds.has(tokenId))
                  out.set(`${docId}/${tokenId}`, {
                    row,
                    projectId: g.projectId,
                    docName: g.docName,
                  });
              }
            }
          } catch (err) {
            // A deleted document leaves its references shown as gone. A read
            // that failed says nothing about them.
            const gone =
              err?.status === 404 || (err?.status === 403 && err.responseData?.unresolved === true);
            if (gone) return;
            (err?.status === 403 ? refused : failed).add(docId);
          }
        }),
      );
      if (!alive) return;
      setRefusedDocs(refused);
      setFailedDocs(failed);
      setResolved(out);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refKey]);

  if (!examples.length) return null;
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <span className="text-sm font-medium">{t('Examples')}</span>
        <span className="text-xs text-muted-foreground">{examples.length}</span>
      </div>
      <ol className="divide-y">
        {examples.map((ex, i) => {
          if (!ex.document) {
            return (
              <li key={i} className="flex items-start gap-2 px-1 py-1">
                <span className="w-6 shrink-0 pt-1.5 text-right text-xs tabular-nums text-muted-foreground">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1 px-3 py-1.5 text-sm">
                  <span dir="auto">{ex.text}</span>
                  {ex.translation && (
                    <span dir="auto" className="block text-xs italic text-muted-foreground">
                      ‘{ex.translation}’
                    </span>
                  )}
                </div>
                {canEdit && (
                  <button
                    type="button"
                    aria-label={t('Remove example')}
                    onClick={() => onRemove(i)}
                    className="mt-1.5 rounded-md p-1 text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            );
          }
          const hit = resolved?.get(`${ex.document}/${ex.token}`) || null;
          const unlinked = linkedTokenIds && !linkedTokenIds.has(ex.token);
          // Until the first lookup has answered (`resolved` null), a missing
          // hit is not yet a missing example.
          const pending = loading || resolved == null;
          const refused = !pending && !hit && refusedDocs.has(ex.document);
          const failed = !pending && !hit && failedDocs.has(ex.document);
          const gone = !pending && !refused && !failed && (!hit || unlinked);
          return (
            <li key={i} className="flex items-start gap-2 px-1 py-1">
              <span className="w-6 shrink-0 pt-1.5 text-right text-xs tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              {pending && !hit ? (
                <div className="min-w-0 flex-1 px-3 py-1.5 text-sm text-muted-foreground">…</div>
              ) : refused ? (
                <div className="min-w-0 flex-1 px-3 py-1.5 text-sm text-muted-foreground">
                  {t('This example is in a document you cannot open.')}
                </div>
              ) : failed ? (
                <div className="min-w-0 flex-1 px-3 py-1.5 text-sm text-muted-foreground">
                  {t('This example could not be loaded.')}
                </div>
              ) : gone ? (
                <div className="min-w-0 flex-1 px-3 py-1.5 text-sm text-muted-foreground">
                  {t(
                    'This example no longer exists, or its word is no longer linked to this entry.',
                  )}
                </div>
              ) : (
                <div className="min-w-0 flex-1">
                  <ContextRow
                    row={hit.row}
                    to={sentenceTo(hit.projectId, ex.document, hit.row.sentenceId)}
                  />
                  <p className="flex items-center gap-1 px-3 pb-1 text-xs text-muted-foreground">
                    <FileText className="h-3 w-3" /> {hit.docName}
                  </p>
                </div>
              )}
              {canEdit && !refused && !failed && (
                <button
                  type="button"
                  aria-label={t('Remove example')}
                  onClick={() => onRemove(i)}
                  className="mt-1.5 rounded-md p-1 text-muted-foreground hover:text-destructive"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
};
