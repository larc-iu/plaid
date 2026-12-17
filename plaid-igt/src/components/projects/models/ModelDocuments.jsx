import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from '@ui/components/shared/data-table.jsx';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { compareNames, textIncludes } from '@ui/domain/collation.js';
import { notifyError } from '@ui/lib/notify.js';
import { humanizeError } from '@ui/lib/errors.js';
import { listOf, t, tc } from '@ui/lib/i18n.js';
import { IGT_NAMESPACE, TRAINED_MODELS_SPLIT_KEY } from '@/domain/igtConfig';
import {
  SPEECH_TASK,
  documentRows,
  overridesValue,
  readChannelDocuments,
  readSplit,
  readSplitOverrides,
} from '@/domain/trainedModels';
import { unitName } from './labels.js';

// What a document is used for, as of the last training: the "side" of the
// split.
const sideLabel = (side) =>
  side === 'train'
    ? tc('side', 'Training')
    : side === 'held-out'
      ? t('Testing')
      : side === 'sentence'
        ? t('Split by sentence')
        : t('Decided at the next training');

// A count column's heading where there are several: a tag unit's names its
// field's level too, so a word field and a morpheme field of one name read
// apart.
const countLabel = (u) =>
  u.task === SPEECH_TASK
    ? t('Checked segments ({name})', { name: unitName(u) })
    : u.level === 'word'
      ? t('Checked sentences ({name}, word field)', { name: u.name })
      : u.level === 'morpheme'
        ? t('Checked sentences ({name}, morpheme field)', { name: u.name })
        : t('Checked sentences ({name})', { name: unitName(u) ?? '' });

// A field in the list of those split by sentence, a tag unit's with its level.
const fieldName = (u) =>
  u.level === 'word'
    ? t('{name} (word field)', { name: u.name })
    : u.level === 'morpheme'
      ? t('{name} (morpheme field)', { name: u.name })
      : (unitName(u) ?? '');

// The three positions of a document's setting. Automatic is no entry.
const AUTO = 'auto';

/**
 * Every document of the project and which side of the split it is on: what
 * the last training placed it on, whether that was automatic or set by hand,
 * and its checked sentences per unit. A maintainer sets each document to
 * Automatic, Always train or Always test, which writes the project's whole
 * `trainedModelsSplit` key, optimistically, one write at a time.
 *
 * The sides and counts come from the control service as of its last pass.
 * Until it answers, or if it refuses, the sides come from the status, which
 * names only the held-out documents, and there are no counts. The tab shows
 * this view only while the model server runs.
 */
