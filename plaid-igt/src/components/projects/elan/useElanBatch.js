// Reading a batch of .eaf files and deciding what their tiers become: the half
// of an ELAN import that is the same whether the files are becoming a new
// project or new documents in one that already exists.
//
// What differs between the two callers is what a field NAME means (a name to
// create, or one of the project's existing fields) and what happens on Import.
// Everything up to that point lives here.

import { useMemo, useState } from 'react';
import { readEaf } from '@/import/elan/readEaf';
import { readTextGridFile, preferTiers } from '@/import/elan/readTextGrid';
import { readSubtitles } from '@/import/subtitles/readSubtitles';
import { readTextFile } from '@ui/lib/textFile.js';
import {
  canonicalOf,
  compareSchemas,
  nearMissesUnder,
  validateBatch,
  ROLES,
  SCOPE_OF_ROLE,
} from '@/import/elan/schema';
import { buildElanBatch, defaultFieldName, matchMediaFiles } from '@/import/elan/buildDocuments';
import { fieldWorksFieldNames } from '@/import/elan/tierNaming';
import { readyRecordings } from '@/utils/readyRecordings';
import { t } from '@ui/lib/i18n.js';

// An annotation file: an .eaf, or a Praat TextGrid or subtitles, which
// readTextGrid and readSubtitles read into the same shape.
const EAF = /\.(eaf|textgrid|srt|vtt)$/i;
const TEXTGRID = /\.textgrid$/i;
const SUBTITLES = /\.(srt|vtt)$/i;

/** Split a picked file list into the annotation files and everything else. */
export const partitionPicked = (fileList) => {
  const all = [...(fileList || [])];
  return { eafs: all.filter((f) => EAF.test(f.name)), media: all.filter((f) => !EAF.test(f.name)) };
};

/** One entry per node in a field role, as the tier-naming helpers take them. */
export const fieldTierEntries = (nodes, roles) =>
  nodes
    .map((node) => ({
      key: node.key,
      name: defaultFieldName(node),
      scope: SCOPE_OF_ROLE[roles[node.key]],
    }))
    .filter((e) => e.scope);

// A new project's fields: a FieldWorks-shaped tier is named as the FLEx
// importer would name the field, anything else after the tier.
const newFieldNames = (nodes, roles) => fieldWorksFieldNames(fieldTierEntries(nodes, roles));

