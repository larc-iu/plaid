import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link } from 'react-router-dom';
import { MoreHorizontal, Upload } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.jsx';
import { DataTable } from '../shared/data-table.jsx';
import { EmptyState } from '../shared/EmptyState.jsx';
import { FileDropzone } from '../shared/FileDropzone.jsx';
import { LoadError } from '../shared/LoadError.jsx';
import { PendingCell } from '../shared/PendingCell.jsx';
import { useConfirm } from '../shared/ConfirmProvider.jsx';
import { useAfterMenu } from '../../hooks/useAfterMenu.js';
import { useLatestCall } from '../../hooks/useLatestCall.js';
import { useSavingGuard } from '../../hooks/useSavingGuard.js';
import { WriteQueue } from '../../domain/WriteQueue.js';
import { compareNames, textIncludes } from '../../domain/collation.js';
import { saveBlob } from '../../lib/download.js';
import { humanizeError, isGone, isUnknownOutcome, statusOf } from '../../lib/errors.js';
import { fullDate, fullTimestamp } from '../../lib/formatTime.js';
import { holdReload } from '../../lib/holdReload.js';
import { notifyError } from '../../lib/notify.js';
import { byteSize } from '../../lib/byteSize.js';
import { t } from '../../lib/i18n.js';
import { fileSize } from '../assistant/attachments.js';
import { ChangeLimitDialog } from './ChangeLimitDialog.jsx';
import { fileUploads } from './fileUploads.js';
import { RenameBox } from './RenameBox.jsx';
import { UploadList } from './UploadList.jsx';

const plainRecordingReason = ({ name, document }) =>
  t('{name} is the recording of {document}.', { name, document });

/** What can be done with one file. Its button is where the keyboard goes back
 * to after a rename or a delete (`data-file-menu`). */