export const ModelDocuments = ({
  project,
  projectId,
  client,
  documents,
  status,
  units,
  canManage,
  server,
  onProjectUpdate,
}) => {
  const [channel, setChannel] = useState(null);
  const checkedAt = status?.checkedAt ?? null;
  const { request } = server;

  // Read again whenever the status changes, which a pass that placed
  // documents does.
  useEffect(() => {
    let alive = true;
    request({ action: 'documents' }).then(
      (answer) => alive && setChannel(readChannelDocuments(answer)),
      () => alive && setChannel(null),
    );
    return () => {
      alive = false;
    };
  }, [request, checkedAt]);

  // A maintainer's changes not yet read back, by document: `{side, mark}`.
  const [pending, setPending] = useState(() => new Map());
  const pendingRef = useRef(pending);
  const marks = useRef(0);
  const tail = useRef(Promise.resolve());
  // The config the next write builds on: the read after the previous write,
  // or a newer project handed down since. A render with the same project
  // object leaves it alone, so a write never builds on a read older than the
  // last one it saw.
  const configRef = useRef(project?.config);
  const seen = useRef(project);
  if (seen.current !== project) {
    seen.current = project;
    configRef.current = project?.config;
  }

  const stored = readSplitOverrides(project?.config);
  const shown = new Map(stored);
  for (const [id, { side }] of pending) {
    if (side === AUTO) shown.delete(id);
    else shown.set(id, side);
  }

  const setSide = (id, side) => {
    const mark = ++marks.current;
    pendingRef.current = new Map(pendingRef.current).set(id, { side, mark });
    setPending(pendingRef.current);
    tail.current = tail.current.then(async () => {
      // A later click on the same document writes it, with everything else
      // still waiting.
      if (pendingRef.current.get(id)?.mark !== mark) return;
      const sent = new Map(pendingRef.current);
      try {
        const value = overridesValue(
          readSplitOverrides(configRef.current),
          [...sent].map(([doc, e]) => [doc, e.side]),
        );
        await client.projects.setConfig(projectId, IGT_NAMESPACE, TRAINED_MODELS_SPLIT_KEY, value);
        // What was just stored, should the read after it fail: the next write
        // must not build on the config from before this one.
        const base = configRef.current ?? {};
        configRef.current = {
          ...base,
          [IGT_NAMESPACE]: { ...base[IGT_NAMESPACE], [TRAINED_MODELS_SPLIT_KEY]: value },
        };
        const fresh = await onProjectUpdate?.();
        if (fresh?.config) configRef.current = fresh.config;
      } catch (err) {
        console.error('Failed to set the split:', err);
        notifyError(humanizeError(err, t('Failed to save the split.')));
      }
      const left = new Map(pendingRef.current);
      for (const [doc, e] of sent) if (left.get(doc)?.mark === e.mark) left.delete(doc);
      pendingRef.current = left;
      setPending(left);
    });
  };

  const rows = documentRows(documents, status, shown, channel);
  // Counted only once a pass placed the documents: before that, or where a
  // pass did not count a document, nothing is said rather than a 0.
  const counted = channel !== null && channel.unit !== null;
  // Fields with checked sentences, by how their test sentences are chosen. A
  // field whose test documents hold too few of its checked sentences is
  // split by sentence on its own, and the others keep the test documents.
  const withData = units.filter((u) => (u.eligibleSentences ?? 0) > 0);
  const bySentence =
    readSplit(status).unit === 'document' ? withData.filter((u) => u.heldOutBy === 'sentence') : [];
  // The time-alignment layer counts segments, the others sentences.
  const sentenceFields = bySentence.filter((u) => u.task !== SPEECH_TASK);
  const segmentFields = bySentence.filter((u) => u.task === SPEECH_TASK);
  const byDocument = withData.some((u) => u.heldOutBy === 'document');

  const columns = [
    {
      key: 'name',
      label: t('Name'),
      sort: (r) => r.name,
      compare: compareNames,
      render: (r) => (
        <Link
          to={`/projects/${projectId}/documents/${r.id}`}
          className="font-text underline-offset-2 hover:underline"
        >
          {r.name}
        </Link>
      ),
    },
    {
      key: 'side',
      label: t('Used for'),
      sort: (r) => sideLabel(r.side),
      render: (r) => (
        <>
          <span className={r.side ? undefined : 'text-muted-foreground'}>{sideLabel(r.side)}</span>
          {r.waiting && (
            <span className="block text-xs text-muted-foreground" data-waiting>
              {t('Changes at the next training')}
            </span>
          )}
        </>
      ),
    },
    {
      key: 'set',
      label: t('Assignment'),
      sort: (r) => r.override ?? '',
      render: (r) =>
        canManage ? (
          <SegmentedControl
            label={t('Assignment of {name}', { name: r.name })}
            value={r.override ?? AUTO}
            onChange={(v) => v !== (r.override ?? AUTO) && setSide(r.id, v)}
            options={[
              { value: AUTO, label: t('Automatic') },
              { value: 'train', label: t('Always train') },
              { value: 'held-out', label: t('Always test') },
            ]}
          />
        ) : r.override === 'train' ? (
          t('Always train')
        ) : r.override === 'held-out' ? (
          t('Always test')
        ) : (
          t('Automatic')
        ),
    },
    // One count per unit: two gloss fields count their sentences apart, and a
    // sum would count a sentence twice.
    ...(counted
      ? units.map((u) => ({
          key: `count:${u.unitId}`,
          label:
            units.length > 1
              ? countLabel(u)
              : u.task === SPEECH_TASK
                ? t('Checked segments')
                : t('Checked sentences'),
          sort: (r) => r.counts?.get(u.unitId) ?? null,
          align: 'right',
          className: 'tabular-nums',
          render: (r) => r.counts?.get(u.unitId)?.toLocaleString() ?? '',
        }))
      : []),
  ];

  return (
    <div className="flex flex-col gap-3">
      {sentenceFields.length > 0 && (
        <p className="text-sm text-muted-foreground" data-testid="documents-by-sentence">
          {t('{fields}: too few checked sentences in the test documents, split by sentence.', {
            fields: listOf(sentenceFields.map(fieldName)),
          })}
        </p>
      )}
      {segmentFields.length > 0 && (
        <p className="text-sm text-muted-foreground" data-testid="documents-by-segment">
          {t('{fields}: too few checked segments in the test documents, split by segment.', {
            fields: listOf(segmentFields.map((u) => unitName(u) ?? '')),
          })}
        </p>
      )}
      {(bySentence.length === 0 || byDocument) && (
        <p className="text-sm text-muted-foreground" data-testid="documents-intro">
          {bySentence.length
            ? t(
                'The other fields use the same test documents, whose sentences are kept out of training.',
              )
            : t(
                'All models use the same test documents, whose sentences are kept out of training.',
              )}
        </p>
      )}
      <DataTable
        id="model-documents"
        scope={projectId}
        rows={rows}
        rowKey={(r) => r.id}
        columns={columns}
        countLabel={(v) => t('{total} {n, plural, one {document} other {documents}}', v)}
        empty={t('No documents yet.')}
        search={{
          placeholder: t('Search documents…'),
          match: (r, q) => textIncludes(r.name, q),
        }}
      />
    </div>
  );
};
