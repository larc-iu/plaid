// The save of the project's annotation fields: what the Fields settings
// write (FieldsSettings.jsx), and what an assistant plan of new fields writes
// on approval (domain/fieldPlan.js), through the same code.
import { IGNORED_TOKENS_KEY, PLAID_NAMESPACE, uuidv7 } from '@larc-iu/plaid-client';
import { fieldKey } from './fieldNames.js';
import {
  findBaselineTextLayer,
  findWordTokenLayer,
  findSentenceTokenLayer,
  findMorphemeTokenLayer,
  readScope,
  readIgnoredTokens,
  ignoredTokensSetup,
  defaultIgnoredTokensSetup,
  storedIgnoredTokens,
  IGT_NAMESPACE,
  parentLayerFor,
  readFieldLang,
  readLexiconField,
  readSentenceRole,
  readTranslationLanguage,
  LEXICON_FIELD_KEY,
  SENTENCE_ROLE_KEY,
  TRANSLATION_LANGUAGE_KEY,
  IN_LIST_KEY,
  readInList,
} from './igtConfig.js';
import { readTagsetName } from './tagsets.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { fieldChange } from './fieldChange.js';
import { queueFieldDeclarations, refusedBySave } from './igtConstraints.js';
import { sameConfig, storedConfig } from '@ui/domain/configCells.js';
import { queueStated, tagsetsChangedError } from './tagsetsSave.js';

const PREDEFINED = ['Gloss', 'POS', 'Translation', 'Literal Translation', 'Note']; // i18n-ignore: default field names, stored
const isPredefinedField = (fieldName) => PREDEFINED.includes(fieldName);

// A field's identity on a layer: the same (scope, name) pair FieldsManager
// keys on, read off the layer's config.
export const layerKey = (layer) => fieldKey({ scope: readScope(layer.config), name: layer.name });

// The token layers the annotation fields hang off, and the span layers under
// them that carry a scope (those are the ones this section manages). Null when
// the project has no baseline yet, which is what the setup wizard is for.
export const layersOf = (project) => {
  const textLayer = project?.textLayers?.length ? findBaselineTextLayer(project.textLayers) : null;
  if (!textLayer) return null;
  const primary = findWordTokenLayer(textLayer.tokenLayers);
  if (!primary) return null;
  const sentence = findSentenceTokenLayer(textLayer.tokenLayers);
  const morpheme = findMorphemeTokenLayer(textLayer.tokenLayers);
  // All three scopes: omitting morpheme layers here used to make
  // Morpheme-field deletion a silent no-op.
  const spanLayers = [
    ...(primary.spanLayers || []),
    ...(sentence?.spanLayers || []),
    ...(morpheme?.spanLayers || []),
  ];
  return { primary, sentence, morpheme, managed: spanLayers.filter((l) => readScope(l.config)) };
};

// What FieldsManager shows, read off a project. Null means "use the defaults".
export const extractFields = (project) => {
  const layers = layersOf(project);
  if (!layers) return null;
  const ignoredTokensConfig = readIgnoredTokens(layers.primary.config);
  const fields = layers.managed.map((spanLayer) => ({
    name: spanLayer.name,
    scope: readScope(spanLayer.config),
    isCustom: !isPredefinedField(spanLayer.name),
    tagset: readTagsetName(spanLayer.config),
    lang: readFieldLang(spanLayer.config),
    lexiconField: readLexiconField(spanLayer.config),
    sentenceRole: readSentenceRole(spanLayer.config),
    language: readTranslationLanguage(spanLayer.config),
    inList: readInList(spanLayer.config),
  }));
  if (fields.length === 0 && !ignoredTokensConfig) return null;

  const ignoredTokens = ignoredTokensConfig ? ignoredTokensSetup(ignoredTokensConfig) : null;
  return { fields, ignoredTokens };
};

// The fields `fields` (whose tagset a save sets) as `queueFieldDeclarations`
// takes them: each with its layer's config as it will be after the save, and
// as it is now.
// `layerOf` maps a field's key to its layer, absent for one the save makes,
// and `idOf` a key to the layer id.
const declarationsOf = (fields, layerOf, idOf) =>
  fields.map((field) => {
    const key = fieldKey(field);
    const layer = layerOf.get(key);
    const igt = { ...layer?.config?.[IGT_NAMESPACE], scope: field.scope };
    if (field.tagset) igt.tagset = field.tagset;
    else delete igt.tagset;
    return {
      id: idOf(key),
      name: field.name,
      config: { ...layer?.config, [IGT_NAMESPACE]: igt },
      configBefore: layer?.config,
      // A new field's layer holds nothing to repair.
      constraints: layer ? (layer.constraints ?? {}) : null,
    };
  });

