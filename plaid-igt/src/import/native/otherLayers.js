// Other apps' layers in a native archive, on import: what the plan
// (plan.js) and the run after it need that is not the plan itself.
//
//   remapIds(value, ids)               archive layer ids in a setting or rule
//                                      written as the ids the import made
//   declareOtherLayerRules(...)        other apps' rules put in force once
//                                      every document is in, where the data
//                                      allows (runPlannedImport's rulesAfter)

import { ensureLayerConstraints } from '../../../../plaid-ui/src/lib/layerConstraints.js';
import { humanizeError } from '../../../../plaid-ui/src/lib/errors.js';
import { t } from '../../../../plaid-ui/src/lib/i18n.js';
import { escapeJsRegex } from '../../../../plaid-ui/src/lib/jsRegex.js';

const isMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

// The pattern matching every id of one id map, made once per map.
const idPatterns = new WeakMap();

/**
 * `value` with every occurrence of an archive layer id in `ids`, in any string
 * at any depth, replaced by the id of the layer made or found for it: a setting
 * or a rule may name a layer by id, alone or inside a longer string
 * ("layer:<id>"). Layer ids are UUIDs, so no other text matches one.
 */
export const remapIds = (value, ids) => {
  if (Array.isArray(value)) return value.map((v) => remapIds(v, ids));
  if (isMap(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remapIds(v, ids)]));
  }
  if (typeof value !== 'string' || !value) return value;
  // One pass, longest id first, so a replacement is never matched again. An
  // empty id is no id: a pattern of nothing would match between every letter.
  let pattern = idPatterns.get(ids);
  if (pattern === undefined) {
    const escaped = [...ids.keys()]
      .filter((id) => typeof id === 'string' && id)
      .sort((a, b) => b.length - a.length)
      .map(escapeJsRegex);
    pattern = escaped.length ? new RegExp(escaped.join('|'), 'g') : null;
    idPatterns.set(ids, pattern);
  }
  return pattern ? value.replace(pattern, (id) => ids.get(id)) : value;
};

/**
 * What `declareOtherLayerRules` asks to declare for rule `r` (one of the
 * archive's, `{kind, layerId, name, constraints, stored}`), as
 * ensureLayerConstraints takes it: one entry a namespace with a list, a rule
 * naming a layer by its archive id (`ids`) naming the layer made for it. Pure.
 */
export const otherRuleEntries = (r, ids = new Map()) =>
  Object.entries(r.constraints)
    .filter(([, list]) => Array.isArray(list) && list.length)
    .map(([namespace, list]) => ({
      kind: r.kind,
      layerId: r.layerId,
      namespace,
      constraints: remapIds(list, ids),
      stored: r.stored?.[namespace] ?? null,
    }));

/** The warning for rule `r` left out of force on a layer (`p`, a pending entry). */
export const otherRulesNotInForce = (r, p) =>
  t(
    'Another app\'s rules for "{name}" are not in force ({n, plural, one {# annotation breaks} other {# annotations break}} them)',
    { name: r.name, n: p.violationCount },
  );

/** The warning for rule `r` the server refused to declare with `err`. */
export const otherRulesNotSet = (r, err) =>
  t('Another app\'s rules for "{name}" were not set: {reason}', {
    name: r.name,
    reason: humanizeError(err),
  });

/**
 * Declare again the layer rules the archive carries for the layers
 * the plan made or found (plan.js `restoreOtherLayers`), once every document is in, so the
 * import is never refused by them partway. A rule naming a layer by its
 * archive id names the layer made for it. Rules the stored data still breaks
 * are left out and named in a warning, as are rules the server refuses.
 */
export async function declareOtherLayerRules({ client, restored, warnings = [] }) {
  if (!restored?.rules?.length) return;
  const ids = restored.ids ?? new Map();
  for (const r of restored.rules) {
    const wanted = otherRuleEntries(r, ids);
    try {
      const { pending } = await ensureLayerConstraints(client, wanted, { canManage: true });
      for (const p of pending) warnings.push(otherRulesNotInForce(r, p));
    } catch (err) {
      warnings.push(otherRulesNotSet(r, err));
    }
  }
}
