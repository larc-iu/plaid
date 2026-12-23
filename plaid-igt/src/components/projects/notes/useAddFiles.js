import { useState } from 'react';
import { MAX_FILES, refuse, valueBudget } from '@ui/components/assistant/attachments.js';
import { listOf, t } from '@ui/lib/i18n.js';
import { humanizeError, notifyError, notifyWarning } from '@/utils/feedback';
import { readFile } from './noteFiles.js';

/** Adds files to a note, of the kinds and within the limits of a message to the
 * assistant. The text of each is kept, read here in the browser. `adding` while
 * they are read, and `full` when the note takes no more. */
export const useAddFiles = (note, book, client) => {
  const [adding, setAdding] = useState(false);

  const add = async (picked) => {
    const readable = picked.filter((file) => {
      const no = refuse(file, { inNote: true });
      if (no) notifyError(no);
      return !no;
    });
    if (!readable.length) return;
    setAdding(true);
    try {
      const budget = await valueBudget(client);
      let held = note.files.length;
      const leftOut = [];
      for (const file of readable) {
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

  return { add, adding, full: note.files.length >= MAX_FILES };
};