// Everything a save writes once each field has its layer: the ignored
// tokens, the removed fields' layers, and each field's tagset and language,
// each only when the user changed it on this page. A value someone else
// changed since the page read it refuses the save (409), and so does the
// server when it changes between this read and the write.
const queueRest = (b, data, change, { primary, managed }, layerIds, projectConfig) => {
  const changedElsewhere = () => Object.assign(new Error('Changed elsewhere'), { status: 409 }); // i18n-ignore: a 409, which notifyError words
  const shown = new Map(data.previous.fields.map((f) => [fieldKey(f), f]));
  const layerOf = new Map(managed.map((l) => [layerKey(l), l]));

  if (change.ignoredTokens) {
    const raw = storedConfig(primary, PLAID_NAMESPACE, IGNORED_TOKENS_KEY);
    const stored = storedIgnoredTokens(raw ? ignoredTokensSetup(raw) : defaultIgnoredTokensSetup());
    const next = storedIgnoredTokens(data.ignoredTokens);
    if (!sameConfig(stored, next)) {
      if (!sameConfig(stored, storedIgnoredTokens(data.previous.ignoredTokens))) {
        throw changedElsewhere();
      }
      b.tokenLayers.setConfig(primary.id, PLAID_NAMESPACE, IGNORED_TOKENS_KEY, next, undefined, {
        expected: raw,
      });
    }
  }

  // Delete the span layers of the fields removed here. A layer this page
  // never listed is someone else's and stays.
  for (const field of change.removed) {
    const key = fieldKey(field);
    const layerId = layerIds.get(key);
    if (!layerId) continue;
    b.spanLayers.delete(layerId);
    layerIds.delete(key);
  }

  // Each field's tagset reference, language, Lexicon field and role, for the
  // fields whose value the user changed here. A field stores the tagset's NAME, never a copy of
  // the list, so pointing two fields at one tagset is what makes them share
  // it. The language is the record the exporters read.
  const sync = (fields, cell, read, valueOf, write) => {
    for (const field of fields) {
      const key = fieldKey(field);
      const layerId = layerIds.get(key);
      // A field this page showed and someone else removed since.
      if (!layerId) throw changedElsewhere();
      const next = valueOf(field);
      // A layer this batch makes has nothing stored yet.
      const layer = layerOf.get(key);
      const stored = layer ? read(layer.config) : null;
      if (next === stored) continue;
      const was = shown.has(key) ? valueOf(shown.get(key)) : null;
      if (stored !== was) throw changedElsewhere();
      write(layerId, next, { expected: storedConfig(layer, IGT_NAMESPACE, cell) });
    }
  };
  sync(
    change.tagset,
    'tagset',
    readTagsetName,
    (f) => f.tagset ?? null,
    (id, next, options) =>
      next
        ? b.spanLayers.setConfig(id, IGT_NAMESPACE, 'tagset', next, undefined, options)
        : b.spanLayers.deleteConfig(id, IGT_NAMESPACE, 'tagset', undefined, options),
  );
  sync(
    change.lang,
    'lang',
    readFieldLang,
    (f) => f.lang || null,
    (id, next, options) =>
      next
        ? b.spanLayers.setConfig(id, IGT_NAMESPACE, 'lang', next, undefined, options)
        : b.spanLayers.deleteConfig(id, IGT_NAMESPACE, 'lang', undefined, options),
  );
  sync(
    change.lexiconField,
    LEXICON_FIELD_KEY,
    readLexiconField,
    (f) => f.lexiconField || null,
    (id, next, options) =>
      next
        ? b.spanLayers.setConfig(id, IGT_NAMESPACE, LEXICON_FIELD_KEY, next, undefined, options)
        : b.spanLayers.deleteConfig(id, IGT_NAMESPACE, LEXICON_FIELD_KEY, undefined, options),
  );
  sync(
    change.sentenceRole,
    SENTENCE_ROLE_KEY,
    readSentenceRole,
    (f) => (f.scope === 'Sentence' && f.sentenceRole) || null,
    (id, next, options) =>
      next
        ? b.spanLayers.setConfig(id, IGT_NAMESPACE, SENTENCE_ROLE_KEY, next, undefined, options)
        : b.spanLayers.deleteConfig(id, IGT_NAMESPACE, SENTENCE_ROLE_KEY, undefined, options),
  );
  // A translation field's confirmed language, which a model trainer outside
  // the app translates into.
  sync(
    change.language,
    TRANSLATION_LANGUAGE_KEY,
    readTranslationLanguage,
    (f) => (f.scope === 'Sentence' && f.language) || null,
    (id, next, options) =>
      next
        ? b.spanLayers.setConfig(
            id,
            IGT_NAMESPACE,
            TRANSLATION_LANGUAGE_KEY,
            next,
            undefined,
            options,
          )
        : b.spanLayers.deleteConfig(
            id,
            IGT_NAMESPACE,
            TRANSLATION_LANGUAGE_KEY,
            undefined,
            options,
          ),
  );

  // Whether the document list shows the field's progress, stored only when on.
  sync(
    change.inList,
    IN_LIST_KEY,
    readInList,
    (f) => !!f.inList,
    (id, next, options) =>
      next
        ? b.spanLayers.setConfig(id, IGT_NAMESPACE, IN_LIST_KEY, true, undefined, options)
        : b.spanLayers.deleteConfig(id, IGT_NAMESPACE, IN_LIST_KEY, undefined, options),
  );

  // The rules of each field whose tagset this save sets, a new field's
  // included: one annotation per token, and a closed tagset's list. In the
  // same batch, so a tagset the stored values break is refused with them.
  queueFieldDeclarations(
    b,
    declarationsOf(change.tagset, layerOf, (key) => layerIds.get(key)),
    projectConfig,
    projectConfig,
  );
};

