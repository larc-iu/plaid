// The ELAN import's state in React: the pure table (import/elan/table.js),
// the recordings picked beside the files, and what the table builds. Every
// change of a row goes through the table's own `setRow`, as an assistant's
// does.

import { useMemo, useState } from 'react';
import { addFiles, dropFile, setRow, startTable, tableSession } from '@/import/elan/table';
import {
  partitionPicked,
  readAnnotationFile,
  RECORD_MEDIA_NAME_BY_DEFAULT,
  sessionBuild,
  sessionProblems,
} from '@/import/elan/session';
import { matchMediaFiles } from '@/import/elan/buildDocuments';
import { readyRecordings } from '@/utils/readyRecordings';
import { FormatError, joined, messageOf } from '../../../../../plaid-convert/src/messages.js';

// sessionBuild, or null when it throws (a file it cannot build is said by
// the problems and warnings the screen shows).
const buildOf = (session, options) => {
  try {
    return sessionBuild(session, options);
  } catch (e) {
    console.error('ELAN build failed:', e);
    return null;
  }
};

/**
 * @param options  the table's (startTable): the project's `fields` by
 *   level, `glossField`, and `schema` (adoptBatch's skipEmptyTiers,
 *   namesFor). Read once.
 * @param ignoredTokens  the stored ignored-tokens rule of the project.
 * @param prepareOptions  prepareRecording's, for a test to say what the
 *   browser plays.
 */
export function useElanTable({ options, ignoredTokens = undefined, prepareOptions = undefined }) {
  const [table, setTable] = useState(() => startTable(options));
  const [mediaFiles, setMediaFiles] = useState([]);
  // The recording being converted to PCM WAV, by name, or null.
  const [decoding, setDecoding] = useState(null);
  const [recordMediaName, setRecordMediaName] = useState(RECORD_MEDIA_NAME_BY_DEFAULT);

  const files = table.session.files;
  const media = useMemo(() => matchMediaFiles(files || [], mediaFiles), [files, mediaFiles]);
  const session = useMemo(() => tableSession(table), [table]);
  const build = useMemo(
    () => buildOf(session, { media, recordMediaName, ignoredTokens }),
    [session, media, recordMediaName, ignoredTokens],
  );

  /**
   * Read a picked file list: recordings kept aside, .eaf files parsed and
   * added to the batch. Throws with a message fit to show.
   */
  const readFiles = async (fileList) => {
    const { eafs, media: chosen } = partitionPicked(fileList);
    let picked = [];
    if (chosen.length) {
      try {
        picked = await readyRecordings(chosen, { ...prepareOptions, onConvert: setDecoding });
      } finally {
        setDecoding(null);
      }
    }
    // The same recording picked twice is staged once, by name and size.
    if (picked.length) {
      setMediaFiles((prev) => {
        const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
        return [...prev, ...picked.filter((f) => !seen.has(`${f.name}:${f.size}`))];
      });
    }
    // A file that cannot be read is said by its own error, which names it,
    // and keeps none of the others out: they are added first.
    const parsed = [];
    const refused = [];
    for (const file of eafs) {
      try {
        parsed.push(await readAnnotationFile(file));
      } catch (e) {
        refused.push(e);
      }
    }
    if (parsed.length) setTable((t) => addFiles(t, parsed));
    if (refused.length === 1) throw refused[0];
    if (refused.length) throw new FormatError(joined(refused.map(messageOf), ' '));
  };

  return {
    table,
    files,
    mediaFiles,
    setMediaFiles,
    media,
    decoding,
    recordMediaName,
    setRecordMediaName,
    session,
    build,
    problems: useMemo(() => sessionProblems(session), [session]),
    readFiles,
    removeEaf: (fileName) => setTable((t) => dropFile(t, fileName)),
    removeMedia: (file) => setMediaFiles((prev) => prev.filter((f) => f !== file)),
    /** A person's setting of a row, `{becomes, name}`. */
    setRow: (key, value) => setTable((t) => setRow(t, key, value)),
    // A table in place of this one, as an assistant's turn makes it.
    replace: setTable,
  };
}
