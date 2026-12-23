// The write of the project's Tagsets settings (TagsetsSettings.jsx), apart
// from the screen so a script or a test can run the same batch.

// Relative imports only, as igtConstraints.js: plain node runs this too.
import { IGT_NAMESPACE, readDocumentMetadata } from './igtConfig.js';
import { getIgtLayerInfo } from './layerInfo.js';
import { governedFields, readTagsetName, readTagsets } from './tagsets.js';
import { igtFields, queueFieldDeclarations } from './igtConstraints.js';
import { t, msg } from '../../../plaid-ui/src/lib/i18n.js';
import {
  expectStored,
  isConfigConflict,
  sameConfig,
  storedConfig,
  withStoredConfig,
} from '../../../plaid-ui/src/domain/configCells.js';

/** What a save that read the tagsets says when they changed before it landed (a message). */
export const TAGSETS_CHANGED = msg('Tagsets changed elsewhere. Reload and redo your change.');

/**
 * Queue on `api` (a batch's `projects`, `spanLayers` or `vocabLayers`) a
 * write that changes nothing and states that the IGT cell `key` of `id`
 * still holds `read` (undefined: absent, null: a stored JSON null). Core
 * writes nothing for it and refuses the whole batch (409) when the cell
 * changed since.
 */
export const queueStated = (api, id, key, read) =>
  read === undefined
    ? api.deleteConfig(id, IGT_NAMESPACE, key, undefined, { expected: null })
    : api.setConfig(id, IGT_NAMESPACE, key, read, undefined, { expected: read });

/**
 * A save's refusal as the screen says it: a 409 of a save that stated the
 * tagsets it read (`read`, as stored) is TAGSETS_CHANGED when the tagsets
 * `readNow()` finds are others (marked `tagsetsChanged`), and `error` itself
 * otherwise.
 */
export const tagsetsChangedError = async (error, read, readNow) => {
  if (!isConfigConflict(error)) return error;
  let now;
  try {
    now = await readNow();
  } catch {
    return error;
  }
  if (sameConfig(now ?? null, read ?? null)) return error;
  return Object.assign(new Error(t(TAGSETS_CHANGED), { cause: error }), { tagsetsChanged: true });
};

/**
 * The names of the tagsets `live` holds that a save of `next` deletes (a
 * rename's old name is not deleted: its fields follow it).
 */
const removedTagsets = (live, next, renamed) =>
  new Set(
    Object.keys(storedConfig(live, IGT_NAMESPACE, 'tagsets') || {}).filter(
      (name) => !Object.hasOwn(next || {}, name) && name !== renamed?.from,
    ),
  );

/**
 * What a Tagsets save of `next` over `before` (tagsets by name) is called in
 * Activity: what it does to which tagset. `renamed` is `{from, to}` or null.
 */
export const tagsetsSaveLabel = (before, next, renamed = null) => {
  if (renamed) return `Rename tagset “${renamed.from}” to “${renamed.to}”`;
  const names = [...new Set([...Object.keys(before), ...Object.keys(next)])].filter(
    (name) => !sameConfig(before[name] ?? null, next[name] ?? null),
  );
  if (names.length !== 1) return 'Change the tagsets';
  const [name] = names;
  if (!Object.hasOwn(before, name)) return `Create tagset “${name}”`;
  if (!Object.hasOwn(next, name)) return `Delete tagset “${name}”`;
  return `Change tagset “${name}”`;
};

/**
 * What a Tagsets save of `next` over `live` (the project as the save read
 * it) does to the fields: `fields`, every IGT field as it will be after the
 * save (a field naming the renamed tagset read under its new name, with
 * `configBefore`), and `after`, the project config after it. `renamed` is
 * `{from, to}` or null. What `refusedBySave` and `queueTagsetsSave` take.
 */
export const tagsetsSaveFields = (live, next, renamed = null) => {
  const removed = removedTagsets(live, next, renamed);
  const fields = igtFields(getIgtLayerInfo(live)).map((sl) => {
    const name = readTagsetName(sl.config);
    if (renamed && name === renamed.from) {
      return {
        ...withStoredConfig(sl, IGT_NAMESPACE, 'tagset', renamed.to),
        configBefore: sl.config,
      };
    }
    if (removed.has(name)) {
      return {
        ...withStoredConfig(sl, IGT_NAMESPACE, 'tagset', undefined),
        configBefore: sl.config,
      };
    }
    return sl;
  });
  const after = withStoredConfig(live, IGT_NAMESPACE, 'tagsets', next).config;
  return { fields, after };
};