/**
 * Get ready to save `data`, the fields table after an edit and before it
 * ({fields, ignoredTokens, previous}), reading the project fresh. Throws
 * when the project has no baseline, and with `refusedValues` when a closed
 * list the stored values break would refuse the save. Returns the function
 * that queues every write of the save on a batch: each new field's layer
 * with its scope, then the rest, its rules included. `tagsetsRead` is the
 * project's tagsets as the caller read them, stated by a save that sets a
 * field's tagset, so one changed elsewhere since refuses it.
 */
export const prepareFieldsSave = async (client, projectId, data, { tagsetsRead }) => {
  // Fresh from the server: this creates and deletes layers, so it has to
  // see the ones that exist right now, not the ones the last render saw.
  const fresh = await client.projects.get(projectId);
  const layers = layersOf(fresh);
  if (!layers) {
    throw new Error(notSetUp('No baseline text layer found in project')); // i18n-ignore: console only
  }
  const { primary, sentence, morpheme, managed } = layers;

  // What this save changes is the difference between the table before and
  // after the user's edit, never between the table and the server. A page
  // opened before another maintainer added a field does not list it, and
  // diffing against the server deleted that field with its annotations.
  const change = fieldChange(data);
  // (scope, name) -> span layer id, kept current through the creates and
  // deletes below so the tagset sync at the end can find every field.
  const layerIds = new Map(managed.map((l) => [layerKey(l), l.id]));

  // A closed list the stored values break would be refused whole: ask
  // first, and say which values are in the way. A field this save makes
  // holds no values.
  const layerOf = new Map(managed.map((l) => [layerKey(l), l]));
  const asked = await refusedBySave(
    client,
    declarationsOf(
      change.tagset.filter((f) => layerOf.has(fieldKey(f))),
      layerOf,
      (key) => layerOf.get(key).id,
    ),
    fresh?.config,
    fresh?.config,
  );
  if (asked.length) {
    // i18n-ignore: never shown, RefusedValuesNotice says it
    throw Object.assign(new Error('Values in use are not in the list'), {
      refusedValues: asked,
    });
  }

  // The parent of each field added here that has no layer yet.
  const toCreate = [];
  for (const field of change.added) {
    if (layerIds.has(fieldKey(field))) continue;
    // Choose parent layer based on field scope (Morpheme fields used to
    // be wrongly parented under the word layer, breaking annotation).
    const parentLayerId = parentLayerFor(field.scope, {
      sentence: sentence?.id,
      morpheme: morpheme?.id,
      word: primary.id,
    });
    if (!parentLayerId) {
      throw new Error(
        notSetUp(`No ${field.scope.toLowerCase()} token layer found for field ${field.name}`),
      );
    }
    toCreate.push({ field, parentLayerId });
  }

  // A refusal of any of it leaves no layer without its rules.
  return (b) => {
    if (change.tagset.length) queueStated(b.projects, projectId, 'tagsets', tagsetsRead);
    for (const { field, parentLayerId } of toCreate) {
      const id = uuidv7();
      b.spanLayers.create(parentLayerId, field.name, undefined, { id });
      b.spanLayers.setConfig(id, IGT_NAMESPACE, 'scope', field.scope);
      layerIds.set(fieldKey(field), id);
    }
    queueRest(b, data, change, layers, layerIds, fresh?.config);
  };
};

/**
 * The words of a refused save's error when the tagsets it stated changed
 * since they were read (`tagsetsChangedError`), else the error as it was.
 */
export const fieldsSaveError = (client, projectId, error, tagsetsRead) =>
  tagsetsChangedError(error, tagsetsRead, async () =>
    storedConfig(await client.projects.get(projectId), IGT_NAMESPACE, 'tagsets'),
  );

/**
 * Save `data` (see `prepareFieldsSave`) as one batch, so it lands whole or
 * not at all. Throws as `prepareFieldsSave` does, and with the batch's
 * refusal, worded by `fieldsSaveError`.
 */
export const saveFields = async (client, projectId, data, { tagsetsRead }) => {
  const queue = await prepareFieldsSave(client, projectId, data, { tagsetsRead });
  try {
    await client.batched(queue);
  } catch (error) {
    throw await fieldsSaveError(client, projectId, error, tagsetsRead);
  }
};
