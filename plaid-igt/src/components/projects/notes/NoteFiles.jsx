import { useRef, useState } from 'react';
import { Loader2, Paperclip, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { AttachmentChip } from '@ui/components/assistant/AttachmentChip.jsx';
import { ACCEPT, MAX_FILES, refuse, valueBudget } from '@ui/components/assistant/attachments.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { humanizeError, notifyError, notifyWarning } from '@/utils/feedback';
import { saveBlob } from '@ui/lib/download.js';
import { listOf, t } from '@ui/lib/i18n.js';
import { IconButton } from './NoteSearch.jsx';
import { downloadOf, readFile } from './noteFiles.js';

/** The files of a note, of the kinds and within the limits of a message to the
 * assistant. The text of each is kept, read here in the browser. */
export const NoteFiles = ({ note, book, client }) => {
  const [adding, setAdding] = useState(false);
  const input = useRef(null);
  const confirm = useConfirm();

  const add = async (picked) => {
    setAdding(true);
    try {
      const budget = await valueBudget(client);
      let held = note.files.length;
      const leftOut = [];
      for (const file of picked) {
        const no = refuse(file, { inNote: true });
        if (no) {
          notifyError(no);
          continue;
        }
        if (held >= MAX_FILES) {
          leftOut.push(file.name);
          continue;
        }
        try {
          await book.attach(note.id, await readFile(file, budget));
          held += 1;
        } catch (err) {
          notifyError(humanizeError(err, t('Failed to add {name}.', { name: file.name })));
        }
      }
      if (leftOut.length) {
        notifyWarning(
          t('At most {max, plural, one {# file} other {# files}} a note. Not added: {names}.', {
            max: MAX_FILES,
            names: listOf(leftOut),
          }),
        );
      }
    } finally {
      setAdding(false);
    }
  };

  const download = async (file) => {
    try {
      const { blob, name } = downloadOf(file, await book.readFile(note.id, file));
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
    <section className="flex flex-col gap-3 rounded-lg border p-4" data-files>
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
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={adding || note.files.length >= MAX_FILES}
          onClick={() => input.current.click()}
        >
          {adding ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Paperclip className="h-3.5 w-3.5" />
          )}
          {t('Add file')}
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={ACCEPT.join(',')}
          onChange={(e) => {
            add([...e.target.files]);
            e.target.value = '';
          }}
        />
      </div>
    </section>
  );
};
