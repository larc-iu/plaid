// Moved to plaid-convert/src/igt/domain/igtConfig.js, but for what an
// import writes to a server: its record of a run (startedAt is the clock)
// and the marks on what it made. The record's shape and its readers are the
// package's.
import {
  IGT_NAMESPACE,
  IMPORT_KEY,
  importRanWhole,
  readImportState,
  vocabImporting,
} from '../../../plaid-convert/src/igt/domain/igtConfig.js';

export * from '../../../plaid-convert/src/igt/domain/igtConfig.js';

/** A new import record, as `markImportStarted` writes it. */
const newImportRecord = (kind, source) => ({
  kind,
  source: source ?? null,
  startedAt: new Date().toISOString(),
  vocabsMade: [],
});

/**
 * The import record as `igt` config cells, `{import: record}`, for an import
 * that writes it with the project it makes (runPlannedImport).
 */
export const importRecord = (kind, source) => ({ [IMPORT_KEY]: newImportRecord(kind, source) });

/**
 * Record that an import into this project has begun. Answers the record.
 * Throws when it cannot be written: a project the import cannot mark would
 * open as if complete, so the import stops there.
 */
export const markImportStarted = async (client, projectId, kind, source) => {
  const record = newImportRecord(kind, source);
  await client.projects.setConfig(projectId, IGT_NAMESPACE, IMPORT_KEY, record);
  return record;
};

/**
 * Add a vocabulary the import has just made to its `record`, as written
 * before, and mark the vocabulary as importing into `projectId` (R58): until
 * the whole import has run it does not open, takes no entries and is linked
 * into no other project. Answers the new record. Throws when a write fails.
 */
export const recordImportVocab = async (client, projectId, record, vocabId) => {
  // The record first: a vocabulary it names is taken by Delete or unmarked
  // at the end, marked or not, and one marked off the record would stay shut.
  const next = { ...record, vocabsMade: [...(record.vocabsMade || []), vocabId] };
  await client.projects.setConfig(projectId, IGT_NAMESPACE, IMPORT_KEY, next);
  await client.vocabLayers.setConfig(vocabId, IGT_NAMESPACE, IMPORT_KEY, { projectId });
  return next;
};

/**
 * Count `n` more entries the import made in `vocabId`, a vocabulary it did
 * not make, on its `record`. Answers the new record. Throws when it cannot
 * be written.
 */
export const recordImportEntries = async (client, projectId, record, vocabId, n) => {
  const added = record.entriesAdded || {};
  const next = { ...record, entriesAdded: { ...added, [vocabId]: (added[vocabId] || 0) + n } };
  await client.projects.setConfig(projectId, IGT_NAMESPACE, IMPORT_KEY, next);
  return next;
};

/**
 * Take the import's mark off a vocabulary, so it is an ordinary one again.
 * Says whether it did.
 */
export const unmarkVocab = async (client, vocabId) => {
  try {
    await client.vocabLayers.deleteConfig(vocabId, IGT_NAMESPACE, IMPORT_KEY);
    return true;
  } catch (err) {
    console.error('Could not take the import mark off the vocabulary:', err);
    return false;
  }
};

// A refusal's 403 or 404, read in place, not through plaid-ui's statusOf:
// this module's imports are part of the built-in rules' versions
// (builtinVersion.test.js).
const readStatus = (err) =>
  err?.status ?? Number(/\bHTTP (40[34])\b/.exec(String(err?.message))?.[1]);

/**
 * What a reader can learn of the project an import mark names: 'gone' when
 * core answers 404 (it says so to an admin only), 'unreadable' on a 403 (a
 * deleted project, or one this person cannot see), else 'live' (read, or not
 * reached). The status is read by readStatus.
 */
export const markProjectState = async (client, projectId) => {
  try {
    await client.projects.get(projectId);
    return 'live';
  } catch (err) {
    const status = readStatus(err);
    if (status === 404) return 'gone';
    if (status === 403) return 'unreadable';
    return 'live';
  }
};

/**
 * `vocabs` as every reader of the mark reads them (igt's vocabulary page and
 * lists, project settings, setup, the FLEx picker, plaid-dict's catalog): a
 * mark whose project is 'gone' (markProjectState) reads as no mark, so a
 * vocabulary a Delete kept and could not unmark is an ordinary one. One read
 * per project a mark names, and no write. For anyone but an admin a deleted
 * project reads 'unreadable' and the mark counts, and the vocabulary page
 * offers its maintainer to take it off.
 */
export const withLiveMarks = async (client, vocabs) => {
  const named = new Set(
    (vocabs || [])
      .filter((v) => vocabImporting(v?.config))
      .map((v) => v.config[IGT_NAMESPACE][IMPORT_KEY]?.projectId)
      .filter(Boolean),
  );
  const gone = new Set();
  await Promise.all(
    [...named].map(async (id) => {
      if ((await markProjectState(client, id)) === 'gone') gone.add(id);
    }),
  );
  if (!gone.size) return vocabs;
  return vocabs.map((v) => {
    const projectId = vocabImporting(v?.config)
      ? v.config[IGT_NAMESPACE][IMPORT_KEY]?.projectId
      : null;
    if (!gone.has(projectId)) return v;
    const { [IMPORT_KEY]: _, ...igt } = v.config[IGT_NAMESPACE];
    return { ...v, config: { ...v.config, [IGT_NAMESPACE]: igt } };
  });
};

/**
 * Record that it finished: the record first says so (`finished: true`), so a
 * project whose clear then fails is offered Try again on every screen, never
 * Delete. Then the mark comes off every vocabulary the record names, and the
 * record goes. Says whether it all went, since a project that keeps its
 * record does not open.
 */
export const markImportFinished = async (client, projectId) => {
  try {
    const record = readImportState((await client.projects.get(projectId))?.config);
    if (record && !importRanWhole(record)) {
      await client.projects.setConfig(projectId, IGT_NAMESPACE, IMPORT_KEY, {
        ...record,
        finished: true,
      });
    }
    for (const vocabId of record?.vocabsMade ?? []) {
      // A vocabulary gone since has no mark to take off, as Delete reads it.
      // Core answers anyone but an admin 403 `unresolved` for one.
      let vocab;
      try {
        vocab = await client.vocabLayers.get(vocabId);
      } catch (err) {
        const unresolved = readStatus(err) === 403 && err?.responseData?.unresolved === true;
        if (readStatus(err) === 404 || unresolved) continue;
        throw err;
      }
      if (vocabImporting(vocab?.config)) {
        await client.vocabLayers.deleteConfig(vocabId, IGT_NAMESPACE, IMPORT_KEY);
      }
    }
    await client.projects.deleteConfig(projectId, IGT_NAMESPACE, IMPORT_KEY);
    return true;
  } catch (err) {
    console.error('Could not record the import as finished:', err);
    return false;
  }
};
