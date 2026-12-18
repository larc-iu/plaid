// The ELAN wizard's state in React: the pure wizard (import/elan/wizard.js),
// the recordings picked beside the files, and what the answers build. Every
// answer goes through the wizard's own `answer`, as an assistant's would.

import { useMemo, useState } from 'react';
import {
  addFiles,
  answer,
  answerRow,
  back,
  chooseLexical,
  dropFile,
  goTo,
  next,
  pagesOf,
  questionsOf,
  startWizard,
  undecidedPairs,
  wizardSession,
} from '@/import/elan/wizard';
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
 * @param options  the wizard's (startWizard): the project's `fields` by
 *   scope, `newName`, and `schema` (adoptBatch's skipEmptyTiers, namesFor).
 *   Read once.
 * @param ignoredTokens  the stored ignored-tokens rule of the project.
 * @param prepareOptions  prepareRecording's, for a test to say what the
 *   browser plays.
 */
export function useElanWizard({ options, ignoredTokens = undefined, prepareOptions = undefined }) {
  const [wizard, setWizard] = useState(() => startWizard(options));
  const [mediaFiles, setMediaFiles] = useState([]);
  // The recording being converted to PCM WAV, by name, or null.
  const [decoding, setDecoding] = useState(null);
  const [recordMediaName, setRecordMediaName] = useState(RECORD_MEDIA_NAME_BY_DEFAULT);

  const files = wizard.session.files;
  const media = useMemo(() => matchMediaFiles(files || [], mediaFiles), [files, mediaFiles]);
  const questions = useMemo(() => questionsOf(wizard), [wizard]);
  const pages = useMemo(() => pagesOf(wizard), [wizard]);
  const session = useMemo(() => wizardSession(wizard), [wizard]);
  const shown = useMemo(() => wizardSession(wizard, { preview: true }), [wizard]);
  const buildOptions = { media, recordMediaName, ignoredTokens };
  // What the import builds, and what the step's preview builds: the answers
  // up to the step.
  const build = useMemo(
    () => buildOf(session, buildOptions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, media, recordMediaName, ignoredTokens],
  );
  const previewBuild = useMemo(
    () => (shown === session ? build : buildOf(shown, buildOptions)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, session, build, media, recordMediaName, ignoredTokens],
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
    if (parsed.length) setWizard((w) => addFiles(w, parsed));
    if (refused.length === 1) throw refused[0];
    if (refused.length) throw new FormatError(joined(refused.map(messageOf), ' '));
  };

  return {
    wizard,
    questions,
    pages,
    files,
    mediaFiles,
    setMediaFiles,
    media,
    decoding,
    recordMediaName,
    setRecordMediaName,
    session,
    build,
    previewBuild,
    problems: useMemo(() => sessionProblems(session), [session]),
    undecidedPairs: undecidedPairs(wizard),
    readFiles,
    removeEaf: (fileName) => setWizard((w) => dropFile(w, fileName)),
    removeMedia: (file) => setMediaFiles((prev) => prev.filter((f) => f !== file)),
    answer: (id, value, opts) => setWizard((w) => answer(w, id, value, opts)),
    // A row of the Other tiers page, and its gloss and part-of-speech question.
    answerRow: (key, value) => setWizard((w) => answerRow(w, key, value)),
    chooseLexical: (pageId, flag, row) => setWizard((w) => chooseLexical(w, pageId, flag, row)),
    // A wizard in place of this one, as an assistant's turn makes it.
    replace: setWizard,
    next: () => setWizard(next),
    back: () => setWizard(back),
    goTo: (id) => setWizard((w) => goTo(w, id)),
  };
}
