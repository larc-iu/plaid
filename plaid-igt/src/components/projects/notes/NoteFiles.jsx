import { useEffect, useRef } from 'react';
import { Loader2, X } from 'lucide-react';
import { AttachmentChip } from '@ui/components/assistant/AttachmentChip.jsx';
import { KeepMenu } from '@ui/components/files/KeepMenu.jsx';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { humanizeError, notifyError } from '@/utils/feedback';
import { saveBlob } from '@ui/lib/download.js';
import { t } from '@ui/lib/i18n.js';
import { IconButton } from './NoteSearch.jsx';
import { downloadOf } from './noteFiles.js';

/** The files of a note, shown while it has any, or while its first is read
 * (`adding`). They are added from the note's menu, at the other end of the page,
 * so the box comes into view as one is. They are private, as the note is, and
 * someone who can add files to the project (`canWrite`) can keep a copy there. */
export const NoteFiles = ({ note, book, adding, client, projectId, canWrite }) => {
  const box = useRef(null);
  const confirm = useConfirm();
  useEffect(() => {
    if (adding) box.current.scrollIntoView({ block: 'nearest' });
  }, [adding, note.files.length]);

  const read = async (file) => downloadOf(file, await book.readFile(note.id, file));

  const download = async (file) => {
    try {
      const { blob, name } = await read(file);
      saveBlob(blob, name);
    } catch (err) {
      notifyError(humanizeError(err, t('Failed to download {name}.', { name: file.name })));
    }
  };

  const remove = async (file) => {
    const ok = await confirm({
      title: t('Remove file?'),
      description: file.name,
      confirmLabel: t('Remove'),
      destructive: true,
    });
    if (ok) book.detach(note.id, file.id);
  };

  return (
    <section ref={box} className="flex flex-col gap-3 rounded-lg border p-4" data-files>
      <div>
        <h3 className="text-sm font-semibold">{t('Files')}</h3>
        <p className="text-xs text-muted-foreground">{t('Only the text of a file is kept.')}</p>
      </div>
      {note.files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {note.files.map((file) => (
            <li key={file.id} className="flex max-w-full items-center">
              <button
                type="button"
                title={t('Download {name}', { name: file.name })}
                aria-label={t('Download {name}', { name: file.name })}
                className="min-w-0 rounded-full"
                onClick={() => download(file)}
              >
                <AttachmentChip file={file} title={null} className="hover:bg-muted" />
              </button>
              {canWrite && (
                <KeepMenu
                  client={client}
                  projectId={projectId}
                  source={`igt:note:${note.id}:${file.id}`}
                  name={file.name}
                  read={() => read(file)}
                  onDownload={() => download(file)}
                />
              )}
              <IconButton
                icon={X}
                label={t('Remove {name}', { name: file.name })}
                className="shrink-0"
                onClick={() => remove(file)}
              />
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <Loader2
          className="h-3.5 w-3.5 animate-spin text-muted-foreground"
          role="status"
          aria-label={t('Loading…')}
        />
      )}
    </section>
  );
};