/**
 * Queue on batch `b` a Tagsets save: the tagsets `next` (expecting
 * `expected`, the tagsets the page read), every field that names a renamed
 * tagset pointed at its new name, and the rules of each field in force whose
 * rules the save changes (`queueFieldDeclarations`). All in one batch, so no
 * read ever sees a field naming a tagset that is gone, and a field another
 * maintainer pointed elsewhere since `live` was read refuses the whole save.
 * A save that renames or deletes a tagset also states every other field's
 * tagset as `live` read it (`queueStated`), so a field pointed at that
 * tagset since refuses the save too.
 * `fields` and `after` are `tagsetsSaveFields(live, next, renamed)`.
 * Returns how many fields it repointed.
 */
export const queueTagsetsSave = (
  b,
  projectId,
  live,
  next,
  { renamed = null, expected, fields, after },
) => {
  b.projects.setConfig(projectId, IGT_NAMESPACE, 'tagsets', next, undefined, { expected });
  const layers = igtFields(getIgtLayerInfo(live));
  const named = renamed
    ? governedFields(getIgtLayerInfo(live), live?.config).filter(
        (g) => g.tagsetName === renamed.from,
      )
    : [];
  // A deleted tagset's fields go back to free in the same batch: left naming
  // it, they came back under the next tagset given that name (H6-3).
  const removed = removedTagsets(live, next, renamed);
  const freed = governedFields(getIgtLayerInfo(live), live?.config).filter((g) =>
    removed.has(g.tagsetName),
  );
  const repointedIds = new Set(
    [...named, ...freed].filter((g) => g.kind === 'span').map((g) => g.layerId),
  );
  const removesName = Object.keys(storedConfig(live, IGT_NAMESPACE, 'tagsets') || {}).some(
    (name) => !Object.hasOwn(next || {}, name),
  );
  if (removesName) {
    for (const sl of layers) {
      if (!repointedIds.has(sl.id)) {
        queueStated(b.spanLayers, sl.id, 'tagset', storedConfig(sl, IGT_NAMESPACE, 'tagset'));
      }
    }
    if (![...named, ...freed].some((g) => g.kind === 'metadata')) {
      queueStated(
        b.projects,
        projectId,
        'documentMetadata',
        storedConfig(live, IGT_NAMESPACE, 'documentMetadata'),
      );
    }
  }
  const byId = new Map(layers.map((sl) => [sl.id, sl]));
  for (const g of freed) {
    if (g.kind !== 'span') continue;
    b.spanLayers.deleteConfig(g.layerId, IGT_NAMESPACE, 'tagset', undefined, {
      expected: byId.get(g.layerId)?.config?.[IGT_NAMESPACE]?.tagset ?? g.tagsetName,
    });
  }
  if (renamed) {
    for (const g of named) {
      if (g.kind !== 'span') continue;
      b.spanLayers.setConfig(g.layerId, IGT_NAMESPACE, 'tagset', renamed.to, undefined, {
        expected: byId.get(g.layerId)?.config?.[IGT_NAMESPACE]?.tagset ?? renamed.from,
      });
    }
  }
  if ([...named, ...freed].some((g) => g.kind === 'metadata')) {
    const meta = (readDocumentMetadata(live?.config) || []).map((f) => {
      if (renamed && f.tagset === renamed.from) return { ...f, tagset: renamed.to };
      if (removed.has(f.tagset)) {
        const { tagset: _gone, ...rest } = f;
        return rest;
      }
      return f;
    });
    b.projects.setConfig(
      projectId,
      IGT_NAMESPACE,
      'documentMetadata',
      meta,
      undefined,
      expectStored(live, IGT_NAMESPACE, 'documentMetadata'),
    );
  }
  queueFieldDeclarations(b, fields, after, live?.config);
  return named.length;
};

/**
 * The project's tagsets as `live` holds them with `parts` added at the end of
 * tagset `tagsetName`'s values, and the parts that were not there yet, as
 * `{value}` entries (`fresh`, empty when there is nothing to add). Throws
 * when the tagset is gone.
 */
