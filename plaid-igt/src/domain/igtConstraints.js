// The layer rules IGT declares on the layers it owns (plaid-core's layer
// constraints), and the few places it reads them back.
//
// The server holds the rules and applies them inside every write, whoever
// writes: a word merged in another app joins IGT's doubled annotations and
// drops the extra vocabulary link in the merge's own transaction, a morpheme
// left without a word of its extent is deleted with the text save that did
// it, and a value outside a closed tagset is refused. What IGT used to heal
// on open, and the second batch its own merge used to send, are gone.

// Relative imports only: project setup (executeSetup.js) runs this from plain
// node too.
import { metadataOps, uuidv7 } from '@larc-iu/plaid-client';
import { IGT_NAMESPACE, fieldConfigCells } from './igtConfig.js';
import { findDoubles } from './doubles.js';
import { settledId } from '../../../plaid-ui/src/domain/pendingIds.js';
import { ensureLayerConstraints } from '../../../plaid-ui/src/lib/layerConstraints.js';
import { declareIgtRulesWith, newFieldLayer, savedListsToAsk } from './igtLayerRules.js';

export * from './igtLayerRules.js';

/**
 * Queue on batch `b`, after a merge, `stamp` (the writer's joinedSpanStamp)
 * on each span the merge joined a value into, by id. Nothing when the stamp
 * is null.
 */
export const sendJoinedStamps = (b, spanIds, stamp) => {
  if (!stamp) return;
  for (const id of spanIds) b.spans.patchMetadata(settledId(id), metadataOps(stamp));
};

/**
 * Queue on batch `b` a new field's span layer under `parentLayerId`
 * (`newFieldLayer`), its config cells and its rules. Since the rules go in
 * the batch that makes it, no failure after it leaves the field without
 * them. Returns the new layer's id.
 */
export const queueNewField = (b, parentLayerId, field, projectConfig) => {
  const layer = newFieldLayer(field, projectConfig, uuidv7());
  b.spanLayers.create(parentLayerId, field.name, undefined, { id: layer.id });
  for (const [key, value] of fieldConfigCells(field)) {
    b.spanLayers.setConfig(layer.id, IGT_NAMESPACE, key, value);
  }
  b.spanLayers.setConstraints(
    layer.id,
    IGT_NAMESPACE,
    layer.constraints[IGT_NAMESPACE],
    undefined,
    { expected: null },
  );
  return layer.id;
};

/**
 * Put IGT's rules in force on project `projectId` as it now stands, read
 * here: every rule its settings want (`wantedConstraints`) that its layers do
 * not hold, declared through `ensureLayerConstraints`. With `fieldsOnly`,
 * only the fields' rules (what a settings save governs), else the word and
 * morpheme layers' too (what setup and an import declare). With `layers`
 * (a test of a layer id), only the layers it passes.
 *
 * This is the one place a stored rule is brought back to the settings, so
 * every path that leaves the settings and the server apart calls it: setup,
 * the end of an import, and after every tagset or field save (which also
 * heals a field another maintainer's save or a script left behind).
 *
 * A closed list the stored values break (`refusedValues`, with its
 * exemptions) is not declared, and a list the field already holds stays, so
 * nothing is enforced less than before. Each such field is returned in
 * `notInForce` as `{layerId, field, tagset, count, valueCount, values}`, and
 * so is any other rule the server still refuses (`values` empty). With
 * `repair: false` (every heal but setup's and an import's) no annotation is
 * changed: a rule the data breaks is left out even where the server could
 * repair it, and its field is named with `repair` (the rule types),
 * `repairCount` (the units holding more than one annotation that Analyze
 * shows, `findDoubles`) and `scope` (Word, Morpheme or Sentence). Returns
 * `{changed, notInForce}`.
 *
 * It is declareIgtRulesWith over the server `client` reaches (clientRules).
 */
export const declareIgtRules = async (client, projectId, options) =>
  declareIgtRulesWith(clientRules(client), await client.projects.get(projectId), options);

/** The rule calls declareIgtRulesWith makes, answered by the server `client` reaches. */
export const clientRules = (client) => ({
  ensure: (entries, { repair = true } = {}) =>
    ensureLayerConstraints(client, entries, { canManage: true, repair }),
  refusedValues: (layerId, rule, options) =>
    client.spanLayers.refusedValues(layerId, rule, options),
  doubles: (layerId) =>
    findDoubles(client, layerId, { limit: 0 }).catch((err) => {
      console.warn('Could not count the doubled annotations:', err);
      throw err;
    }),
});

/**
 * What a settings save would have the server refuse: for every field the
 * save declares a closed list on (`savedListsToAsk`), the server's answer to
 * which stored values that list refuses (`refusedValues`, with its
 * exemptions), kept when it refuses any. Asked before the save, so the
 * screen can say what is in the way instead of only reading the refusal.
 * Returns `[{layerId, field, count, valueCount, values: [{value, parts, count}]}]`.
 */
export const refusedBySave = async (
  client,
  spanLayers,
  projectConfig,
  previousConfig,
  limit = 5,
) => {
  const asks = savedListsToAsk(spanLayers, projectConfig, previousConfig).map(({ field, rule }) =>
    client.spanLayers
      .refusedValues(field.id, rule, { limit })
      .then((r) => ({ layerId: field.id, field: field.name, ...r })),
  );
  return (await Promise.all(asks)).filter((r) => r.count > 0);
};