/**
 * @param options.skipEmptyTiers  give a tier with no annotations no role. A
 *   corpus template carries tiers nobody has filled in yet, and in a project
 *   that already has its fields those would only add empty ones.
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
  const [files, setFiles] = useState(null); // parsed .eaf objects
  const [mediaFiles, setMediaFiles] = useState([]);
  // The recording being converted to PCM WAV, by name, or null.
  const [decoding, setDecoding] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [nearMissChoices, setNearMissChoices] = useState({});
  const [nearMissGroups, setNearMissGroups] = useState([]);
  const [roles, setRoles] = useState({});
  // The tiers, by id, whose role the person chose, as against the review's
  // suggestion. A pick moves only suggested roles (setRole).
  const [rolesChosen, setRolesChosen] = useState(() => new Set());
  const [fieldNames, setFieldNames] = useState({});
  const [recordMediaName, setRecordMediaName] = useState(true);

  const nodes = useMemo(() => comparison?.nodes ?? [], [comparison]);
  const problems = useMemo(
    () => (comparison?.consistent ? validateBatch(comparison, roles) : []),
    [comparison, roles],
  );

  // Which recording belongs to which .eaf, recomputed with either list.
  const media = useMemo(() => matchMediaFiles(files || [], mediaFiles), [files, mediaFiles]);

  // Re-derived whenever a mapping choice changes, so the review numbers always
  // describe what the import would actually do.
  const build = useMemo(() => {
    if (!files || !comparison?.consistent || problems.length) return null;
    try {
      return buildElanBatch(comparison, roles, {
        fieldNames,
        mediaByFile: media.byFile,
        mediaTracks: media.tracks,
        recordMediaName,
        ignoredTokens,
      });
    } catch (e) {
      console.error('ELAN build failed:', e);
      return null;
    }
  }, [files, comparison, roles, fieldNames, problems, media, recordMediaName, ignoredTokens]);

  // Adopt a schema: suggest the roles and field names for it, keeping whatever
  // the user has already chosen for nodes that survive. A merge changes node
  // keys, so the mapping has to be rebuilt rather than carried over wholesale.
  const applySchema = (result) => {
    setComparison(result);
    const suggested = result.consistent ? result.suggested : {};
    const roleOf = { ...suggested };
    if (skipEmptyTiers) {
      for (const n of result.nodes) if (!n.annotationCount) roleOf[n.key] = ROLES.OFF;
    }
    setRoles((prev) => {
      const next = { ...roleOf };
      for (const n of result.nodes) if (prev[n.key] !== undefined) next[n.key] = prev[n.key];
      return next;
    });
    // Named from the SUGGESTED roles, not the ones an empty tier is forced to:
    // switching one on later should find its field already chosen.
    const placed = namesFor?.(result.nodes, suggested) ?? {};
    setFieldNames((prev) =>
      Object.fromEntries(
        result.nodes.map((n) => [n.key, prev[n.key] ?? placed[n.key] ?? defaultFieldName(n)]),
      ),
    );
  };

  // Take a parsed batch. Its near misses are what it reads like before any
  // of them is decided.
  const adoptBatch = (parsed) => {
    const result = compareSchemas(parsed);
    setFiles(parsed);
    setRolesChosen(new Set());
    setNearMissGroups(result.nearMisses);
    setNearMissChoices({});
    applySchema(result);
  };

  /** Re-read the batch under a new set of merge decisions. */
  // A pair under parents that read alike can be merged once the parents are
  // (nearMissesUnder), and a merge that no longer can be is undecided again.
  const chooseNearMiss = (fold, choice) => {
    const under = nearMissesUnder(files, nearMissGroups, { ...nearMissChoices, [fold]: choice });
    setNearMissGroups(under.groups);
    setNearMissChoices(under.choices);
    applySchema(compareSchemas(files, canonicalOf(under.choices)));
  };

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
    for (const file of eafs) {
      parsed.push(
        TEXTGRID.test(file.name)
          ? await readTextGridFile(file)
          : SUBTITLES.test(file.name)
            ? readSubtitles(await readTextFile(file, file.name), file.name)
            : readEaf(await readTextFile(file, file.name), file.name),
      );
    }
    adoptBatch(parsed);
    return true;
  };

  /**
   * Drop one .eaf from the batch. The schema is re-derived from what is left,
   * since a tier tree that only the removed file had is no longer part of it.
   */
  const removeEaf = (fileName) => {
    const kept = (files || []).filter((f) => f.fileName !== fileName);
    if (!kept.length) {
      setFiles(null);
      setComparison(null);
      setNearMissGroups([]);
      setNearMissChoices({});
      return;
    }
    const result = compareSchemas(kept);
    // The merge decisions stand for every pair the batch still has: dropping
    // them would un-fold the tiers the mapping is filed under.
    const folds = new Set(result.nearMisses.map((g) => g.fold));
    const under = nearMissesUnder(
      kept,
      result.nearMisses,
      Object.fromEntries(Object.entries(nearMissChoices).filter(([fold]) => folds.has(fold))),
    );
    const canonical = canonicalOf(under.choices);
    setFiles(kept);
    setNearMissGroups(under.groups);
    setNearMissChoices(under.choices);
    applySchema(canonical ? compareSchemas(kept, canonical) : result);
  };

  /**
   * Give a tier a role. A TextGrid's tree is read off the tiers before each
   * one in the file, so a tier picked for the sentences is read again as the
   * file's first: a translation or word tier listed before it then hangs under
   * it. It takes the sentences. A tier that moved under it and was the
   * sentences, or left out by the review rather than by the person, becomes a sentence field when it is on its times,
   * time alignment when it is inside them. Every other tier keeps its role and
   * field name.
   */
  const setRole = (key, role) => {
    const node = nodes.find((n) => n.key === key);
    if (node) setRolesChosen((had) => new Set([...had, ...node.tierIds]));
    const flipped =
      role === ROLES.UTTERANCE && node ? files.map((f) => preferTiers(f, node.tierIds)) : files;
    if (flipped.every((f, i) => f === files[i])) {
      setRoles((r) => ({ ...r, [key]: role }));
      return;
    }
    const roleOf = new Map();
    const nameOf = new Map();
    for (const n of nodes) {
      for (const id of n.tierIds) {
        roleOf.set(id, roles[n.key]);
        nameOf.set(id, fieldNames[n.key]);
      }
    }
    // What each moved tier now hangs under, by tier id.
    const chosen = new Set(node.tierIds);
    flipped.forEach((f, i) => {
      f.tiers.forEach((tier, j) => {
        const was = files[i].tiers[j];
        if (tier.parentRef === was.parentRef || !chosen.has(tier.parentRef)) return;
        const had = roleOf.get(tier.id);
        if (had !== ROLES.UTTERANCE && (had !== ROLES.OFF || rolesChosen.has(tier.id))) return;
        roleOf.set(
          tier.id,
          f.linguisticTypes[tier.typeRef]?.constraint === 'Symbolic_Association'
            ? ROLES.SENTENCE_FIELD
            : ROLES.ALIGNMENT,
        );
      });
    });
    for (const id of node.tierIds) roleOf.set(id, ROLES.UTTERANCE);
    const result = compareSchemas(flipped, canonicalOf(nearMissChoices));
    setFiles(flipped);
    setComparison(result);
    setRoles(
      Object.fromEntries(
        result.nodes.map((n) => [
          n.key,
          roleOf.get(n.tierIds[0]) ?? result.suggested?.[n.key] ?? ROLES.OFF,
        ]),
      ),
    );
    setFieldNames(
      Object.fromEntries(
        result.nodes.map((n) => [n.key, nameOf.get(n.tierIds[0]) ?? defaultFieldName(n)]),
      ),
    );
  };

  const reset = () => {
    setFiles(null);
    setRolesChosen(new Set());
    setComparison(null);
    setMediaFiles([]);
    setNearMissGroups([]);
    setNearMissChoices({});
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
    undecidedNearMisses: nearMissGroups.filter((g) => !nearMissChoices[g.fold]),
    readFiles,
    removeEaf,
    removeMedia: (file) => setMediaFiles((prev) => prev.filter((f) => f !== file)),
    chooseNearMiss,
    setRole,
    setName: (key, name) => setFieldNames((n) => ({ ...n, [key]: name })),
    reset,
  };
}