export const tagsetsWithValues = (live, tagsetName, parts) => {
  const tagsets = readTagsets(live?.config);
  const tagset = tagsets[tagsetName];
  if (!tagset) throw new Error(t('Tagset "{name}" no longer exists', { name: tagsetName }));
  const have = new Set(tagset.values.map((v) => v.value));
  const fresh = [...new Set(parts)].filter((v) => v && !have.has(v)).map((value) => ({ value }));
  const next = { ...tagsets, [tagsetName]: { ...tagset, values: [...tagset.values, ...fresh] } };
  return { fresh, next };
};

/**
 * Queue on batch `b` the tagsets `next` from `tagsetsWithValues(live, ...)`,
 * expecting the tagsets `live` holds. A closed tagset's list is a rule its
 * fields hold on the server, so the fields it governs take the new list in the
 * same batch.
 */
export const queueTagsetValuesAdd = (b, projectId, live, next) => {
  b.projects.setConfig(
    projectId,
    IGT_NAMESPACE,
    'tagsets',
    next,
    undefined,
    expectStored(live, IGT_NAMESPACE, 'tagsets'),
  );
  queueFieldDeclarations(
    b,
    igtFields(getIgtLayerInfo(live)),
    withStoredConfig(live, IGT_NAMESPACE, 'tagsets', next).config,
    live?.config,
  );
};

/**
 * Queue on batch `b` a lexicon's entry fields save: `fields` (its `fields`
 * config) expecting `fieldsRead`. A save that sets a field's tagset
 * (`statesTagsets`) also states the lexicon's tagsets as the page read them
 * (`tagsetsRead`, `queueStated`), so a tagset renamed or deleted since
 * refuses it, as the project's Fields screen does.
 */
export const queueLexiconFieldsSave = (
  b,
  vocabId,
  fields,
  { fieldsRead, statesTagsets = false, tagsetsRead } = {},
) => {
  if (statesTagsets) queueStated(b.vocabLayers, vocabId, 'tagsets', tagsetsRead);
  b.vocabLayers.setConfig(vocabId, IGT_NAMESPACE, 'fields', fields, undefined, {
    expected: fieldsRead,
  });
};

/**
 * A lexicon's entry fields (`fields`, a list of `{name, tagset, ...}`) after
 * a Tagsets save of `next` over `tagsetsBefore`: a field naming the renamed
 * tagset (`renamed`, `{from, to}` or null) names its new name, and one naming
 * a deleted tagset names none, so a new tagset given that name governs no
 * field (H6-3). null when no field changes.
 */
export const lexiconFieldsAfterTagsetsSave = (fields, tagsetsBefore, next, renamed = null) => {
  const removed = new Set(
    Object.keys(tagsetsBefore && typeof tagsetsBefore === 'object' ? tagsetsBefore : {}).filter(
      (name) => !Object.hasOwn(next || {}, name) && name !== renamed?.from,
    ),
  );
  const changes = (f) => (renamed && f.tagset === renamed.from) || removed.has(f.tagset);
  if (!fields.some(changes)) return null;
  return fields.map((f) => {
    if (renamed && f.tagset === renamed.from) return { ...f, tagset: renamed.to };
    if (removed.has(f.tagset)) return { ...f, tagset: null };
    return f;
  });
};

/**
 * Queue on batch `b` a lexicon's Tagsets save: the tagsets `next` expecting
 * `tagsetsRead`, and the entry fields `fields` (the config with every field
 * naming a renamed tagset pointed at its new name) expecting `fieldsRead`,
 * in the same batch, as the project's Tagsets screen repoints. A save that
 * renames or deletes a tagset and repoints nothing states the fields as
 * read, so a field pointed at that tagset since refuses it. `fields` null:
 * nothing to repoint.
 */
export const queueLexiconTagsetsSave = (b, vocabId, next, { tagsetsRead, fields, fieldsRead }) => {
  b.vocabLayers.setConfig(vocabId, IGT_NAMESPACE, 'tagsets', next, undefined, {
    expected: tagsetsRead,
  });
  if (fields) {
    b.vocabLayers.setConfig(vocabId, IGT_NAMESPACE, 'fields', fields, undefined, {
      expected: fieldsRead,
    });
  } else if (
    Object.keys(tagsetsRead && typeof tagsetsRead === 'object' ? tagsetsRead : {}).some(
      (name) => !Object.hasOwn(next || {}, name),
    )
  ) {
    queueStated(b.vocabLayers, vocabId, 'fields', fieldsRead);
  }
};
