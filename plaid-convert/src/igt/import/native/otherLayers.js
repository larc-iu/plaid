// Other apps' layers in a native archive, on import: what the plan
// (plan.js) and the run after it need that is not the plan itself.
//
//   remapIds(value, ids)               archive layer ids in a setting or rule
//                                      written as the ids the import made
//   otherRulesInForce(...)             other apps' rules put in force once
//                                      every document is in, where the data
//                                      allows (rulesAfter.js)

import { humanizeError } from '../../../ui/lib/errors.js';
import { message } from '../../../messages.js';
import { escapeJsRegex } from '../../../ui/lib/jsRegex.js';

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
 * What `otherRulesInForce` asks to declare for rule `r` (one of the
 * archive's, `{kind, layerId, name, constraints, stored}`), as
 * ensureLayerConstraints takes it: one entry a namespace with a list, a rule
 * naming a layer by its archive id (`ids`) naming the layer made for it. Pure.
 */
const otherRuleEntries = (r, ids = new Map()) =>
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
const otherRulesNotInForce = (r, p) =>
  message(
    'Another app\'s rules for "{name}" are not in force ({n, plural, one {# annotation breaks} other {# annotations break}} them)',
    { name: r.name, n: p.violationCount },
  );

/** The warning for rule `r` the server refused to declare with `err`, for `me` (humanizeError). */
const otherRulesNotSet = (r, err, me) =>
  message('Another app\'s rules for "{name}" were not set: {reason}', {
    name: r.name,
    reason: humanizeError(err, undefined, { me }),
  });

/**
 * Declare again the layer rules the archive carries for the layers the plan
 * made or found (plan.js `restoreOtherLayers`), once every document is in, so
 * the import is never refused by them partway, over a server given as
 * `ensure(wanted)`, as ensureLayerConstraints answers. A rule naming a layer
 * by its archive id (`ids`) names the layer made for it. Rules the stored
 * data still breaks are left out and named in `warnings`, as are rules the
 * server refuses. An error `passThrough` names is thrown rather than told.
 * `me` is the person a refusal is worded for (humanizeError).
 */
export async function otherRulesInForce(
  ensure,
  rules,
  ids,
  warnings,
  passThrough = () => false,
  me = null,
) {
  for (const r of rules) {
    const wanted = otherRuleEntries(r, ids);
    try {
      const { pending } = await ensure(wanted);
      for (const p of pending) warnings.push(otherRulesNotInForce(r, p));
    } catch (err) {
      if (passThrough(err)) throw err;
      warnings.push(otherRulesNotSet(r, err, me));
    }
  }
}
