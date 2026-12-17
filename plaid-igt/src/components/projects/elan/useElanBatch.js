// Reading a batch of .eaf files and deciding what their tiers become: the half
// of an ELAN import that is the same whether the files are becoming a new
// project or new documents in one that already exists.
//
// What differs between the two callers is what a field NAME means (a name to
// create, or one of the project's existing fields) and what happens on Import.
// Everything up to that point lives here, and the rules themselves in the
// session of import/elan/session.js, which this hook holds in React state and
// the converter runs with no React.

import { useMemo, useState } from 'react';
import {
  adoptBatch,
  applyMapping,
  chooseNearMiss,
  emptySession,
  newFieldNames,
  RECORD_MEDIA_NAME_BY_DEFAULT,
  partitionPicked,
  readAnnotationFile,
  removeFile,
  sessionBuild,
  sessionProblems,
  setName,
  setRole,
  setTextFrom,
  undecidedNearMisses,
} from '@/import/elan/session';
import { matchMediaFiles } from '@/import/elan/buildDocuments';
import { readyRecordings } from '@/utils/readyRecordings';
import { t } from '@ui/lib/i18n.js';

/**
 * @param options.skipEmptyTiers  give a tier with no annotations no role
 *   (session.js applySchema).
 * @param options.namesFor  (nodes, roles) => {nodeKey: fieldName} for the tiers
 *   it can place. A caller with a project in hand uses it to pre-map tiers onto
 *   the fields that project already has; anything it leaves out falls back to
 *   the tier's own name. It decides for the whole batch at once because some
 *   pairings only follow from the set (see suggestFieldNames).
 * @param options.ignoredTokens  the stored ignored-tokens rule of the project
 *   the documents go into, which makes the words of an utterance no tier
 *   divides. Left out, the rule a new project starts with.
 */
export function useElanBatch({
  skipEmptyTiers = false,
  namesFor = newFieldNames,
  ignoredTokens = undefined,
  // prepareRecording's options, for a test to say what the browser plays.
  prepareOptions = undefined,
} = {}) {
  const [session, setSession] = useState(emptySession);
  const [mediaFiles, setMediaFiles] = useState([]);
  // The recording being converted to PCM WAV, by name, or null.
  const [decoding, setDecoding] = useState(null);
  const [recordMediaName, setRecordMediaName] = useState(RECORD_MEDIA_NAME_BY_DEFAULT);
  const schemaOptions = { skipEmptyTiers, namesFor };

  const { files, comparison, roles, fieldNames, textFrom, nearMissGroups, nearMissChoices } =
    session;
  const nodes = useMemo(() => comparison?.nodes ?? [], [comparison]);
  const problems = useMemo(() => sessionProblems({ comparison, roles }), [comparison, roles]);

  // Which recording belongs to which .eaf, recomputed with either list.
  const media = useMemo(() => matchMediaFiles(files || [], mediaFiles), [files, mediaFiles]);

  // Re-derived whenever a mapping choice changes, so the review numbers always
  // describe what the import would actually do.
  const build = useMemo(() => {
    try {
      return sessionBuild(
        { files, comparison, roles, fieldNames, textFrom },
        { media, recordMediaName, ignoredTokens },
      );
    } catch (e) {
      console.error('ELAN build failed:', e);
      return null;
    }
  }, [files, comparison, roles, fieldNames, textFrom, media, recordMediaName, ignoredTokens]);

  /**
   * Read a picked file list. Media files are kept aside; .eaf files are parsed
   * and compared. Throws with a message fit to show the user.
   */
  const readFiles = async (fileList) => {
    const { eafs, media: chosen } = partitionPicked(fileList);
    // A recording no browser plays is refused here, an ADPCM WAV converted.
    let picked = [];
    if (chosen.length) {
      try {
        picked = await readyRecordings(chosen, { ...prepareOptions, onConvert: setDecoding });
      } finally {
        setDecoding(null);
      }
    }
    // Picking the same recording twice (choosing again, or dragging a folder
    // over one already staged) must not stage it twice: the second copy would
    // find its .eaf already claimed and sit there reading "no .eaf names this
    // file". Name and size is what identifies a picked file.
    if (picked.length) {
      setMediaFiles((prev) => {
        const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
        return [...prev, ...picked.filter((f) => !seen.has(`${f.name}:${f.size}`))];
      });
    }
    if (!eafs.length) {
      if (chosen.length) return false; // media added to an existing batch
      throw new Error(t('Choose one or more .eaf, .TextGrid, .srt or .vtt files.'));
    }
    const parsed = [];
    for (const file of eafs) parsed.push(await readAnnotationFile(file));
    setSession((s) => adoptBatch(s, parsed, schemaOptions));
    return true;
  };

  return {
    recordMediaName,
    setRecordMediaName,
    files,
    mediaFiles,
    setMediaFiles,
    decoding,
    media,
    comparison,
    nodes,
    roles,
    fieldNames,
    build,
    problems,
    nearMissGroups,
    nearMissChoices,
    undecidedNearMisses: undecidedNearMisses(session),
    readFiles,
    removeEaf: (fileName) => setSession((s) => removeFile(s, fileName, schemaOptions)),
    removeMedia: (file) => setMediaFiles((prev) => prev.filter((f) => f !== file)),
    chooseNearMiss: (fold, choice) =>
      setSession((s) => chooseNearMiss(s, fold, choice, schemaOptions)),
    setRole: (key, role) => setSession((s) => setRole(s, key, role)),
    setName: (key, name) => setSession((s) => setName(s, key, name)),
    // A whole mapping at once, {roles, names} by row key, as if chosen row by
    // row (Suggest a mapping).
    applyMapping: (mapping) => setSession((s) => applyMapping(s, mapping)),
    // Where each sentence tier's text comes from, by row key, as the build
    // took it (session.js sessionBuild), and the choice of it.
    textFrom: build?.textFrom ?? {},
    setTextFrom: (key, from) => setSession((s) => setTextFrom(s, key, from)),
  };
}