const FileMenu = ({ file, canWrite, recordingReason, onDownload, onRename, onDelete }) => {
  const { later, menu, content } = useAfterMenu();
  const kept = file.document && recordingReason({ name: file.name, document: file.document.name });
  return (
    <DropdownMenu {...menu}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          data-file-menu={file.id}
          aria-label={t('Actions for {name}', { name: file.name })}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" {...content}>
        <DropdownMenuItem onSelect={onDownload}>{t('Download')}</DropdownMenuItem>
        {canWrite && <DropdownMenuItem onSelect={later(onRename)}>{t('Rename')}</DropdownMenuItem>}
        {canWrite &&
          (kept ? (
            // Reached with the arrows like the others, so that the reason is
            // read out too.
            <DropdownMenuItem
              aria-disabled="true"
              className="max-w-64 cursor-default flex-col items-start gap-0.5"
              onSelect={(e) => e.preventDefault()}
            >
              <span className="opacity-50">{t('Delete')}</span>
              <span className="w-full break-words text-xs text-muted-foreground">{kept}</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={onDelete}>{t('Delete')}</DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The names of the people in `ids`, by id. Undefined while one is read. */
const usePeople = (client, ids) => {
  const [names, setNames] = useState({});
  const asked = useRef(new Set());
  useEffect(() => {
    for (const id of new Set(ids)) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      client.users
        .get(id)
        .then((u) => u?.displayName || id)
        .catch(() => id)
        .then((name) => setNames((prev) => ({ ...prev, [id]: name })));
    }
  }, [client, ids]);
  return names;
};

/**
 * A project's files: everything uploaded to it, its documents' recordings among
 * them. Everyone who can open the project downloads, and `canWrite` uploads,
 * renames and deletes. A document's recording is deleted in its document.
 *
 * The app says where a document opens (`documentHref(projectId, documentId)`)
 * and why a recording is not deleted here (`recordingReason({name, document})`,
 * for an app that has a place to do it).
 *
 * How much the files take together shows above them, with the project's limit.
 * An admin (`canSetLimit`) changes it there, and `onLimitChanged` has the app
 * read the project again.
 *
 * The list is read when the page opens, and shows nobody else's changes until
 * it is read again.
 */
export function FilesTab({
  client,
  projectId,
  project,
  canWrite,
  documentHref,
  recordingReason = plainRecordingReason,
  canSetLimit = false,
  onLimitChanged,
}) {
  const [files, setFiles] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [settingLimit, setSettingLimit] = useState(false);
  // file id -> how much of its download has come, 0 to 1, or null when unknown.
  const [downloads, setDownloads] = useState({});
  const confirm = useConfirm();
  const begin = useLatestCall();
  const box = useRef(null);
  const picker = useRef(null);
  const uploads = fileUploads(client, projectId);
  const uploading = useSyncExternalStore(uploads.subscribe, () => uploads.items.length > 0);

  // A rename and a delete show at once and are sent here, in the order made.
  const [writes] = useState(() => new WriteQueue());
  useSavingGuard(writes);
  useEffect(() => {
    writes.hold();
    return () => writes.letGo();
  }, [writes]);

  // Read again when an upload lands meanwhile, which the answer may miss.
  const read = useCallback(async () => {
    for (;;) {
      const { landed } = uploads;
      const list = await client.files.list(projectId);
      if (uploads.landed === landed) return list;
    }
  }, [client, projectId, uploads]);

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      const isCurrent = begin();
      if (!quiet) setLoadError(null);
      try {
        const list = await writes.readWhenIdle(read);
        if (!isCurrent()) return;
        setFiles(list);
        setLoadError(null);
      } catch (error) {
        if (isCurrent() && !quiet) {
          setLoadError(humanizeError(error, t('Failed to load the files.')));
        }
      }
    },
    [begin, read, writes],
  );
  useEffect(() => {
    load();
  }, [load]);

  // From inside the queue, which `load` would wait for.
  const resync = useCallback(async () => {
    const list = await read();
    setFiles(list);
  }, [read]);

  useEffect(
    () =>
      uploads.watch({
        landed: (file) =>
          setFiles((prev) => prev && [...prev.filter((f) => f.id !== file.id), file]),
        stale: () => load({ quiet: true }),
      }),
    [uploads, load],
  );

  // A file dropped anywhere but on a place that takes one: the browser would
  // open it, and leave the app.
  useEffect(() => {
    const ignore = (e) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'none';
    };
    document.addEventListener('dragover', ignore);
    document.addEventListener('drop', ignore);
    return () => {
      document.removeEventListener('dragover', ignore);
      document.removeEventListener('drop', ignore);
    };
  }, []);

  const adders = useMemo(() => (files ?? []).map((f) => f.createdBy), [files]);
  const people = usePeople(client, adders);

  // Where the keyboard goes once the page has been drawn again: a file's menu
  // button, or the page's own controls when it is not there.
  const focusOn = useRef(null);
  const focusControls = useCallback(() => {
    const root = box.current;
    (root?.querySelector('[data-upload-files]') ?? root?.querySelector('input'))?.focus();
  }, []);
  useLayoutEffect(() => {
    if (!focusOn.current) return;
    const { id } = focusOn.current;
    focusOn.current = null;
    const button = id && box.current?.querySelector(`[data-file-menu="${id}"]`);
    if (button) button.focus();
    else focusControls();
  }, [files, renaming, focusControls]);

  const rename = (file, name, byKey) => {
    if (byKey) focusOn.current = { id: file.id };
    setRenaming(null);
    if (name === null) return;
    setFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, name } : f)));
    writes.push(() => client.files.rename(file.id, name), {
      resendWhenBack: isUnknownOutcome,
      refused: (error) =>
        notifyError(
          isGone(error)
            ? t('{name} is no longer on the server.', { name: file.name })
            : humanizeError(error, t('Failed to rename the file.')),
        ),
      resync,
    });
  };

  const remove = async (file) => {
    const ok = await confirm({
      title: t('Delete file?'),
      description: t('{name} is deleted for everyone in the project. This cannot be undone.', {
        name: file.name,
      }),
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (!ok) return;
    const row = box.current?.querySelector(`[data-file-menu="${file.id}"]`)?.closest('tr');
    const beside = row?.nextElementSibling ?? row?.previousElementSibling;
    focusOn.current = {
      id: beside?.querySelector('[data-file-menu]')?.getAttribute('data-file-menu') ?? null,
    };
    setFiles((prev) => prev.filter((f) => f.id !== file.id));
    writes.push(
      async () => {
        try {
          await client.files.delete(file.id);
        } catch (error) {
          // Already gone: a delete sent again after its answer was lost, or
          // one someone else made first.
          if (!isGone(error)) throw error;
        }
      },
      {
        resendWhenBack: isUnknownOutcome,
        refused: (error) => {
          // It became a document's recording after the list was read.
          const document = error?.responseData?.['in-use'] ? error.responseData.document : null;
          notifyError(
            document
              ? recordingReason({ name: file.name, document: document.name })
              : humanizeError(error, t('Failed to delete the file.')),
          );
        },
        resync,
      },
    );
  };

  const download = async (file) => {
    if (file.id in downloads) return;
    setDownloads((prev) => ({ ...prev, [file.id]: null }));
    const release = holdReload();
    try {
      const blob = await client.files.download(file.id, {
        // As long as it takes: a recording can be hundreds of megabytes.
        timeout: null,
        onProgress: ({ loaded, total }) =>
          setDownloads((prev) => ({ ...prev, [file.id]: total ? loaded / total : null })),
      });
      saveBlob(blob, file.name);
    } catch (error) {
      // Deleted by someone else, which a non-admin is answered 403 for
      // (`unresolved`), or its bytes are missing. The list says which.
      if (statusOf(error) === 404 || error?.responseData?.unresolved === true) {
        notifyError(t('{name} is no longer on the server.', { name: file.name }));
        load({ quiet: true });
      } else {
        notifyError(humanizeError(error, t('Failed to download {name}.', { name: file.name })));
      }
    } finally {
      release();
      setDownloads(({ [file.id]: _, ...rest }) => rest);
    }
  };

  const columns = [
    {
      key: 'name',
      label: t('Name'),
      sort: (f) => f.name,
      compare: compareNames,
      render: (f) =>
        renaming === f.id ? (
          <RenameBox name={f.name} onDone={(name, { byKey }) => rename(f, name, byKey)} />
        ) : (
          <span className="flex items-baseline gap-2">
            <button
              type="button"
              dir="auto"
              className="max-w-[min(32rem,60vw)] break-words rounded-sm text-left font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={t('Download {name}', { name: f.name })}
              onClick={() => download(f)}
            >
              {f.name}
            </button>
            {f.id in downloads && (
              <span role="status" className="text-xs tabular-nums text-muted-foreground">
                {downloads[f.id] === null
                  ? t('Downloading…')
                  : t('Downloading, {percent}%', { percent: Math.floor(downloads[f.id] * 100) })}
              </span>
            )}
          </span>
        ),
    },
    {
      key: 'size',
      label: t('Size'),
      sort: (f) => f.size,
      align: 'right',
      className: 'whitespace-nowrap tabular-nums text-muted-foreground',
      render: (f) => fileSize(f.size),
    },
    {
      key: 'addedBy',
      label: t('Added by'),
      sort: (f) => people[f.createdBy] ?? f.createdBy,
      compare: compareNames,
      className: 'text-muted-foreground',
      render: (f) => people[f.createdBy] ?? <PendingCell />,
    },
    {
      key: 'added',
      label: t('Added'),
      sort: (f) => new Date(f.createdAt).getTime(),
      className: 'whitespace-nowrap text-muted-foreground',
      render: (f) => <span title={fullTimestamp(f.createdAt)}>{fullDate(f.createdAt)}</span>,
    },
    {
      key: 'usedIn',
      label: t('Used in'),
      sort: (f) => f.document?.name ?? null,
      compare: compareNames,
      render: (f) =>
        f.document && (
          <Link
            to={documentHref(projectId, f.document.id)}
            className="break-words font-text text-primary hover:underline"
          >
            {f.document.name}
          </Link>
        ),
    },
    {
      key: 'menu',
      label: <span className="sr-only">{t('Actions')}</span>,
      align: 'right',
      className: 'w-10 py-1',
      render: (f) => (
        <FileMenu
          file={f}
          canWrite={canWrite}
          recordingReason={recordingReason}
          onDownload={() => download(f)}
          onRename={() => setRenaming(f.id)}
          onDelete={() => remove(f)}
        />
      ),
    },
  ];

  const table = (
    <DataTable
      rows={files ?? []}
      columns={columns}
      rowKey={(f) => f.id}
      id="files"
      scope={projectId}
      pageParam="page"
      defaultSort={{ key: 'name', dir: 'asc' }}
      loading={!files}
      search={{
        placeholder: t('Search files…'),
        match: (f, q) =>
          [f.name, f.document?.name, people[f.createdBy]].some((text) => textIncludes(text, q)),
      }}
      countLabel={(v) => t('{total} {n, plural, one {file} other {files}}', v)}
      actions={
        canWrite && (
          <>
            <input
              ref={picker}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                uploads.add([...e.target.files]);
                // Let the same file be picked twice in a row.
                e.target.value = '';
              }}
            />
            <Button
              type="button"
              size="sm"
              data-upload-files=""
              onClick={() => picker.current.click()}
            >
              <Upload className="h-4 w-4" />
              {t('Upload')}
            </Button>
          </>
        )
      }
      above={canWrite && <UploadList uploads={uploads} focusElsewhere={focusControls} />}
      empty={uploading ? null : <EmptyState project={project} title={t('No files.')} />}
    />
  );

  const usage = project?.fileUsage;
  // Counted from the list, so that a file that lands or is deleted shows here
  // at once.
  const used = byteSize(files ? files.reduce((n, f) => n + f.size, 0) : (usage?.usedBytes ?? 0));

  return (
    <div ref={box}>
      {usage && !(loadError && !files) && (
        <div className="mb-3 flex items-center gap-1 text-sm text-muted-foreground">
          <span data-file-usage="" className="tabular-nums">
            {usage.maxBytes == null
              ? t('{used} used', { used })
              : t('{used} of {max} used', { used, max: byteSize(usage.maxBytes) })}
          </span>
          {canSetLimit && (
            <Button type="button" variant="link" size="sm" onClick={() => setSettingLimit(true)}>
              {t('Change limit')}
            </Button>
          )}
        </div>
      )}
      {settingLimit && (
        <ChangeLimitDialog
          client={client}
          projectId={projectId}
          usage={usage}
          onClose={() => setSettingLimit(false)}
          onSaved={onLimitChanged}
        />
      )}
      {loadError && (
        <LoadError onRetry={() => load()} className="mb-4">
          {loadError}
        </LoadError>
      )}
      {loadError && !files ? null : canWrite ? (
        <FileDropzone
          clickable={false}
          className="block min-h-0 rounded-md border-0 p-0 text-left"
          onFiles={(chosen) => uploads.add(chosen)}
        >
          {table}
        </FileDropzone>
      ) : (
        table
      )}
    </div>
  );
}
