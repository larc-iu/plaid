// The ELAN import's state in React: the pure table (import/elan/table.js),
// the recordings picked beside the files, and what the table builds. Every
// change of a row goes through the table's own `setRow`, as an assistant's
// does.

import { useDeferredValue, useMemo, useState } from 'react';
import {
  addFiles,
  dropFile,
  keepRest,
  keepToRow,
  leaveOutRest,
  setRow,
  setSpeakerFromName,
  setTextFrom,
  startTable,
  tableSession,
} from '@/import/elan/table';
import {
  partitionPicked,
  readAnnotationFile,
  RECORD_MEDIA_NAME_BY_DEFAULT,
  sessionBuild,
  sessionBuildFile,
  sessionProblems,
} from '@/import/elan/session';
import { matchMediaFiles } from '@/import/elan/buildDocuments';
import { readyRecordings } from '@/utils/readyRecordings';
import { messageOf } from '../../../../../plaid-convert/src/messages.js';

// sessionBuild, or null when it throws (a file it cannot build is said by
// the problems and warnings the screen shows). With `fileName`, of that file
// alone.
const buildOf = (session, options, fileName = null) => {
  try {
    return fileName ? sessionBuildFile(session, fileName, options) : sessionBuild(session, options);
  } catch (e) {
    console.error('ELAN build failed:', e);
    return null;
  }
};

/**
 * @param options  the table's (startTable): the project's `fields` by
 *   level and `glossField`. Read once.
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
  // Whether the files' HEADER properties become document fields.
  const [keepProperties, setKeepProperties] = useState(true);

  // The files an earlier import brought in that this one keeps, by name:
  // listed with the files, out of the table, the preview and the counts.
  const [kept, setKept] = useState([]);
  const files = table.session.files;
  const shown = useMemo(
    () =>
      kept.reduce(
        (t, name) => (t.session.files?.some((f) => f.fileName === name) ? dropFile(t, name) : t),
        table,
      ),
    [table, kept],
  );
  const media = useMemo(() => matchMediaFiles(files || [], mediaFiles), [files, mediaFiles]);
  const session = useMemo(() => tableSession(shown), [shown]);
  // The whole batch's build, for the totals, the changes and Import, drawn
  // after each choice's preview: a batch of DoReCo's size takes most of a
  // second. `building` while it is behind the table.
  const settled = useDeferredValue(session);
  const build = useMemo(
    () => buildOf(settled, { media, recordMediaName, keepProperties, ignoredTokens }),
    [settled, media, recordMediaName, keepProperties, ignoredTokens],
  );
  // The preview's file, built alone at once on every choice.
  const [previewFile, setPreviewFile] = useState(null);
  const preview = useMemo(
    () =>
      previewFile
        ? buildOf(session, { media, recordMediaName, keepProperties, ignoredTokens }, previewFile)
        : null,
    [session, previewFile, media, recordMediaName, keepProperties, ignoredTokens],
  );

  /**
   * Read the chosen files: the annotation files into the table, the
   * recordings staged. Gives back those not read, `[{name, why}]`: a file
   * the browser types as neither audio nor video is no recording, and an
   * annotation file that cannot be read says why by its own error.
   */
  const readFiles = async (fileList) => {
    const { eafs, media: rest } = partitionPicked(fileList);
    const isRecording = (f) => /^(audio|video)\//.test(f.type ?? '');
    const chosen = rest.filter(isRecording);
    const unread = rest.filter((f) => !isRecording(f)).map((f) => ({ name: f.name, why: null }));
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
    // and keeps none of the others out.
    const parsed = [];
    for (const file of eafs) {
      try {
        parsed.push(await readAnnotationFile(file));
      } catch (e) {
        unread.push({ name: file.name, why: messageOf(e) });
      }
    }
    if (parsed.length) setTable((t) => addFiles(t, parsed));
    return unread;
  };

  return {
    table: shown,
    files,
    /** The names of the files kept from an earlier import, left out of the table. */
    setKept: (names) =>
      setKept((was) => (was.join('\u0000') === names.join('\u0000') ? was : names)),
    mediaFiles,
    setMediaFiles,
    media,
    decoding,
    recordMediaName,
    setRecordMediaName,
    keepProperties,
    setKeepProperties,
    session,
    build,
    building: settled !== session,
    /** The file In Plaid shows, built alone on every choice (`preview`). */
    setPreviewFile,
    preview,
    problems: useMemo(() => sessionProblems(session), [session]),
    readFiles,
    removeEaf: (fileName) => setTable((t) => dropFile(t, fileName)),
    removeMedia: (file) => setMediaFiles((prev) => prev.filter((f) => f !== file)),
    /** A person's setting of a row, `{becomes, name}`. */
    setRow: (key, value) => setTable((t) => setRow(t, key, value)),
    /** A row's speakers from its tiers' names read, or not (RP15 H7). */
    setSpeakerFromName: (speaker, on) => setTable((t) => setSpeakerFromName(t, speaker, on)),
    // A table in place of this one, as an assistant's turn makes it: its
    // settings and where its sentences take their text, the batch's files
    // staying as they are.
    replace: (next) =>
      setTable((t) => ({
        ...t,
        set: next.set,
        by: next.by,
        textFrom: next.textFrom ?? t.textFrom,
        followed: null,
        rest: null,
      })),
    /** Where a Sentences row's text comes from (setTextFrom, TEXT_FROM). */
    setTextFrom: (key, from) => setTable((t) => setTextFrom(t, key, from)),
    /** The last setting kept to the pattern of `files` (keepToRow). */
    keepToRow: (files) => setTable((t) => keepToRow(t, files)),
    /** Every row of pattern `index` not chosen left out (leaveOutRest). */
    leaveOutRest: (index) => setTable((t) => leaveOutRest(t, index)),
    /** The last leaveOutRest undone (keepRest). */
    keepRest: () => setTable((t) => keepRest(t)),
    /**
     * What an earlier import set each file's tiers to, `(fileName) =>
     * {tierId: [becomes, name]}` or null (startTable's priorTiers): the
     * files are read again with it.
     */
    setPriorTiers: (priorTiers) =>
      setTable((t) => {
        if ((t.options.priorTiers ?? null) === (priorTiers ?? null)) return t;
        const next = { ...t, options: { ...t.options, priorTiers: priorTiers ?? undefined } };
        return next.session.files?.length ? addFiles(next, next.session.files) : next;
      }),
  };
}
