import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.jsx';
import { Input } from '../ui/input.jsx';
import { LoadError } from '../shared/LoadError.jsx';
import { Loading } from '../shared/Loading.jsx';
import { compareNames, textIncludes } from '../../domain/collation.js';
import { humanizeError, statusOf } from '../../lib/errors.js';
import { fullDate } from '../../lib/formatTime.js';
import { notifyError } from '../../lib/notify.js';
import { listOf, t } from '../../lib/i18n.js';
import {
  ACCEPT,
  MAX_BYTES,
  MAX_FILES,
  MAX_PDF_BYTES,
  fileSize,
  refusalOf,
} from '../assistant/attachments.js';

// The most files drawn at once.
const SHOWN = 100;

const REASONS = {
  kind: () => t('Not a kind the assistant reads'),
  size: () => t('Over the {max} MB limit', { max: MAX_BYTES / 1_000_000 }),
  'pdf-size': () => t('Over the {max} MB limit for a PDF', { max: MAX_PDF_BYTES / 1_000_000 }),
};

/**
 * The project's files, to choose one of for a message to the assistant. A file
 * that a message cannot carry is listed after the others with the reason.
 *
 * The chosen one is downloaded and handed to `onPick(file)` as a File, which
 * resolves to whether it was taken, and says itself why not. The dialog closes
 * once it was. Closed before that, nothing is handed over. `full` when the
 * message takes no more files.
 */
export const ProjectFilePicker = ({
  client,
  projectId,
  full = false,
  onPick,
  onClose,
  onCloseAutoFocus,
}) => {
  const [files, setFiles] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  // The one being fetched: its id, and how much of it has come, 0 to 1, or null
  // when unknown.
  const [taking, setTaking] = useState(null);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await client.files.list(projectId);
      if (open.current) setFiles(list);
    } catch (e) {
      if (open.current) setError(humanizeError(e, t('Failed to load the files.')));
    }
  }, [client, projectId]);
  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(
    () =>
      (files ?? [])
        .map((file) => ({ file, why: refusalOf(file) }))
        .sort((a, b) => !!a.why - !!b.why || compareNames(a.file.name, b.file.name)),
    [files],
  );
  const found = rows.filter(({ file }) => textIncludes(file.name, query.trim()));

  const take = async (file) => {
    if (taking) return;
    setTaking({ id: file.id, part: null });
    try {
      const blob = await client.files.download(file.id, {
        timeout: null,
        onProgress: ({ loaded, total }) =>
          setTaking({ id: file.id, part: total ? loaded / total : null }),
      });
      if (!open.current) return;
      if (await onPick(new File([blob], file.name, { type: blob.type }))) onClose();
    } catch (e) {
      if (!open.current) return;
      // Deleted by someone else, which a non-admin is answered 403 for.
      if (statusOf(e) === 404 || e?.responseData?.unresolved === true) {
        notifyError(t('{name} is no longer on the server.', { name: file.name }));
        load();
      } else {
        notifyError(humanizeError(e, t('Failed to download {name}.', { name: file.name })));
      }
    } finally {
      if (open.current) setTaking(null);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-h-[min(36rem,calc(100dvh-2rem))] grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] overflow-y-hidden"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{t('Project files')}</DialogTitle>
          <DialogDescription>
            {full
              ? t('A message carries at most {max, plural, one {# file} other {# files}}.', {
                  max: MAX_FILES,
                })
              : t('Kinds the assistant reads: {kinds}.', { kinds: listOf(ACCEPT) })}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('Search files…')}
          aria-label={t('Search files…')}
        />
        <div className="min-h-0 overflow-y-auto">
          {error ? (
            <LoadError onRetry={load}>{error}</LoadError>
          ) : !files ? (
            <Loading />
          ) : found.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              {rows.length ? t('No matching files.') : t('No files.')}
            </p>
          ) : (
            <ul className="flex flex-col">
              {found.slice(0, SHOWN).map(({ file, why }) => (
                <li key={file.id}>
                  <button
                    type="button"
                    disabled={!!why || full}
                    aria-disabled={!!taking || undefined}
                    onClick={() => take(file)}
                    className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-sm enabled:hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
                  >
                    <span
                      dir="auto"
                      className={
                        why || full
                          ? 'w-full break-words text-muted-foreground'
                          : 'w-full break-words font-medium'
                      }
                    >
                      {file.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {[fileSize(file.size), fullDate(file.createdAt), why && REASONS[why]()]
                        .filter(Boolean)
                        .join(' · ')}
                      {taking?.id === file.id && (
                        <span role="status" className="ml-2 tabular-nums">
                          {taking.part === null
                            ? t('Loading…')
                            : t('Downloading, {percent}%', {
                                percent: Math.floor(taking.part * 100),
                              })}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {found.length > SHOWN && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {t('Showing the first {n} matches. Keep typing to narrow the list.', { n: SHOWN })}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
